// Pure CPU fast-skip gates, conservative solar-cone frustum check, analytic O(1) O'Neill Option B
// barrel window mask, left-handed Arcward camera basis, and uniform packing for `?flags=eclipse-corona`.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  ECLIPSE_CORONA_MAX_HDR,
  ECLIPSE_CORONA_MAX_SUN_VISIBLE,
  ECLIPSE_CORONA_MIN_SUN_ELEV_RAD,
  ECLIPSE_CORONA_MIN_SUN_VISIBLE,
  ECLIPSE_CORONA_UNIFORM_FLOATS,
  type EclipseCoronaDebugOverride,
  type EclipseCoronaHabitatMode,
  type EclipseCoronaSkipReason,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;

export interface MutableEclipseCoronaPackResult {
  active: boolean;
  reason: EclipseCoronaSkipReason;
  mode: EclipseCoronaHabitatMode | null;
  bandPairs: number;
  sunElevRad: number;
  sunVisible: number;
  diamondWeight: number;
  strength: number;
}

export interface EclipseCoronaScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: MutableEclipseCoronaPackResult;
}

export function createEclipseCoronaScratch(): EclipseCoronaScratch {
  return {
    light: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      mode: null,
      bandPairs: 0,
      sunElevRad: 0,
      sunVisible: 0,
      diamondWeight: 0,
      strength: 0,
    },
  };
}

export interface EclipseCoronaPackResult {
  readonly active: boolean;
  readonly reason: EclipseCoronaSkipReason;
  readonly mode: EclipseCoronaHabitatMode | null;
  readonly bandPairs: number;
  readonly sunElevRad: number;
  readonly sunVisible: number;
  readonly diamondWeight: number;
  readonly strength: number;
}

function writeEclipseCoronaOut(
  target: MutableEclipseCoronaPackResult | undefined,
  active: boolean,
  reason: EclipseCoronaSkipReason,
  mode: EclipseCoronaHabitatMode | null,
  bandPairs: number,
  sunElevRad: number,
  sunVisible: number,
  diamondWeight: number,
  strength: number,
): EclipseCoronaPackResult {
  if (!target) {
    return { active, reason, mode, bandPairs, sunElevRad, sunVisible, diamondWeight, strength };
  }
  target.active = active;
  target.reason = reason;
  target.mode = mode;
  target.bandPairs = bandPairs;
  target.sunElevRad = sunElevRad;
  target.sunVisible = sunVisible;
  target.diamondWeight = diamondWeight;
  target.strength = strength;
  return target;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepEC(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return cond === 'wrecked';
}

function mixSeedPhase(seed: unknown): number {
  if (typeof seed !== 'bigint') return 0;
  const mixed = BigInt.asUintN(64, (seed ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n);
  return (Number(mixed & 0xffffffn) / 0x1000000) * TWO_PI;
}

/**
 * Normalizes O'Neill cylinder band-pair count for `?flags=eclipse-corona`:
 * - Open rings (`ends !== 'caps'`) -> `0`.
 * - Explicit finite `bands < 2` -> `0` (Option A closed solid hull -> `'option-a'` skip).
 * - Explicit finite `bands >= 2` -> `windowBandPairCount(ring)` (even `6` & odd `3` -> `3` pairs).
 * - Omitted or non-finite `bands` on `'oneill-banded-v1'` -> `3` pairs (defaulted Option B).
 */
export function eclipseCoronaBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const rawBands = (ring as RingSpec & { bands?: unknown }).bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    return rawBands < 2 ? 0 : windowBandPairCount(ring);
  }
  const rawGen = (ring as RingSpec & { generator?: unknown }).generator;
  if (typeof rawGen === 'string' && rawGen.trim().toLowerCase() === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

/** Overflow-safe modular circumferential coordinate `absS(view) mod circM` for huge `ts0`. */
function wrapEclipseCoronaAbsS(view: Readonly<ViewState>, circM: number): number {
  const sMod = Number.isFinite(view.s) ? floorMod(view.s, circM) : 0;
  const ts0 = Number.isFinite(view.ts0) ? view.ts0 : 0;
  if (ts0 === 0) return sMod;
  const tilesPerWrap = circM / TILE_BASE_M;
  if (Number.isFinite(tilesPerWrap) && tilesPerWrap > 0) {
    return floorMod(floorMod(ts0, tilesPerWrap) * TILE_BASE_M + sMod, circM);
  }
  return floorMod(floorMod(ts0, circM) * floorMod(TILE_BASE_M, circM) + sMod, circM);
}

/**
 * Conservative angular frustum visibility test for the eclipse solar cone (`cosSun >= 0.94`,
 * `acos(0.94) ~= 0.348 rad`, with `+0.032 rad` safety margin -> `0.38 rad`).
 * Returns `false` ONLY when mathematically guaranteed that no frustum ray can enter the solar cone.
 */
export function isEclipseCoronaInFrustum(
  fx: number,
  fy: number,
  fz: number,
  tanHalfX: number,
  tanHalfY: number,
  sunX: number,
  sunY: number,
  sunZ: number,
): boolean {
  if (
    !Number.isFinite(fx) ||
    !Number.isFinite(fy) ||
    !Number.isFinite(fz) ||
    !Number.isFinite(tanHalfX) ||
    !Number.isFinite(tanHalfY) ||
    !Number.isFinite(sunX) ||
    !Number.isFinite(sunY) ||
    !Number.isFinite(sunZ)
  ) {
    return false;
  }
  const frustumHalfDiag = Math.atan(Math.hypot(tanHalfX, tanHalfY));
  const coneRad = 0.38;
  const dot = Math.max(-1, Math.min(1, fx * sunX + fy * sunY + fz * sunZ));
  return Math.acos(dot) <= frustumHalfDiag + coneRad;
}

/**
 * Analytic `O(1)` O'Neill Option B barrel Window Strip aperture mask matching `eclipse-corona.wgsl` verbatim.
 * - Returns exact `0` on opaque end-cap discs (`|hitY| >= halfWOverR`) and solid Land Strips
 *   (`bandPhase <= 0.508` or `bandPhase >= 0.992`), feathering smoothly to `1` inside open Window Strips.
 */
export function eclipseCoronaWindowMask(
  rayX: number,
  rayY: number,
  rayZ: number,
  u0OverR: number,
  rc: number,
  halfWOverR: number,
  camSNorm: number,
  bandPairs: number,
): number {
  if (
    !Number.isFinite(rayX) ||
    !Number.isFinite(rayY) ||
    !Number.isFinite(rayZ) ||
    !Number.isFinite(u0OverR) ||
    !Number.isFinite(rc) ||
    !Number.isFinite(halfWOverR) ||
    !Number.isFinite(camSNorm) ||
    !(bandPairs >= 1) ||
    !(halfWOverR > 0)
  ) {
    return 0;
  }

  const a = rayX * rayX + rayZ * rayZ;
  if (!(a > 1e-8)) {
    return 0;
  }
  const b = -rc * rayZ;
  const c = rc * rc - 1;
  const disc = b * b - a * c;
  if (!(disc > 0)) return 0;
  const tBarrel = (-b + Math.sqrt(disc)) / a;
  if (!(tBarrel > 0)) return 0;

  const hitY = u0OverR + tBarrel * rayY;
  const absHitY = Math.abs(hitY);
  if (absHitY >= halfWOverR) {
    return 0;
  }

  const hitX = tBarrel * rayX;
  const hitZ = -rc + tBarrel * rayZ;
  const dTheta = Math.atan2(hitX, -hitZ);
  const sNorm = floorMod(camSNorm + dTheta * INV_TWO_PI, 1);
  const bandPhase = floorMod(sNorm * bandPairs, 1);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) {
    return 0;
  }

  const winIn = smoothstepEC(0.508, 0.532, bandPhase);
  const winOut = 1 - smoothstepEC(0.968, 0.992, bandPhase);
  const capEdge = 1 - smoothstepEC(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp01(winIn * winOut * capEdge);
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 36`).
 * - Supports BOTH `open-ring` and `oneill-option-b` (normalizing even `6` & odd `3` bands via `windowBandPairCount`),
 *   and works on BOTH airless and atmospheric worlds alike.
 * - Activates strictly during partial/near-total shadow-square or shutter occultation (`0.01 <= sunVisible <= 0.45`
 *   with `sunElevRad > 0.02`).
 * - Strict `0`-draw skips: `option-a`, `wrecked`, `full-sun`, `total-night`, `away`, `zero-viewport`,
 *   `invalid-view`, `disabled`, `uninitialized`.
 */
export function packEclipseCoronaInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  lightTimeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: EclipseCoronaDebugOverride | null,
  scratch: EclipseCoronaScratch,
  out: Float32Array,
  cylinderSources: boolean,
  resultOut?: MutableEclipseCoronaPackResult,
): EclipseCoronaPackResult {
  if (!ring || typeof ring !== 'object') {
    return writeEclipseCoronaOut(resultOut, false, 'uninitialized', null, 0, 0, 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeEclipseCoronaOut(resultOut, false, 'wrecked', null, 0, 0, 0, 0, 0);
  }

  const capped = isCappedCylinder(ring);
  const bandPairs = capped ? eclipseCoronaBandPairCount(ring) : 0;
  if (capped && bandPairs <= 0) {
    return writeEclipseCoronaOut(resultOut, false, 'option-a', null, 0, 0, 0, 0, 0);
  }
  const mode: EclipseCoronaHabitatMode = capped ? 'oneill-option-b' : 'open-ring';

  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return writeEclipseCoronaOut(resultOut, false, 'zero-viewport', mode, bandPairs, 0, 0, 0, 0);
  }

  if (
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(view.fovRad) ||
    !(ring.circumferenceM > 0) ||
    !(ring.widthM > 0)
  ) {
    return writeEclipseCoronaOut(resultOut, false, 'invalid-view', mode, bandPairs, 0, 0, 0, 0);
  }

  const safeLightTimeS = finiteOr(lightTimeS, 0);
  const camAbsS = wrapEclipseCoronaAbsS(view, ring.circumferenceM);
  frameLightAtInto(ring, camAbsS, view.u, safeLightTimeS, scratch.light, cylinderSources);

  const rawSunX = finiteOr(scratch.light.sunDirLocal[0], 1);
  const rawSunY = finiteOr(scratch.light.sunDirLocal[1], 0);
  const rawSunZ = Math.max(-1, Math.min(1, finiteOr(scratch.light.sunDirLocal[2], 0)));
  const computedElevRad = Math.asin(rawSunZ);

  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? override.sunElevRad
      : computedElevRad;
  const sunVisible =
    override?.sunVisible !== undefined && Number.isFinite(override.sunVisible)
      ? clamp01(override.sunVisible)
      : clamp01(finiteOr(scratch.light.sunVisible, 0));

  if (
    sunElevRad <= ECLIPSE_CORONA_MIN_SUN_ELEV_RAD ||
    sunVisible < ECLIPSE_CORONA_MIN_SUN_VISIBLE
  ) {
    return writeEclipseCoronaOut(
      resultOut,
      false,
      'total-night',
      mode,
      bandPairs,
      sunElevRad,
      sunVisible,
      0,
      0,
    );
  }

  if (sunVisible > ECLIPSE_CORONA_MAX_SUN_VISIBLE) {
    return writeEclipseCoronaOut(
      resultOut,
      false,
      'full-sun',
      mode,
      bandPairs,
      sunElevRad,
      sunVisible,
      0,
      0,
    );
  }

  // Smooth eclipse drama peaking near second/third contact (`sunVisible ~ 0.04..0.18`).
  const contactRise = smoothstepEC(ECLIPSE_CORONA_MIN_SUN_VISIBLE, 0.045, sunVisible);
  const contactFade = 1 - smoothstepEC(0.24, ECLIPSE_CORONA_MAX_SUN_VISIBLE, sunVisible);
  const horizonFade = smoothstepEC(ECLIPSE_CORONA_MIN_SUN_ELEV_RAD, 0.09, sunElevRad);

  // Airless worlds show ultra-crisp streamers (`1.0`), atmospheric worlds stay richly luminous (`0.84..1.0`).
  const density = finiteOr(ring.atmosphere?.density, 1);
  const clarity = 1 - 0.16 * smoothstepEC(0, 1.8, Math.max(0, density));

  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(
    (0.25 + 0.75 * contactRise) * contactFade * horizonFade * clarity * strengthScale,
  );

  // Pearlescent Diamond-Ring bead spikes sharpest right at grazing contact (`sunVisible ~ 0.02..0.16`).
  const diamondWeight = clamp01(
    smoothstepEC(0.01, 0.035, sunVisible) * (1 - smoothstepEC(0.11, 0.28, sunVisible)),
  );

  if (strength <= 1e-4) {
    return writeEclipseCoronaOut(
      resultOut,
      false,
      'disabled',
      mode,
      bandPairs,
      sunElevRad,
      sunVisible,
      diamondWeight,
      0,
    );
  }

  // Compute unit solar direction (`sunDir` override or light sample aligned to `sunElevRad`).
  let sunX: number;
  let sunY: number;
  let sunZ: number;
  if (override?.sunDir) {
    const ox = finiteOr(override.sunDir[0], 1);
    const oy = finiteOr(override.sunDir[1], 0);
    const oz = finiteOr(override.sunDir[2], 0.3);
    const olen = Math.hypot(ox, oy, oz);
    if (olen > 1e-5) {
      sunX = ox / olen;
      sunY = oy / olen;
      sunZ = oz / olen;
    } else {
      sunX = 1;
      sunY = 0;
      sunZ = 0.3;
    }
  } else {
    const hLen = Math.hypot(rawSunX, rawSunY);
    const hx = hLen > 1e-5 ? rawSunX / hLen : 1;
    const hy = hLen > 1e-5 ? rawSunY / hLen : 0;
    const cosE = Math.cos(sunElevRad);
    const sinE = Math.sin(sunElevRad);
    sunX = hx * cosE;
    sunY = hy * cosE;
    sunZ = sinE;
  }

  // Left-handed Arcward camera basis matching packages/render/src/frame/camera.ts verbatim:
  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const safeFov = Math.max(0.2, Math.min(2.6, view.fovRad));
  const tanHalfY = Math.tan(safeFov * 0.5);
  const tanHalfX = tanHalfY * (widthPx / heightPx);

  if (!isEclipseCoronaInFrustum(fx, fy, fz, tanHalfX, tanHalfY, sunX, sunY, sunZ)) {
    return writeEclipseCoronaOut(
      resultOut,
      false,
      'away',
      mode,
      bandPairs,
      sunElevRad,
      sunVisible,
      diamondWeight,
      0,
    );
  }

  // Pole-safe orthonormal solar disc tangent basis `(sunRight, sunUp)` orthogonal to `sunDir`.
  let refX = 0;
  let refY = 0;
  let refZ = 1;
  if (Math.abs(sunZ) > 0.94) {
    refX = 1;
    refY = 0;
    refZ = 0;
  }
  const rtX = sunY * refZ - sunZ * refY;
  const rtY = sunZ * refX - sunX * refZ;
  const rtZ = sunX * refY - sunY * refX;
  const rtLen = Math.hypot(rtX, rtY, rtZ);
  const invRt = rtLen > 1e-6 ? 1 / rtLen : 1;
  const sunRightX = rtX * invRt;
  const sunRightY = rtY * invRt;
  const sunRightZ = rtZ * invRt;
  const sunUpX = sunY * sunRightZ - sunZ * sunRightY;
  const sunUpY = sunZ * sunRightX - sunX * sunRightZ;
  const sunUpZ = sunX * sunRightY - sunY * sunRightX;

  const seedPhase = mixSeedPhase(ring.seed);
  const beadAngleRad =
    override?.beadAngleRad !== undefined && Number.isFinite(override.beadAngleRad)
      ? override.beadAngleRad
      : 0.55 + 0.4 * Math.sin(seedPhase);

  const effectiveReducedMotion = override?.reducedMotion ?? reducedMotion;
  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS)
      ? override.timeS
      : safeLightTimeS;
  // Exact 0-byte freeze under reducedMotion: shimmer phase locks to 0.
  const animPhase = effectiveReducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600) * 0.65;

  const radiusM = ring.circumferenceM * INV_TWO_PI;
  const invR = radiusM > 1e-3 ? 1 / radiusM : 0;
  const clampedH = clampSkyBasinHeightM(ring, view.u, view.h);
  const rc = Math.max(0.001, Math.min(0.9999, (radiusM - clampedH) * invR));
  const u0OverR = view.u * invR;
  const halfWOverR = ring.widthM * 0.5 * invR;
  const camSNorm = floorMod(camAbsS / ring.circumferenceM, 1);

  if (out.length >= ECLIPSE_CORONA_UNIFORM_FLOATS) {
    // [0..3] camFwd: xyz, tanHalfY
    out[0] = fx;
    out[1] = fy;
    out[2] = fz;
    out[3] = tanHalfY;
    // [4..7] camRight: xyz, tanHalfX
    out[4] = rx;
    out[5] = ry;
    out[6] = rz;
    out[7] = tanHalfX;
    // [8..11] camUp: xyz, diamondWeight
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = diamondWeight;
    // [12..15] sunDir: xyz, strength
    out[12] = sunX;
    out[13] = sunY;
    out[14] = sunZ;
    out[15] = strength;
    // [16..19] sunRight: xyz, animPhase
    out[16] = sunRightX;
    out[17] = sunRightY;
    out[18] = sunRightZ;
    out[19] = animPhase;
    // [20..23] sunUp: xyz, maxHdr
    out[20] = sunUpX;
    out[21] = sunUpY;
    out[22] = sunUpZ;
    out[23] = ECLIPSE_CORONA_MAX_HDR;
    // [24..27] habitat: modeFlag (0=open-ring, 1=option-b), bandPairs, camSNorm, seedPhase
    out[24] = mode === 'oneill-option-b' ? 1 : 0;
    out[25] = bandPairs;
    out[26] = camSNorm;
    out[27] = seedPhase;
    // [28..31] cyl: u0OverR, rc, halfWOverR, beadAngleRad
    out[28] = u0OverR;
    out[29] = rc;
    out[30] = halfWOverR;
    out[31] = beadAngleRad;
    // [32..35] extra: cos(beadAngle), sin(beadAngle), clarity, sunVisible
    out[32] = Math.cos(beadAngleRad);
    out[33] = Math.sin(beadAngleRad);
    out[34] = clarity;
    out[35] = sunVisible;
  }

  return writeEclipseCoronaOut(
    resultOut,
    true,
    'active',
    mode,
    bandPairs,
    sunElevRad,
    sunVisible,
    diamondWeight,
    strength,
  );
}
