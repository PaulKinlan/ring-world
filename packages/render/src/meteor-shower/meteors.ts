// Shared CPU/GPU packing types and constants for `?flags=meteor-shower` (Refs #736).
import {
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

export const METEOR_SHOWER_FLAG = 'meteor-shower';
export const METEOR_SHOWER_PASS_ORDER = PASS_ORDER.clouds + 40; // 350

export const METEOR_MAX_STREAKS = 16;
export const METEOR_SEGMENTS = 6;
export const METEOR_VERTICES_PER_INSTANCE = (METEOR_SEGMENTS + 1) * 2;
export const METEOR_MAX_RANGE_M = 240_000;
export const METEOR_BRIGHT_NOON_CUTOFF = 0.65;
export const METEOR_MIN_AIR_DENSITY = 0.005;
export const METEOR_WCAG_MAX_RATE_HZ = 0.25;
/** Hue-preserving HDR radiance ceiling for incandescent bolide & plasma ablation streaks. */
export const METEOR_SHOWER_HDR_CAP = 1.65;

// 3 vec4<f32> = 12 floats = 48 bytes
export const METEOR_UNIFORM_FLOATS = 12;
export const METEOR_UNIFORM_BYTES = METEOR_UNIFORM_FLOATS * 4;

// Per meteoroid streak: base(4) + trail(4) + attrs(4) = 12 floats = 48 bytes
export const METEOR_NODE_FLOATS = 12;
export const METEOR_STORAGE_FLOATS = METEOR_MAX_STREAKS * METEOR_NODE_FLOATS;
export const METEOR_STORAGE_BYTES = METEOR_STORAGE_FLOATS * 4;

export type MeteorIonPalette = 'bolide' | 'emerald' | 'amber';

export interface MeteorStreakInput {
  readonly pos: RingPos;
  readonly dirS: number;
  readonly dirU: number;
  readonly dirH: number;
  readonly lengthM: number;
  readonly widthM: number;
  readonly dropM: number;
  readonly intensity: number;
  readonly palette: MeteorIonPalette;
  readonly phaseSeed?: number;
}

export type MeteorSkipReason =
  | 'ok'
  | 'empty'
  | 'vacuum'
  | 'bright-noon'
  | 'out-of-range'
  | 'oneill-hull';

/**
 * Overflow-safe wrapped circumferential coordinate `s` on `[0, circumferenceM)`.
 * Avoids `ts0 * TILE_BASE_M` float overflow even at extreme `ts0 = 1e305`.
 */
export function wrapMeteorShowerAbsS(
  pos: { readonly ts0: number; readonly s: number },
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tsMod = floorMod(ts0, circumferenceM);
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const base = floorMod(tsMod * tileMod, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(base + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Overflow-safe shortest signed circumferential delta on `[-circumferenceM / 2, circumferenceM / 2)`.
 */
export function safeMeteorShowerDeltaS(
  from: { readonly ts0: number; readonly s: number },
  to: { readonly ts0: number; readonly s: number },
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const fromS = wrapMeteorShowerAbsS(from, circumferenceM);
  const toS = wrapMeteorShowerAbsS(to, circumferenceM);
  const half = circumferenceM * 0.5;
  const d = floorMod(toS - fromS + half, circumferenceM) - half;
  return d === 0 ? 0 : d;
}

/**
 * Normalizes O'Neill Option B land/window strip pair count across explicit `bands`
 * (even `6 -> 3`, odd `3 -> 3`, capped `<= 12`) and defaulted `generator: 'oneill-banded-v1'` (`-> 3`).
 */
export function meteorShowerOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const base = windowBandPairCount(ring);
  if (Number.isFinite(base) && base > 0) {
    return Math.min(12, Math.floor(base));
  }
  const bands = ring.bands;
  if (typeof bands === 'number' && Number.isFinite(bands) && bands >= 2) {
    const pairs = bands >= 4 && bands % 2 === 0 ? bands / 2 : bands;
    return Math.min(12, Math.max(1, Math.floor(pairs)));
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (bands === undefined && gen === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/**
 * Checks whether an upper-atmosphere meteor streak at `pos` is blocked by an opaque O'Neill
 * cylinder hull roof:
 * - Open Ringworlds (`ends !== 'caps'`): never blocked (`false`).
 * - O'Neill Option A (`ends === 'caps'`, `bands <= 1`): fully enclosed metal hull blocks sky meteors (`true`).
 * - O'Neill Option B (`ends === 'caps'`, even `6` or odd `3` -> `3L+3W` via `meteorShowerOneillBandPairCount`):
 *   visible strictly through sky-facing Glass Window Strips (`!isOneillWindowStrip`), blocked over Land Strips.
 */
export function isMeteorBlockedByOneillHull(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly circumferenceM?: number;
        readonly generator?: unknown;
      }
    | null
    | undefined,
  pos: RingPos,
): boolean {
  if (!ring || !isCappedCylinder(ring)) return false;
  const pairs = meteorShowerOneillBandPairCount(ring);
  if (pairs <= 0) return true;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  const sNorm = wrapMeteorShowerAbsS(pos, circ) / circ;
  if (windowBandPairCount(ring) > 0) {
    return !isOneillWindowStrip(ring, sNorm);
  }
  return floorMod(sNorm * pairs, 1) < 0.5;
}

export interface PackedMeteorsResult {
  readonly instances: number;
  readonly reason: MeteorSkipReason;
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
 * Packs visible upper-atmosphere meteoroid ablation streaks into preallocated uniform and
 * storage buffers with zero heap allocations, skipping vacuum worlds and bright noon daylight.
 */
export function packMeteorShowerInto(
  uniforms: Float32Array,
  storage: Float32Array,
  nodes: readonly MeteorStreakInput[],
  ring: RingSpec,
  view: ViewState,
  daylight: number,
  timeS: number,
  reducedMotion: boolean,
): PackedMeteorsResult {
  const circM =
    ring && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : 0;
  if (circM <= 0 || !view) {
    uniforms.fill(0);
    return { instances: 0, reason: 'empty' };
  }

  const airDensity = Number.isFinite(ring.atmosphere?.density)
    ? Math.max(0, ring.atmosphere.density)
    : 0;
  if (airDensity <= METEOR_MIN_AIR_DENSITY) {
    uniforms.fill(0);
    return { instances: 0, reason: 'vacuum' };
  }

  const sunVis = clampFinite(daylight, 0, 1, 0);
  if (sunVis > METEOR_BRIGHT_NOON_CUTOFF) {
    uniforms.fill(0);
    return { instances: 0, reason: 'bright-noon' };
  }

  if (!Array.isArray(nodes) || nodes.length === 0) {
    uniforms.fill(0);
    return { instances: 0, reason: 'empty' };
  }

  // Smooth visibility fade across dusk terminator without popping.
  const twilightFade = Math.min(1, Math.max(0.22, 1.0 - sunVis * 1.15));
  const maxRangeSq = METEOR_MAX_RANGE_M * METEOR_MAX_RANGE_M;
  let count = 0;
  let blockedByHull = 0;

  for (let i = 0; i < nodes.length && count < METEOR_MAX_STREAKS; i++) {
    const node = nodes[i];
    if (!node || !isFiniteRingPos(node.pos)) continue;

    if (isMeteorBlockedByOneillHull(ring, node.pos)) {
      blockedByHull++;
      continue;
    }

    const intensity = clampFinite(node.intensity, 0, 2.0, 0) * twilightFade;
    if (intensity <= 0.02) continue;

    const lengthM = clampFinite(node.lengthM, 0, 45_000, 0);
    if (lengthM <= 1) continue;

    const dx = Number.isFinite(node.dirS) ? node.dirS : 0;
    const dy = Number.isFinite(node.dirU) ? node.dirU : 0;
    const dz = Number.isFinite(node.dirH) ? node.dirH : 0;
    const len2 = dx * dx + dy * dy + dz * dz;
    if (!Number.isFinite(len2) || len2 <= 1e-8) continue;

    const ds = safeMeteorShowerDeltaS(view, node.pos, circM);
    const du = node.pos.u - view.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
    if (ds * ds + du * du > maxRangeSq) continue;

    const invLen = 1 / Math.sqrt(len2);
    const ux = dx * invLen;
    const uy = dy * invLen;
    const uz = dz * invLen;

    const widthM = clampFinite(node.widthM, 1.5, 160, 26);
    const dropM = clampFinite(node.dropM, 0, 4_000, 320);
    const paletteId = node.palette === 'emerald' ? 1 : node.palette === 'amber' ? 2 : 0;
    const phaseSeed = clampFinite(node.phaseSeed ?? 0, -100, 100, 0);

    const off = count * METEOR_NODE_FLOATS;
    storage[off] = ds;
    storage[off + 1] = du;
    storage[off + 2] = node.pos.h;
    storage[off + 3] = widthM;

    storage[off + 4] = ux * lengthM;
    storage[off + 5] = uy * lengthM;
    storage[off + 6] = uz * lengthM;
    storage[off + 7] = intensity;

    storage[off + 8] = paletteId;
    storage[off + 9] = dropM;
    storage[off + 10] = phaseSeed;
    storage[off + 11] = 1;

    count++;
  }

  if (count <= 0) {
    uniforms.fill(0);
    return { instances: 0, reason: blockedByHull > 0 ? 'oneill-hull' : 'out-of-range' };
  }

  const rawTime = reducedMotion || !Number.isFinite(timeS) ? 0 : floorMod(timeS, 3600);
  const safeTime = rawTime === 0 ? 0 : rawTime;
  const reduced = reducedMotion ? 1 : 0;
  const glideRate = reducedMotion ? 0 : METEOR_WCAG_MAX_RATE_HZ;

  uniforms[0] = count;
  uniforms[1] = safeTime;
  uniforms[2] = reduced;
  uniforms[3] = glideRate;

  uniforms[4] = 1.0;
  uniforms[5] = 0.98;
  uniforms[6] = 0.96;
  uniforms[7] = METEOR_SEGMENTS;

  uniforms[8] = twilightFade;
  uniforms[9] = 1.0;
  uniforms[10] = METEOR_SHOWER_HDR_CAP;
  uniforms[11] = 0;

  return { instances: count, reason: 'ok' };
}
