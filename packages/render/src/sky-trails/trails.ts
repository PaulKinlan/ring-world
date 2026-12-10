// Shared CPU/GPU packing types and constants for `?flags=sky-trails` (Refs #736).
import {
  absS,
  deltaPosS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  type ViewState,
} from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';

export const SKY_TRAILS_FLAG = 'sky-trails';
export const SKY_TRAILS_PASS_ORDER = PASS_ORDER.clouds + 38; // 348
export const SKY_TRAILS_HDR_CAP = 2.4;

export const SKY_TRAIL_MAX_NODES = 16;
export const SKY_TRAIL_SEGMENTS = 8;
export const SKY_TRAIL_VERTICES_PER_INSTANCE = (SKY_TRAIL_SEGMENTS + 1) * 2;
export const SKY_TRAIL_MAX_RANGE_M = 220_000;
export const SKY_TRAIL_SHIMMER_HZ = 0.22;

// 3 vec4<f32> = 12 floats = 48 bytes
export const SKY_TRAIL_UNIFORM_FLOATS = 12;
export const SKY_TRAIL_UNIFORM_BYTES = SKY_TRAIL_UNIFORM_FLOATS * 4;

// Per trail node: base(4) + trail(4) + meta(4) = 12 floats = 48 bytes
export const SKY_TRAIL_NODE_FLOATS = 12;
export const SKY_TRAIL_STORAGE_FLOATS = SKY_TRAIL_MAX_NODES * SKY_TRAIL_NODE_FLOATS;
export const SKY_TRAIL_STORAGE_BYTES = SKY_TRAIL_STORAGE_FLOATS * 4;

export type SkyTrailKind = 'cargo' | 'glider';

export interface SkyTrailNodeInput {
  readonly pos: RingPos;
  readonly tanS: number;
  readonly tanU: number;
  readonly tanH: number;
  readonly lengthM: number;
  readonly widthM: number;
  readonly curveU: number;
  readonly intensity: number;
  readonly kind: SkyTrailKind;
  readonly phaseSeed?: number;
}

export type SkyTrailSkipReason = 'ok' | 'empty' | 'out-of-range' | 'oneill-window';

export interface PackedSkyTrailsResult {
  readonly instances: number;
  readonly reason: SkyTrailSkipReason;
}

function clampFinite(value: number, lo: number, hi: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function isFiniteRingPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos.ts0 === 'number' &&
    typeof pos.s === 'number' &&
    typeof pos.u === 'number' &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Returns the O'Neill Option B `(land + window)` band pair count for `ring` (`0` for open rings
 * and Option A continuous land). Normalizes even (`bands: 6` -> 3), odd (`bands: 3` -> 3), and
 * defaulted/omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` (-> 3 pairs).
 */
export function skyTrailsOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  if (
    ring.generator === 'oneill-banded-v1' &&
    (rawBands === undefined || typeof rawBands !== 'number' || !Number.isFinite(rawBands))
  ) {
    return 3;
  }
  return 0;
}

/**
 * True when `pos` lies over a glass window strip on a closed O'Neill Option B cylinder (`3L+3W`),
 * using multi-tile `absS(pos)` so tile-seam coordinates evaluate identically to `oneill-banded-v1`.
 */
export function isSkyTrailOnOneillWindow(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly generator?: unknown;
        readonly circumferenceM?: unknown;
      }
    | null
    | undefined,
  pos: RingPos | null | undefined,
): boolean {
  const pairs = skyTrailsOneillBandPairCount(ring);
  if (pairs <= 0 || !ring || !isFiniteRingPos(pos)) return false;
  const circM = typeof ring.circumferenceM === 'number' ? ring.circumferenceM : 0;
  if (!Number.isFinite(circM) || circM <= 0) return false;
  const sAbs = absS(pos);
  if (!Number.isFinite(sAbs)) return false;
  const f = floorMod(sAbs / circM, 1);
  const p = floorMod(f * pairs, 1);
  return p >= 0.5;
}

/**
 * Packs active orbital cargo contrails & stratospheric glider vapor arcs into
 * preallocated uniform/storage buffers with zero heap allocations.
 */
export function packSkyTrailsInto(
  uniforms: Float32Array,
  storage: Float32Array,
  nodes: readonly SkyTrailNodeInput[],
  ring: RingSpec,
  view: ViewState,
  timeS: number,
  reducedMotion: boolean,
): PackedSkyTrailsResult {
  const circM =
    ring && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : 0;
  if (circM <= 0 || !view || !Array.isArray(nodes) || nodes.length === 0) {
    uniforms.fill(0);
    return { instances: 0, reason: 'empty' };
  }

  const maxRangeSq = SKY_TRAIL_MAX_RANGE_M * SKY_TRAIL_MAX_RANGE_M;
  const oneillPairs = skyTrailsOneillBandPairCount(ring);
  let count = 0;
  let skippedByWindow = 0;

  for (let i = 0; i < nodes.length && count < SKY_TRAIL_MAX_NODES; i++) {
    const node = nodes[i];
    if (!node || !isFiniteRingPos(node.pos)) continue;

    const intensity = clampFinite(node.intensity, 0, 2.0, 0);
    if (intensity <= 0.02) continue;

    const lengthM = clampFinite(node.lengthM, 0, 60_000, 0);
    if (lengthM <= 1) continue;

    const tanS = Number.isFinite(node.tanS) ? node.tanS : 0;
    const tanU = Number.isFinite(node.tanU) ? node.tanU : 0;
    const tanH = Number.isFinite(node.tanH) ? node.tanH : 0;
    const len2 = tanS * tanS + tanU * tanU + tanH * tanH;
    if (!Number.isFinite(len2) || len2 <= 1e-8) continue;

    const ds = deltaPosS(view, node.pos, circM);
    const du = node.pos.u - view.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
    if (ds * ds + du * du > maxRangeSq) continue;

    if (oneillPairs > 0 && isSkyTrailOnOneillWindow(ring, node.pos)) {
      skippedByWindow++;
      continue;
    }

    const invLen = 1 / Math.sqrt(len2);
    const dirS = tanS * invLen;
    const dirU = tanU * invLen;
    const dirH = tanH * invLen;

    const widthM = clampFinite(node.widthM, 1.5, 180, 24);
    const curveU = clampFinite(node.curveU, -4_000, 4_000, 0);
    const kindId = node.kind === 'glider' ? 1 : 0;
    const phaseSeed = clampFinite(node.phaseSeed ?? 0, -100, 100, 0);

    const off = count * SKY_TRAIL_NODE_FLOATS;
    storage[off] = ds;
    storage[off + 1] = du;
    storage[off + 2] = node.pos.h;
    storage[off + 3] = widthM;

    storage[off + 4] = dirS * lengthM;
    storage[off + 5] = dirU * lengthM;
    storage[off + 6] = dirH * lengthM;
    storage[off + 7] = intensity;

    storage[off + 8] = kindId;
    storage[off + 9] = curveU;
    storage[off + 10] = phaseSeed;
    storage[off + 11] = 1;

    count++;
  }

  if (count <= 0) {
    uniforms.fill(0);
    return { instances: 0, reason: skippedByWindow > 0 ? 'oneill-window' : 'out-of-range' };
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const effectiveTime = reducedMotion ? 0 : safeTime;
  const reduced = reducedMotion ? 1 : 0;
  const shimmerHz = reducedMotion ? 0 : SKY_TRAIL_SHIMMER_HZ;

  uniforms[0] = count;
  uniforms[1] = effectiveTime;
  uniforms[2] = reduced;
  uniforms[3] = shimmerHz;

  // Starlit warm-neutral sky tint + segment count in .w
  uniforms[4] = 1.0;
  uniforms[5] = 0.98;
  uniforms[6] = 0.95;
  uniforms[7] = SKY_TRAIL_SEGMENTS;

  uniforms[8] = effectiveTime * 0.04;
  uniforms[9] = 1.0;
  uniforms[10] = 0;
  uniforms[11] = 0;

  return { instances: count, reason: 'ok' };
}
