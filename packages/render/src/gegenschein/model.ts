// Pure CPU fast-skip gates, conservative antisolar frustum cone check, analytic O(1) O'Neill Option B
// barrel window mask, left-handed Arcward camera basis, and uniform packing for `?flags=gegenschein`.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  GEGENSCHEIN_MAX_HDR,
  GEGENSCHEIN_MAX_SUN_ELEV_RAD,
  GEGENSCHEIN_UNIFORM_FLOATS,
  type GegenscheinDebugOverride,
  type GegenscheinHabitatMode,
  type GegenscheinSkipReason,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;

export interface GegenscheinScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export function createGegenscheinScratch(): GegenscheinScratch {
  return { light: createLightSample() };
}

export interface GegenscheinPackResult {
  readonly active: boolean;
  readonly reason: GegenscheinSkipReason;
  readonly mode: GegenscheinHabitatMode | null;
  readonly bandPairs: number;
  readonly sunElevRad: number;
  readonly clarity: number;
  readonly strength: number;
}

export interface MutableGegenscheinPackResult {
  active: boolean;
  reason: GegenscheinSkipReason;
  mode: GegenscheinHabitatMode | null;
  bandPairs: number;
  sunElevRad: number;
  clarity: number;
  strength: number;
}

/**
 * Overflow-safe wrapped along-ring coordinate in `[0, circM)`.
 * Avoids `pos.ts0 * TILE_BASE_M` float64 overflow when `ts0` is near `1e305`.
 */
export function wrapGegenscheinAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return 0;
  }
  const tilesPerCirc = circM / TILE_BASE_M;
  const wrappedTile = floorMod(pos.ts0, tilesPerCirc);
  const wrappedS = floorMod(pos.s, circM);
  const wrapped = floorMod(wrappedTile * TILE_BASE_M + wrappedS, circM);
  return wrapped === 0 ? 0 : wrapped;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepGG(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return cond === 'wrecked';
}

function mixSeedPhase(seed: bigint): number {
  const mixed = BigInt.asUintN(64, (seed ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n);
  return (Number(mixed & 0xffffffn) / 0x1000000) * TWO_PI;
}

/**
 * Airless-crisp vs dense-attenuated deep-sky clarity (`1.0` in vacuum/airless space, attenuating smoothly
 * toward `0.42` in thick sea-level atmospheres due to Rayleigh/aerosol extinction).
 */
export function gegenscheinClarityForDensity(density: number): number {
  const d = Number.isFinite(density) ? Math.max(0, density) : 1;
  return 1 - 0.58 * smoothstepGG(0, 1.8, d);
}

/**
 * Conservative angular frustum visibility test for the antisolar counterglow cone (`cosAnti >= 0.88`,
 * `acos(0.88) ~= 0.495 rad`, with `+0.025 rad` safety margin).
 * Returns `false` ONLY when mathematically guaranteed that no frustum ray can enter the antisolar cone.
 */
export function isGegenscheinInFrustum(
  fx: number,
  fy: number,
  fz: number,
  tanHalfX: number,
  tanHalfY: number,
  antiX: number,
  antiY: number,
  antiZ: number,
): boolean {
  if (
    !Number.isFinite(fx) ||
    !Number.isFinite(fy) ||
    !Number.isFinite(fz) ||
    !Number.isFinite(tanHalfX) ||
    !Number.isFinite(tanHalfY) ||
    !Number.isFinite(antiX) ||
    !Number.isFinite(antiY) ||
    !Number.isFinite(antiZ)
  ) {
    return false;
  }
  const frustumHalfDiag = Math.atan(Math.hypot(tanHalfX, tanHalfY));
  const coneRad = 0.52;
  const dot = Math.max(-1, Math.min(1, fx * antiX + fy * antiY + fz * antiZ));
  return Math.acos(dot) <= frustumHalfDiag + coneRad;
}

/**
 * Analytic `O(1)` O'Neill Option B barrel Window Strip aperture mask matching `gegenschein.wgsl` verbatim.
 * - Returns exact `0` on opaque end-cap discs (`|hitY| >= halfWOverR`) and solid Land Strips
 *   (`bandPhase <= 0.508` or `bandPhase >= 0.992`), feathering smoothly to `1` inside open Window Strips.
 */
export function gegenscheinWindowMask(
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

  const winIn = smoothstepGG(0.508, 0.532, bandPhase);
  const winOut = 1 - smoothstepGG(0.968, 0.992, bandPhase);
  const capEdge = 1 - smoothstepGG(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp01(winIn * winOut * capEdge);
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 36`).
 * - Supports BOTH `open-ring` and `oneill-option-b` (normalizing even `6` & odd `3` bands via `windowBandPairCount`).
 * - Activates in deep night (`sunElevRad < -0.10`) or during shadow-square eclipse (`sunVisible <= 0.05` & `skyLight <= 0.22`).
 * - Airless worlds (`density === 0`) are crispest (`clarity === 1.0`), while dense atmospheres gently attenuate.
 * - Strict `0`-draw skips: `option-a`, `wrecked`, `daylight`, `away`, `zero-viewport`, `invalid-view`, `disabled`, `uninitialized`.
 */
export function packGegenscheinInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  lightTimeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: GegenscheinDebugOverride | null,
  scratch: GegenscheinScratch,
  out: Float32Array,
  cylinderSources: boolean,
  resultOut?: MutableGegenscheinPackResult,
): GegenscheinPackResult {
  const writeResult = (
    active: boolean,
    reason: GegenscheinSkipReason,
    mode: GegenscheinHabitatMode | null,
    bandPairs: number,
    sunElevRad: number,
    clarity: number,
    strength: number,
  ): GegenscheinPackResult => {
    if (resultOut) {
      resultOut.active = active;
      resultOut.reason = reason;
      resultOut.mode = mode;
      resultOut.bandPairs = bandPairs;
      resultOut.sunElevRad = sunElevRad;
      resultOut.clarity = clarity;
      resultOut.strength = strength;
      return resultOut;
    }
    return { active, reason, mode, bandPairs, sunElevRad, clarity, strength };
  };

  if (!ring || typeof ring !== 'object') {
    return writeResult(false, 'uninitialized', null, 0, 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeResult(false, 'wrecked', null, 0, 0, 0, 0);
  }

  const capped = isCappedCylinder(ring);
  const bandPairs = capped ? windowBandPairCount(ring) : 0;
  if (capped && bandPairs <= 0) {
    return writeResult(false, 'option-a', null, 0, 0, 0, 0);
  }
  const mode: GegenscheinHabitatMode = capped ? 'oneill-option-b' : 'open-ring';

  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return writeResult(false, 'zero-viewport', mode, bandPairs, 0, 0, 0);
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
    return writeResult(false, 'invalid-view', mode, bandPairs, 0, 0, 0);
  }

  const camAbsS = wrapGegenscheinAbsS(view, ring.circumferenceM);
  frameLightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light, cylinderSources);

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
  const skyLight =
    override?.skyLight !== undefined && Number.isFinite(override.skyLight)
      ? clamp01(override.skyLight)
      : clamp01(finiteOr(scratch.light.skyLight, 0));

  const isDeepNight = sunElevRad < GEGENSCHEIN_MAX_SUN_ELEV_RAD;
  const isShadowEclipse = sunVisible <= 0.05 && skyLight <= 0.22;
  if (!isDeepNight && !isShadowEclipse) {
    return writeResult(false, 'daylight', mode, bandPairs, sunElevRad, 0, 0);
  }

  // Deep-night smooth ramp (`-0.10 -> -0.26 rad`) or shadow-square eclipse darkness factor.
  const nightDarkness = isDeepNight ? smoothstepGG(-0.1, -0.26, sunElevRad) : 0;
  const eclipseDarkness = isShadowEclipse ? (1 - smoothstepGG(0.02, 0.22, skyLight)) * 0.92 : 0;
  const darkness = Math.max(nightDarkness, eclipseDarkness);

  const density = finiteOr(ring.atmosphere?.density, 1);
  const clarity = gegenscheinClarityForDensity(density);
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01((0.3 + 0.7 * darkness) * clarity * strengthScale);

  if (strength <= 1e-4) {
    return writeResult(false, 'disabled', mode, bandPairs, sunElevRad, clarity, 0);
  }

  // Compute unit antisolar direction (`-sunDirLocal`, or explicit override).
  let antiX: number;
  let antiY: number;
  let antiZ: number;
  if (override?.antiSunDir) {
    const ox = finiteOr(override.antiSunDir[0], 1);
    const oy = finiteOr(override.antiSunDir[1], 0);
    const oz = finiteOr(override.antiSunDir[2], 0.35);
    const olen = Math.hypot(ox, oy, oz);
    if (olen > 1e-5) {
      antiX = ox / olen;
      antiY = oy / olen;
      antiZ = oz / olen;
    } else {
      antiX = 1;
      antiY = 0;
      antiZ = 0.35;
    }
  } else {
    // Reconstruct antisolar direction consistent with `sunElevRad` (when overridden) and horizontal solar azimuth.
    const hLen = Math.hypot(rawSunX, rawSunY);
    const horizSunX = hLen > 1e-5 ? rawSunX / hLen : 1;
    const horizSunY = hLen > 1e-5 ? rawSunY / hLen : 0;
    const cosE = Math.cos(sunElevRad);
    const sinE = Math.sin(sunElevRad);
    antiX = -horizSunX * cosE;
    antiY = -horizSunY * cosE;
    antiZ = -sinE;
  }

  // On open rings, if the antisolar point is deep below the horizon (`antiZ < -0.52`), the cone cannot clear `ray.z >= 0.01`.
  if (mode === 'open-ring' && antiZ < -0.52) {
    return writeResult(false, 'away', mode, bandPairs, sunElevRad, clarity, 0);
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

  if (!isGegenscheinInFrustum(fx, fy, fz, tanHalfX, tanHalfY, antiX, antiY, antiZ)) {
    return writeResult(false, 'away', mode, bandPairs, sunElevRad, clarity, 0);
  }

  // Build orthonormal ecliptic-plane axes `(eclTan, eclPerp)` around `antiDir` for the ~14° × 8° ellipse.
  let refX = 0;
  let refY = 0;
  let refZ = 1;
  if (Math.abs(antiZ) > 0.94) {
    refX = 1;
    refY = 0;
    refZ = 0;
  }
  // rawT = normalize(cross(antiDir, ref))
  const rtX = antiY * refZ - antiZ * refY;
  const rtY = antiZ * refX - antiX * refZ;
  const rtZ = antiX * refY - antiY * refX;
  const rtLen = Math.hypot(rtX, rtY, rtZ);
  const invRt = rtLen > 1e-6 ? 1 / rtLen : 1;
  const t0X = rtX * invRt;
  const t0Y = rtY * invRt;
  const t0Z = rtZ * invRt;
  // b0 = cross(antiDir, t0)
  const b0X = antiY * t0Z - antiZ * t0Y;
  const b0Y = antiZ * t0X - antiX * t0Z;
  const b0Z = antiX * t0Y - antiY * t0X;

  const seedPhase = mixSeedPhase(ring.seed);
  const tiltRad = 0.24 * Math.sin(seedPhase);
  const ct = Math.cos(tiltRad);
  const st = Math.sin(tiltRad);
  const eclTanX = t0X * ct + b0X * st;
  const eclTanY = t0Y * ct + b0Y * st;
  const eclTanZ = t0Z * ct + b0Z * st;
  const eclPerpX = -t0X * st + b0X * ct;
  const eclPerpY = -t0Y * st + b0Y * ct;
  const eclPerpZ = -t0Z * st + b0Z * ct;

  const effectiveReducedMotion = override?.reducedMotion ?? reducedMotion;
  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : lightTimeS;
  // Exact 0-byte freeze under reducedMotion: shimmer phase locks to 0.
  const animPhase = effectiveReducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600) * 0.5;

  const radiusM = ring.circumferenceM * INV_TWO_PI;
  const invR = radiusM > 1e-3 ? 1 / radiusM : 0;
  const clampedH = clampSkyBasinHeightM(ring, view.u, view.h);
  const rc = Math.max(0.001, Math.min(0.9999, (radiusM - clampedH) * invR));
  const u0OverR = view.u * invR;
  const halfWOverR = ring.widthM * 0.5 * invR;
  const camSNorm = floorMod(camAbsS / ring.circumferenceM, 1);

  if (out.length >= GEGENSCHEIN_UNIFORM_FLOATS) {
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
    // [8..11] camUp: xyz, clarity
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = clarity;
    // [12..15] antiDir: xyz, strength
    out[12] = antiX;
    out[13] = antiY;
    out[14] = antiZ;
    out[15] = strength;
    // [16..19] eclTan: xyz, animPhase
    out[16] = eclTanX;
    out[17] = eclTanY;
    out[18] = eclTanZ;
    out[19] = animPhase;
    // [20..23] eclPerp: xyz, maxHdr
    out[20] = eclPerpX;
    out[21] = eclPerpY;
    out[22] = eclPerpZ;
    out[23] = GEGENSCHEIN_MAX_HDR;
    // [24..27] habitat: modeFlag (0=open-ring, 1=option-b), bandPairs, camSNorm, seedPhase
    out[24] = mode === 'oneill-option-b' ? 1 : 0;
    out[25] = bandPairs;
    out[26] = camSNorm;
    out[27] = seedPhase;
    // [28..31] cyl: u0OverR, rc, halfWOverR, darkness
    out[28] = u0OverR;
    out[29] = rc;
    out[30] = halfWOverR;
    out[31] = darkness;
    // [32..35] extra: invWidth, invHeight, 0, 0
    out[32] = 1 / widthPx;
    out[33] = 1 / heightPx;
    out[34] = 0;
    out[35] = 0;
  }

  return writeResult(true, 'active', mode, bandPairs, sunElevRad, clarity, strength);
}
