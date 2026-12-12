// Pure CPU math, sun-screen projection, golden-hour gating, and zero-alloc uniform packing
// for `SunShaftsPass` (`?flags=sun-shafts`, order 343).
// Renders soft volumetric golden-hour crepuscular light shafts via 12 IGN-jittered radial
// reversed-Z depth occlusion samples, fast-skipping with 0 draws when behind camera, at night,
// on airless worlds, or at high noon (`sunDir.z > 0.55`).
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { createCameraFrustumBasis, fillCameraFrustumBasis } from '../sky-delighters/bounds.ts';

/** Feature flag gating this pass (`?flags=sun-shafts`). */
export const SUN_SHAFTS_FLAG = 'sun-shafts';

/** Runs right after `arch-sunbeams` (342) and before `avatars` (349) / `resolve` (350). */
export const SUN_SHAFTS_PASS_ORDER = 343;

/** Fixed radial depth-occlusion sample count matching `sun-shafts.wgsl`. */
export const SUN_SHAFTS_SAMPLE_COUNT = 12;

/** `SunShaftsUniforms` size: 4 vec4<f32> = 16 floats = 64 bytes. */
export const SUN_SHAFTS_UNIFORM_VEC4S = 4;
export const SUN_SHAFTS_UNIFORM_FLOATS = SUN_SHAFTS_UNIFORM_VEC4S * 4;
export const SUN_SHAFTS_UNIFORM_BYTES = SUN_SHAFTS_UNIFORM_FLOATS * 4;

/** Maximum sun elevation (`sin(elev) = sunDir.z`) before shafts smoothly fade out at high noon. */
export const SUN_SHAFTS_MAX_SUN_Z = 0.55;
/** Minimum `sunVisible` required to emit crepuscular shafts (skips deep night / totality). */
export const SUN_SHAFTS_MIN_SUN_VIS = 0.05;
/** WCAG-calm maximum additive HDR radiance per pixel. */
export const SUN_SHAFTS_MAX_RADIANCE = 0.55;

export type SunShaftsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'airless'
  | 'night'
  | 'below-horizon'
  | 'high-noon'
  | 'behind-camera'
  | 'off-screen';

export interface SunShaftsDebugOverride {
  /** Override local sun unit direction `[x, y, z]` in camera-local ring frame. */
  readonly sunDirLocal?: readonly [number, number, number];
  /** Override `sunVisible` in `[0, 1]`. */
  readonly sunVisible?: number;
  /** Override atmosphere density in `[0, 2]`. */
  readonly atmoDensity?: number;
  /** Optional overall shaft strength multiplier (`[0, 3]`, default `1`). */
  readonly intensity?: number;
}

export interface SunShaftsViewInput {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface SunShaftsPackResult {
  readonly active: boolean;
  readonly reason: SunShaftsSkipReason;
  readonly strength: number;
  readonly sunUvX: number;
  readonly sunUvY: number;
  /** `true` when `active` and `sunUv` lies inside `[0, 1]^2` (`SS_SUN_IN_BOUNDS` fast path). */
  readonly sunInBounds: boolean;
}

export interface MutableSunShaftsPackResult {
  active: boolean;
  reason: SunShaftsSkipReason;
  strength: number;
  sunUvX: number;
  sunUvY: number;
  sunInBounds: boolean;
}

export interface SunShaftsScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly frustum: ReturnType<typeof createCameraFrustumBasis>;
  readonly result: MutableSunShaftsPackResult;
}

/** Allocates reusable CPU scratch for zero-allocation per-frame `packSunShaftsInto` calls. */
export function createSunShaftsScratch(): SunShaftsScratch {
  return {
    light: createLightSample(),
    frustum: createCameraFrustumBasis(),
    result: {
      active: false,
      reason: 'uninitialized',
      strength: 0,
      sunUvX: 0.5,
      sunUvY: 0.5,
      sunInBounds: false,
    },
  };
}

function writePackResult(
  dst: MutableSunShaftsPackResult,
  active: boolean,
  reason: SunShaftsSkipReason,
  strength: number,
  sunUvX: number,
  sunUvY: number,
): SunShaftsPackResult {
  dst.active = active;
  dst.reason = reason;
  dst.strength = strength;
  dst.sunUvX = sunUvX;
  dst.sunUvY = sunUvY;
  dst.sunInBounds = active && sunUvX >= 0 && sunUvX <= 1 && sunUvY >= 0 && sunUvY <= 1;
  return dst;
}

function zeroNorm(x: number): number {
  return x === 0 ? 0 : x;
}

function clamp(x: number, lo: number, hi: number): number {
  if (!Number.isFinite(x)) return lo;
  const v = Math.min(hi, Math.max(lo, x));
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(edge0) || !Number.isFinite(edge1) || edge1 <= edge0) {
    return 0;
  }
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Overflow-safe modular wrap of `(pos.ts0 * TILE_BASE_M + pos.s)` into `[0, circumferenceM)`.
 * Remains finite even at extreme tile indices (`ts0 = 1e305`) where `absS(pos)` overflows.
 */
export function wrapSunShaftsAbsS(
  pos: Pick<SunShaftsViewInput, 'ts0' | 's'> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !pos ||
    !(typeof circumferenceM === 'number' && Number.isFinite(circumferenceM) && circumferenceM > 0)
  ) {
    return 0;
  }
  const ts0 = pos.ts0;
  const s = pos.s;
  if (!Number.isFinite(ts0) || !Number.isFinite(s)) return 0;
  const tileRem = floorMod(TILE_BASE_M, circumferenceM);
  const ts0Mod = floorMod(ts0, circumferenceM);
  const prod = ts0Mod * tileRem;
  let baseS: number;
  if (Number.isFinite(prod)) {
    baseS = floorMod(prod, circumferenceM);
  } else {
    let acc = 0;
    let a = ts0Mod;
    let b = TILE_BASE_M;
    while (b >= 1) {
      if (b % 2 >= 1) {
        acc = floorMod(acc + a, circumferenceM);
      }
      a = floorMod(a + a, circumferenceM);
      b = Math.floor(b / 2);
    }
    baseS = acc;
  }
  const wrapped = floorMod(baseS + floorMod(s, circumferenceM), circumferenceM);
  return Number.isFinite(wrapped) ? zeroNorm(wrapped) : 0;
}

/**
 * Golden-hour solar elevation envelope in `[0, 1]`:
 * - Strictly `0` below horizon (`sunZ <= 0.005`) and at high noon (`sunZ >= 0.55`).
 * - Peaks gracefully across golden dawn/dusk (`sunZ` in `[0.02, 0.35]`).
 */
export function sunShaftsGoldenHourFactor(sunZ: number): number {
  if (!Number.isFinite(sunZ) || sunZ <= 0.005 || sunZ >= SUN_SHAFTS_MAX_SUN_Z) return 0;
  const rise = smoothstep(0.005, 0.06, sunZ);
  const fall = 1 - smoothstep(0.28, SUN_SHAFTS_MAX_SUN_Z, sunZ);
  return clamp(rise * fall, 0, 1);
}

/**
 * Evaluates golden-hour gating, projects the sun onto screen UV space, and packs
 * `SunShaftsUniforms` (16 floats / 64 bytes) into `out` without heap allocations.
 */
export function packSunShaftsInto(
  ring: RingSpec,
  view: SunShaftsViewInput,
  timeS: number,
  width: number,
  height: number,
  frameIndex: number,
  reducedMotion: boolean,
  override: SunShaftsDebugOverride | null,
  scratch: SunShaftsScratch,
  out: Float32Array,
  cylinderSources: boolean,
): SunShaftsPackResult {
  const outResult = scratch.result;
  const atmoDensity =
    override?.atmoDensity !== undefined && Number.isFinite(override.atmoDensity)
      ? clamp(override.atmoDensity, 0, 2)
      : clamp(ring.atmosphere?.density ?? 0, 0, 2);
  if (atmoDensity <= 0.02) {
    return writePackResult(outResult, false, 'airless', 0, 0.5, 0.5);
  }

  const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 50_000;
  const camUClamped = clamp(view.u, -halfW, halfW);
  const camAbsS = wrapSunShaftsAbsS(view, ring.circumferenceM);
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const sample = scratch.light;
  frameLightAtInto(ring, camAbsS, camUClamped, safeTimeS, sample, cylinderSources);

  const rawVis =
    override?.sunVisible !== undefined && Number.isFinite(override.sunVisible)
      ? override.sunVisible
      : sample.sunVisible;
  const sunVis = clamp(rawVis, 0, 1);
  if (sunVis <= SUN_SHAFTS_MIN_SUN_VIS) {
    return writePackResult(outResult, false, 'night', 0, 0.5, 0.5);
  }

  const rawDir = override?.sunDirLocal ?? sample.sunDirLocal;
  const sx = rawDir[0] ?? 0;
  const sy = rawDir[1] ?? 0;
  const sz = rawDir[2] ?? 1;
  if (!Number.isFinite(sx) || !Number.isFinite(sy) || !Number.isFinite(sz)) {
    return writePackResult(outResult, false, 'invalid-view', 0, 0.5, 0.5);
  }
  const sLen = Math.hypot(sx, sy, sz);
  if (sLen <= 1e-5) {
    return writePackResult(outResult, false, 'invalid-view', 0, 0.5, 0.5);
  }
  const sunX = sx / sLen;
  const sunY = sy / sLen;
  const sunZ = sz / sLen;

  if (sunZ <= 0.005) {
    return writePackResult(outResult, false, 'below-horizon', 0, 0.5, 0.5);
  }
  if (sunZ > SUN_SHAFTS_MAX_SUN_Z) {
    return writePackResult(outResult, false, 'high-noon', 0, 0.5, 0.5);
  }

  const golden = sunShaftsGoldenHourFactor(sunZ);
  if (golden <= 0.002) {
    return writePackResult(outResult, false, 'high-noon', 0, 0.5, 0.5);
  }

  if (!fillCameraFrustumBasis(view.yaw, view.pitch, view.fovRad, width, height, scratch.frustum)) {
    return writePackResult(outResult, false, 'invalid-view', 0, 0.5, 0.5);
  }

  const fr = scratch.frustum;
  const dotFwd = sunX * fr.fx + sunY * fr.fy + sunZ * fr.fz;
  if (dotFwd <= 0.12) {
    return writePackResult(outResult, false, 'behind-camera', 0, 0.5, 0.5);
  }

  const dotRight = sunX * fr.rx + sunY * fr.ry;
  const dotUp = sunX * fr.ux + sunY * fr.uy + sunZ * fr.uz;
  const ndcX = (dotRight / dotFwd) * fr.fa;
  const ndcY = (dotUp / dotFwd) * fr.f;
  const sunUvX = 0.5 + 0.5 * ndcX;
  const sunUvY = 0.5 - 0.5 * ndcY;

  const edgeDist = Math.max(Math.abs(sunUvX - 0.5), Math.abs(sunUvY - 0.5)) * 2.0;
  const edgeFade = (1 - smoothstep(0.85, 1.85, edgeDist)) * smoothstep(0.12, 0.42, dotFwd);
  if (edgeFade <= 0.005) {
    return writePackResult(outResult, false, 'off-screen', 0, sunUvX, sunUvY);
  }

  const atmoGain =
    smoothstep(0.02, 0.55, atmoDensity) *
    (0.75 + 0.35 * clamp(ring.atmosphere?.haze ?? 0.3, 0, 1.5));
  const visGain = smoothstep(SUN_SHAFTS_MIN_SUN_VIS, 0.25, sunVis);
  const intensity =
    override?.intensity !== undefined && Number.isFinite(override.intensity)
      ? clamp(override.intensity, 0, 3)
      : 1;
  const strength = clamp(golden * atmoGain * visGain * edgeFade * intensity, 0, 2.5);
  if (strength <= 0.002) {
    return writePackResult(outResult, false, 'off-screen', 0, sunUvX, sunUvY);
  }

  // Warm dawn/dusk amber-gold atmospheric scattering tint (deepens toward copper at very low sun).
  const starCol = ring.star?.colorRGB;
  const sr = starCol && Number.isFinite(starCol[0]) ? clamp(starCol[0], 0.1, 2) : 1;
  const sg = starCol && Number.isFinite(starCol[1]) ? clamp(starCol[1], 0.1, 2) : 0.95;
  const sb = starCol && Number.isFinite(starCol[2]) ? clamp(starCol[2], 0.1, 2) : 0.88;
  const lowCopper = 1 - smoothstep(0.04, 0.24, sunZ);
  const tintR = sr * (1.06 + 0.18 * lowCopper);
  const tintG = sg * (0.72 - 0.22 * lowCopper);
  const tintB = sb * (0.34 - 0.18 * lowCopper);

  const safeFrame = Number.isFinite(frameIndex) ? Math.floor(Math.max(0, frameIndex)) : 0;
  const jitterPhase = reducedMotion ? 0 : safeFrame & 63;

  // vec4 0: sunScreen (sunUvX, sunUvY, dotFwd, edgeFade)
  out[0] = zeroNorm(sunUvX);
  out[1] = zeroNorm(sunUvY);
  out[2] = zeroNorm(dotFwd);
  out[3] = zeroNorm(edgeFade);
  // vec4 1: sunDir (sunX, sunY, sunZ, shaftStrength)
  out[4] = zeroNorm(sunX);
  out[5] = zeroNorm(sunY);
  out[6] = zeroNorm(sunZ);
  out[7] = zeroNorm(strength);
  // vec4 2: tint (tintR, tintG, tintB, maxRadianceCap)
  out[8] = zeroNorm(tintR);
  out[9] = zeroNorm(tintG);
  out[10] = zeroNorm(tintB);
  out[11] = SUN_SHAFTS_MAX_RADIANCE;
  // vec4 3: config (densityScale, decay, jitterPhase, reducedMotionFlag)
  out[12] = 0.88;
  out[13] = 0.89;
  out[14] = zeroNorm(jitterPhase);
  out[15] = reducedMotion ? 1 : 0;

  return writePackResult(outResult, true, 'ok', strength, sunUvX, sunUvY);
}
