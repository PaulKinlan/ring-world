// Constants, toroidal ring seam wrapping, and zero-allocation GPU packing for
// `SignalCairnsPass` (?flags=signal-cairns, docs/tasks/render-signal-cairns.md).
import {
  absS,
  deltaPosS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { cylinderCamRelPos } from '../wgsl/index.ts';

/** Canonical URL flag gating stacked signal cairns & beacons (`?flags=signal-cairns`). */
export const SIGNAL_CAIRNS_FLAG = 'signal-cairns';

/** Runs after clouds (310) / micro-life / ecology (325) and strictly before resolve (800). */
export const SIGNAL_CAIRNS_PASS_ORDER = PASS_ORDER.clouds + 18;

/** Visibility radius (metres) for local stacked Trail Cairns and regional Signal Beacons. */
export const SIGNAL_CAIRN_MAX_DISTANCE_M = 20_000;
export const SIGNAL_BEACON_MAX_DISTANCE_M = 500_000;

/** Maximum visible cairns/beacons uploaded per frame into the single uniform block. */
export const SIGNAL_CAIRN_MAX_INSTANCES = 64;

/** Strict WCAG 2.2 SC 2.3.1 pulse rate ceiling (<= 0.25 Hz << 3 Hz). */
export const SIGNAL_CAIRN_WCAG_PULSE_HZ = 0.25;

/** Hue-preserving HDR luminance ceiling so beacons bloom richly without clipping hues. */
export const SIGNAL_CAIRNS_HDR_CAP = 2.2;

const ONEILL_WINDOW_STRIP_MARGIN = 0.015;

/**
 * Overflow-safe along-ring arc coordinate wrapped into `[0, circ)` using `TILE_BASE_M` modular
 * arithmetic so extreme tile indices (`ts0 = 5 * 2 ** 1018`) stay exact without `absS` overflow.
 */
export function wrapSignalCairnAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (
    !(circ > 0) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return Number.NaN;
  }
  const tilesPerCirc = circ / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0 && Number.isInteger(tilesPerCirc)) {
    const wrappedTiles = floorMod(pos.ts0, tilesPerCirc);
    const wrapped = floorMod(wrappedTiles * TILE_BASE_M + pos.s, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const direct = absS(pos as RingPos);
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circ);
    return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
  }
  const reducedTiles = floorMod(pos.ts0, circ);
  const wrapped = floorMod(reducedTiles * TILE_BASE_M + pos.s, circ);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : Number.NaN;
}

/**
 * Overflow-safe shortest signed along-ring delta `to - from` in `[-circ / 2, circ / 2]`.
 * Falls back to modular wrapped difference when `deltaPosS` overflows at extreme tile indices.
 */
export function safeSignalCairnDeltaS(
  from: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  to: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circ: number,
): number {
  if (!(circ > 0) || !Number.isFinite(circ)) return Number.NaN;
  const direct = deltaPosS(from as RingPos, to as RingPos, circ);
  if (Number.isFinite(direct)) return direct;
  const a = wrapSignalCairnAbsS(from, circ);
  const b = wrapSignalCairnAbsS(to, circ);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  let d = b - a;
  const half = circ * 0.5;
  if (d > half) d -= circ;
  else if (d < -half) d += circ;
  return d;
}

/**
 * Resolves O'Neill Option B land/window pair count (`3` for `bands: 6`, `bands: 3`, or defaulted
 * trimmed lowercase `'oneill-banded-v1'` with omitted `bands`; `0` for Open Rings and Option A).
 */
export function signalCairnOneillBandPairCount(
  ring: Readonly<RingSpec> | null | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const direct = windowBandPairCount(ring);
  if (direct > 0) return direct;
  const normalizedGen =
    typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (ring.bands === undefined && normalizedGen === 'oneill-banded-v1') return 3;
  return 0;
}

/**
 * Returns `true` when `pos` falls inside (or within a 1.5% seam margin of) a translucent glass
 * Window Strip on an O'Neill Option B cylinder (normalizing even `6`, odd `3`, and defaulted
 * `'oneill-banded-v1'` bands). Always `false` on open Ringworlds and Option A solid cylinders.
 */
export function isSignalCairnInOneillWindow(
  ring: Readonly<RingSpec> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  const pairs = signalCairnOneillBandPairCount(ring);
  if (pairs <= 0 || !ring || !pos) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;
  const wrappedS = wrapSignalCairnAbsS(pos, circM);
  if (!Number.isFinite(wrappedS)) return false;
  const sNorm = wrappedS / circM;
  const phase = floorMod(sNorm * pairs, 1);
  const marginPhase = ONEILL_WINDOW_STRIP_MARGIN * pairs;
  return phase >= 0.5 - marginPhase || phase < marginPhase || phase > 1 - marginPhase;
}

export const SIGNAL_CAIRNS_HEADER_VEC4S = 4;
export const SIGNAL_CAIRNS_ITEM_VEC4S = 2;
export const SIGNAL_CAIRNS_UNIFORM_VEC4S =
  SIGNAL_CAIRNS_HEADER_VEC4S + SIGNAL_CAIRN_MAX_INSTANCES * SIGNAL_CAIRNS_ITEM_VEC4S; // 132
export const SIGNAL_CAIRNS_UNIFORM_FLOATS = SIGNAL_CAIRNS_UNIFORM_VEC4S * 4; // 528
export const SIGNAL_CAIRNS_UNIFORM_BYTES = SIGNAL_CAIRNS_UNIFORM_FLOATS * 4; // 2,112 B

export type SignalCairnKind = 'cairn' | 'beacon' | 'lap';

/** Numeric GPU instance kind tags packed into `posKind.w` (`cairns.wgsl`). */
export const SIGNAL_CAIRN_KIND_TRAIL = 0;
export const SIGNAL_CAIRN_KIND_BEACON = 1;
export const SIGNAL_CAIRN_KIND_LAP = 2;

export interface SignalCairnRenderInput {
  readonly ownedByLocal?: boolean;
  readonly id?: string;
  readonly kind: SignalCairnKind;
  readonly pos: RingPos;
  /** Optional charge / ember strength `[0, 1]` (default `1`). */
  readonly charge?: number;
  /** Optional visual scale multiplier `[0.5, 2.5]` (default `1`). */
  readonly scale?: number;
  /** Deterministic seed/style hash (`0..1`). */
  readonly patina?: number;
}

export interface PackedSignalCairnsResult {
  instanceCount: number;
}

function clampFinite(v: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return Math.max(lo, Math.min(hi, v));
}

function safeNonNegChannel(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0, v) : fallback;
}

function writeNormalizedBasis(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
  out: Float32Array,
  offset: number,
  wValue: number,
): void {
  const len = Math.hypot(x, y, z);
  const ok = Number.isFinite(len) && len > 1e-6;
  const inv = ok ? 1 / len : 0;
  out[offset] = ok ? x * inv : fx;
  out[offset + 1] = ok ? y * inv : fy;
  out[offset + 2] = ok ? z * inv : fz;
  out[offset + 3] = Number.isFinite(wValue) ? wValue : 0;
}

export interface SignalCairnPackScratch {
  readonly relX: Float32Array;
  readonly relY: Float32Array;
  readonly relZ: Float32Array;
  readonly dist: Float32Array;
  readonly kind: Uint8Array;
  readonly charge: Float32Array;
  readonly scale: Float32Array;
  readonly patina: Float32Array;
  readonly order: Uint16Array;
}

export function createSignalCairnPackScratch(): SignalCairnPackScratch {
  const n = SIGNAL_CAIRN_MAX_INSTANCES;
  return {
    relX: new Float32Array(n),
    relY: new Float32Array(n),
    relZ: new Float32Array(n),
    dist: new Float32Array(n),
    kind: new Uint8Array(n),
    charge: new Float32Array(n),
    scale: new Float32Array(n),
    patina: new Float32Array(n),
    order: new Uint16Array(n),
  };
}

/**
 * Filters, wraps across `s = 0` via `deltaPosS` + `cylinderCamRelPos`, and packs up to
 * `SIGNAL_CAIRN_MAX_INSTANCES` visible cairns/beacons back-to-front into `outUniforms`
 * without allocating any heap objects per frame.
 */
export function packSignalCairnsInto(
  outUniforms: Float32Array,
  scratch: SignalCairnPackScratch,
  ring: Readonly<RingSpec>,
  camPos: Readonly<RingPos>,
  yaw: number,
  pitch: number,
  timeS: number,
  sunDirLocal: readonly [number, number, number],
  starTint: readonly [number, number, number],
  skyLight: number,
  reducedMotion: boolean,
  items: readonly SignalCairnRenderInput[],
  outResult: PackedSignalCairnsResult,
): PackedSignalCairnsResult {
  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const safeTime = reducedMotion ? 0 : Number.isFinite(timeS) ? timeS : 0;
  const safeSky = clampFinite(skyLight, 0, 1, 0.5);
  if (!ring || !camPos || !Array.isArray(items) || items.length === 0) {
    outResult.instanceCount = 0;
    return outResult;
  }
  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1e6;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 1e5;
  const camH = Number.isFinite(camPos.h) ? camPos.h : 0;

  let count = 0;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    if (!item?.pos) continue;
    const isLap = item.kind === 'lap';
    if (!isLap && isSignalCairnInOneillWindow(ring, item.pos)) continue;
    const isBeacon = item.kind === 'beacon';
    const kindCode = isLap
      ? SIGNAL_CAIRN_KIND_LAP
      : isBeacon
        ? SIGNAL_CAIRN_KIND_BEACON
        : SIGNAL_CAIRN_KIND_TRAIL;
    // Lap cairns stay visible around the entire ring arch (cylinders and craft-lap rings, #4981).
    const maxDist = isLap
      ? Math.max(SIGNAL_BEACON_MAX_DISTANCE_M, circM)
      : isBeacon
        ? SIGNAL_BEACON_MAX_DISTANCE_M
        : SIGNAL_CAIRN_MAX_DISTANCE_M;

    const ds = safeSignalCairnDeltaS(camPos, item.pos, circM);
    const du =
      (Number.isFinite(item.pos.u) ? item.pos.u : 0) - (Number.isFinite(camPos.u) ? camPos.u : 0);
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;

    // Fast Euclidean reject before trig cylinder projection.
    if (!isLap && (Math.abs(ds) > maxDist || Math.abs(du) > maxDist)) continue;
    const h = Number.isFinite(item.pos.h) ? item.pos.h : 0;
    const rel = cylinderCamRelPos(ds, du, h, camH, radiusM);
    const rx = rel[0];
    const ry = rel[1];
    const rz = rel[2];
    const d = Math.hypot(rx, ry, rz);
    if (!Number.isFinite(d) || d > maxDist || d < 0.35) continue;

    const charge = clampFinite(item.charge, 0, 1, 1);
    const scale = clampFinite(item.scale, 0.5, 2.5, 1);
    const patina = clampFinite(item.patina, 0, 1, ((i * 73) % 97) / 97);

    if (count < SIGNAL_CAIRN_MAX_INSTANCES) {
      scratch.relX[count] = rx;
      scratch.relY[count] = ry;
      scratch.relZ[count] = rz;
      scratch.dist[count] = d;
      scratch.kind[count] = kindCode;
      scratch.charge[count] = charge;
      scratch.scale[count] = scale;
      scratch.patina[count] = patina;
      scratch.order[count] = count;
      count++;
    } else {
      // Keep the nearest `SIGNAL_CAIRN_MAX_INSTANCES` entries when > 64 exist, never evicting
      // the player's active lap cairn in favour of an ordinary trail cairn or beacon (#4981).
      let farthestIdx = -1;
      let farthestD = -1;
      for (let k = 0; k < SIGNAL_CAIRN_MAX_INSTANCES; k++) {
        if (!isLap && scratch.kind[k] === SIGNAL_CAIRN_KIND_LAP) continue;
        const kd = scratch.dist[k] ?? 0;
        if (kd > farthestD) {
          farthestD = kd;
          farthestIdx = k;
        }
      }
      if (farthestIdx >= 0 && (isLap || d < farthestD)) {
        scratch.relX[farthestIdx] = rx;
        scratch.relY[farthestIdx] = ry;
        scratch.relZ[farthestIdx] = rz;
        scratch.dist[farthestIdx] = d;
        scratch.kind[farthestIdx] = kindCode;
        scratch.charge[farthestIdx] = charge;
        scratch.scale[farthestIdx] = scale;
        scratch.patina[farthestIdx] = patina;
      }
    }
  }

  outResult.instanceCount = count;
  if (count === 0) return outResult;

  // Insertion-sort indices far-to-near so premultiplied alpha blending composites cleanly.
  for (let i = 1; i < count; i++) {
    const keyIdx = scratch.order[i] ?? i;
    const keyDist = scratch.dist[keyIdx] ?? 0;
    let j = i - 1;
    while (j >= 0 && (scratch.dist[scratch.order[j] ?? j] ?? 0) < keyDist) {
      scratch.order[j + 1] = scratch.order[j] ?? j;
      j--;
    }
    scratch.order[j + 1] = keyIdx;
  }

  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const camRightX = sy;
  const camRightY = -cy;
  const camRightZ = 0;
  const ux = fy * camRightZ - fz * camRightY;
  const uy = fz * camRightX - fx * camRightZ;
  const uz = fx * camRightY - fy * camRightX;

  // vec4[0]: camRight + timeS
  writeNormalizedBasis(camRightX, camRightY, camRightZ, 0, -1, 0, outUniforms, 0, safeTime);
  // vec4[1]: camUp + reducedMotion (0/1)
  writeNormalizedBasis(ux, uy, uz, 0, 0, 1, outUniforms, 4, reducedMotion ? 1 : 0);
  // vec4[2]: sunDir + skyLight
  writeNormalizedBasis(
    sunDirLocal?.[0] ?? 0,
    sunDirLocal?.[1] ?? 0,
    sunDirLocal?.[2] ?? 1,
    0,
    0,
    1,
    outUniforms,
    8,
    safeSky,
  );
  // vec4[3]: starTint RGB + pulseHz
  outUniforms[12] = safeNonNegChannel(starTint?.[0], 1);
  outUniforms[13] = safeNonNegChannel(starTint?.[1], 1);
  outUniforms[14] = safeNonNegChannel(starTint?.[2], 1);
  outUniforms[15] = reducedMotion ? 0 : SIGNAL_CAIRN_WCAG_PULSE_HZ;

  const base = SIGNAL_CAIRNS_HEADER_VEC4S * 4;
  for (let i = 0; i < count; i++) {
    const src = scratch.order[i] ?? i;
    const dst = base + i * 8;
    outUniforms[dst] = scratch.relX[src] ?? 0;
    outUniforms[dst + 1] = scratch.relY[src] ?? 0;
    outUniforms[dst + 2] = scratch.relZ[src] ?? 0;
    outUniforms[dst + 3] = scratch.kind[src] ?? 0;
    outUniforms[dst + 4] = scratch.charge[src] ?? 1;
    outUniforms[dst + 5] = scratch.scale[src] ?? 1;
    outUniforms[dst + 6] = scratch.patina[src] ?? 0.5;
    outUniforms[dst + 7] = scratch.dist[src] ?? 1;
  }

  return outResult;
}
