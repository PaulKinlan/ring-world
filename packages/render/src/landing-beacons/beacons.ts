// Deterministic landing-zone beacon layout, slope sampler, and zero-allocation GPU packing
// for LandingBeaconsPass (`?flags=landing-beacons`, Refs #331, #1115).
import { absS, deltaPosS, floorMod, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { cylinderCamRelPos } from '../wgsl/index.ts';

/** Canonical URL flag gating landing-zone beacons & glide-slope HUD (`?flags=landing-beacons`). */
export const LANDING_BEACONS_FLAG = 'landing-beacons';

/** Runs right after craft-ghost (`334`) and strictly before resolve (`800`). */
export const LANDING_BEACONS_PASS_ORDER = PASS_ORDER.clouds + 26;

/** Hue-preserving HDR luminance ceiling matching `LANDING_BEACON_HDR_CAP` in `beacons.wgsl`. */
export const LANDING_BEACONS_HDR_CAP = 2.0;

const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

/**
 * Returns the Option B `(land + window)` strip-pair count for a closed O'Neill cylinder,
 * normalizing omitted/non-finite `bands` on `ends === 'caps' && generator === 'oneill-banded-v1'`
 * to `3` pairs (`0` for Option A `bands <= 1` or open rings).
 */
export function landingBeaconsOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  if (
    (rawBands === undefined || (typeof rawBands === 'number' && !Number.isFinite(rawBands))) &&
    ring.generator === 'oneill-banded-v1'
  ) {
    return 3;
  }
  return 0;
}

function isAbsSInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  totalS: number,
): boolean {
  if (!ring || !Number.isFinite(totalS)) return false;
  const pairs = landingBeaconsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (circM <= 0) return false;
  const sNorm = floorMod(totalS, circM) / circM;
  const phase = floorMod(sNorm * pairs, 1);
  return (
    phase >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    phase < ONEILL_WINDOW_SEAM_MARGIN ||
    phase > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

/** Multi-tile wrap-safe Option B glass skylight bay exclusion predicate (`absS(pos)` + `0.015` seam margin). */
export function isLandingBeaconPosInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  return isAbsSInOneillWindow(ring, absS(pos));
}

/** Maximum landing beacons packed into the uniform block per frame. */
export const MAX_LANDING_BEACONS = 16;

/** Visibility radius (metres) for landing pad rings and sky-visible pillars. */
export const LANDING_BEACON_MAX_DISTANCE_M = 25_000;

/** Strict WCAG 2.2 SC 2.3.1 pulse ceiling (`<= 0.4 Hz << 3 Hz`). */
export const LANDING_BEACON_WCAG_PULSE_HZ = 0.4;

export const LANDING_BEACONS_HEADER_VEC4S = 4;
export const LANDING_BEACONS_ITEM_VEC4S = 2;
export const LANDING_BEACONS_UNIFORM_VEC4S =
  LANDING_BEACONS_HEADER_VEC4S + MAX_LANDING_BEACONS * LANDING_BEACONS_ITEM_VEC4S; // 36
export const LANDING_BEACONS_UNIFORM_FLOATS = LANDING_BEACONS_UNIFORM_VEC4S * 4; // 144
export const LANDING_BEACONS_UNIFORM_BYTES = LANDING_BEACONS_UNIFORM_FLOATS * 4; // 576 B

export type LandingBeaconState = 'clear' | 'steep' | 'locked';

export interface LandingBeaconRenderInput {
  readonly id?: number;
  readonly pos: RingPos;
  readonly radiusM?: number;
  readonly slopeDeg?: number;
  readonly state?: LandingBeaconState;
}

export interface LandingBeaconPackScratch {
  readonly relX: Float32Array;
  readonly relY: Float32Array;
  readonly relZ: Float32Array;
  readonly dist: Float32Array;
  readonly stateCode: Uint8Array;
  readonly radiusM: Float32Array;
  readonly slopeDeg: Float32Array;
  readonly order: Uint16Array;
}

export interface PackedLandingBeaconsResult {
  instanceCount: number;
}

function clampFinite(value: number | undefined, lo: number, hi: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(lo, Math.min(hi, value));
}

function stateToCode(state: LandingBeaconState | undefined): number {
  if (state === 'steep') return 1;
  if (state === 'locked') return 2;
  return 0;
}

function writeNormBasis(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
  out: Float32Array,
  offset: number,
  wVal: number,
): void {
  const len = Math.hypot(x, y, z);
  const ok = Number.isFinite(len) && len > 1e-6;
  const inv = ok ? 1 / len : 0;
  out[offset] = ok ? x * inv : fx;
  out[offset + 1] = ok ? y * inv : fy;
  out[offset + 2] = ok ? z * inv : fz;
  out[offset + 3] = Number.isFinite(wVal) ? wVal : 0;
}

/** Evaluates terrain pad flatness (`<= 10 deg` & above sea level -> `'clear'`, else `'steep'`). */
export function evaluateLandingSlope(
  spec: Readonly<RingSpec> | null | undefined,
  sM: number,
  uM: number,
  elevationAt: (absSM: number, uM: number) => number,
): { heightM: number; slopeDeg: number; state: 'clear' | 'steep' } {
  const circM =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM >= 100
      ? spec.circumferenceM
      : 1e6;
  const stepM = 8;
  const safeS = Number.isFinite(sM) ? floorMod(sM, circM) : 0;
  const safeU = Number.isFinite(uM) ? uM : 0;
  if (isAbsSInOneillWindow(spec, safeS)) {
    return { heightM: 0, slopeDeg: 90, state: 'steep' };
  }
  let hC = 0;
  let dhS = 0;
  let dhU = 0;
  try {
    const c = elevationAt(safeS, safeU);
    const sPos = elevationAt(floorMod(safeS + stepM, circM), safeU);
    const sNeg = elevationAt(floorMod(safeS - stepM, circM), safeU);
    const uPos = elevationAt(safeS, safeU + stepM);
    const uNeg = elevationAt(safeS, safeU - stepM);
    hC = Number.isFinite(c) ? c : 0;
    if (Number.isFinite(sPos) && Number.isFinite(sNeg)) dhS = (sPos - sNeg) / (stepM * 2);
    if (Number.isFinite(uPos) && Number.isFinite(uNeg)) dhU = (uPos - uNeg) / (stepM * 2);
  } catch {
    return { heightM: 0, slopeDeg: 45, state: 'steep' };
  }
  const grad = Math.sqrt(dhS * dhS + dhU * dhU);
  const slopeDeg = (Math.atan(grad) * 180) / Math.PI;
  const state: 'clear' | 'steep' = hC > 0.5 && slopeDeg <= 10 ? 'clear' : 'steep';
  return { heightM: hC, slopeDeg, state };
}

export function createLandingBeaconPackScratch(): LandingBeaconPackScratch {
  const n = MAX_LANDING_BEACONS;
  return {
    relX: new Float32Array(n),
    relY: new Float32Array(n),
    relZ: new Float32Array(n),
    dist: new Float32Array(n),
    stateCode: new Uint8Array(n),
    radiusM: new Float32Array(n),
    slopeDeg: new Float32Array(n),
    order: new Uint16Array(n),
  };
}

/**
 * Filters, wraps across `s = 0` via `deltaPosS` + `cylinderCamRelPos`, sorts back-to-front,
 * and packs up to `MAX_LANDING_BEACONS` pads into `outUniforms` with zero heap allocations.
 */
export function packLandingBeaconsInto(
  outUniforms: Float32Array,
  scratch: LandingBeaconPackScratch,
  ring: Readonly<RingSpec>,
  camPos: Readonly<RingPos>,
  yaw: number,
  pitch: number,
  timeS: number,
  reducedMotion: boolean,
  beacons: readonly LandingBeaconRenderInput[],
  outResult: PackedLandingBeaconsResult,
): PackedLandingBeaconsResult {
  if (!outUniforms || !scratch || !ring || !camPos || !Array.isArray(beacons)) {
    outResult.instanceCount = 0;
    return outResult;
  }

  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 1e6;
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 1000 ? ring.radiusM : 1e5;
  const camH = Number.isFinite(camPos.h) ? camPos.h : 0;
  const camU = Number.isFinite(camPos.u) ? camPos.u : 0;
  const maxDistSq = LANDING_BEACON_MAX_DISTANCE_M * LANDING_BEACON_MAX_DISTANCE_M;

  let count = 0;
  for (let i = 0; i < beacons.length && count < MAX_LANDING_BEACONS; i++) {
    const b = beacons[i];
    if (!b?.pos) continue;
    if (isLandingBeaconPosInOneillWindow(ring, b.pos)) continue;
    const ds = deltaPosS(camPos, b.pos, circM);
    const bU = Number.isFinite(b.pos.u) ? b.pos.u : 0;
    const du = bU - camU;
    const bH = Number.isFinite(b.pos.h) ? b.pos.h : camH;
    const dh = bH - camH;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) continue;
    const distSq = ds * ds + du * du + dh * dh;
    if (!Number.isFinite(distSq) || distSq > maxDistSq) continue;

    const [rx, ry, rz] = cylinderCamRelPos(ds, du, bH, camH, radiusM);
    if (!Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)) continue;

    scratch.relX[count] = rx;
    scratch.relY[count] = ry;
    scratch.relZ[count] = rz;
    scratch.dist[count] = Math.sqrt(distSq);
    scratch.stateCode[count] = stateToCode(b.state);
    scratch.radiusM[count] = clampFinite(b.radiusM, 4, 48, 12);
    scratch.slopeDeg[count] = clampFinite(b.slopeDeg, 0, 89, 2);
    scratch.order[count] = count;
    count++;
  }

  if (count === 0) {
    outResult.instanceCount = 0;
    return outResult;
  }

  for (let i = 1; i < count; i++) {
    const cur = scratch.order[i] as number;
    const curDist = scratch.dist[cur] as number;
    let j = i - 1;
    while (j >= 0 && (scratch.dist[scratch.order[j] as number] as number) < curDist) {
      scratch.order[j + 1] = scratch.order[j] as number;
      j--;
    }
    scratch.order[j + 1] = cur;
  }

  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const cosY = Math.cos(safeYaw);
  const sinY = Math.sin(safeYaw);
  const cosP = Math.cos(safePitch);
  const sinP = Math.sin(safePitch);

  writeNormBasis(-sinY, cosY, 0, 0, 1, 0, outUniforms, 0, reducedMotion ? 0 : safeTime);
  writeNormBasis(-sinP * cosY, -sinP * sinY, cosP, 0, 0, 1, outUniforms, 4, reducedMotion ? 1 : 0);
  // Header vec4[2]: pulseHz, maxDistM, count, reserved
  outUniforms[8] = LANDING_BEACON_WCAG_PULSE_HZ;
  outUniforms[9] = LANDING_BEACON_MAX_DISTANCE_M;
  outUniforms[10] = count;
  outUniforms[11] = 0;
  outUniforms[12] = 0;
  outUniforms[13] = 0;
  outUniforms[14] = 0;
  outUniforms[15] = 0;

  let base = LANDING_BEACONS_HEADER_VEC4S * 4;
  for (let i = 0; i < count; i++) {
    const idx = scratch.order[i] as number;
    outUniforms[base] = scratch.relX[idx] as number;
    outUniforms[base + 1] = scratch.relY[idx] as number;
    outUniforms[base + 2] = scratch.relZ[idx] as number;
    outUniforms[base + 3] = scratch.stateCode[idx] as number;
    outUniforms[base + 4] = scratch.radiusM[idx] as number;
    outUniforms[base + 5] = scratch.slopeDeg[idx] as number;
    outUniforms[base + 6] = scratch.dist[idx] as number;
    outUniforms[base + 7] = 0;
    base += LANDING_BEACONS_ITEM_VEC4S * 4;
  }

  outResult.instanceCount = count;
  return outResult;
}
