// Physical 42-degree primary & 51-degree secondary double rainbow with supernumerary
// interference fringes (`?flags=sky-rainbow`, order 351). Zero GPU API dependencies;
// zero per-frame heap allocations.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { NEAR_M } from '../frame/camera.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';

export const SKY_RAINBOW_FLAG = 'sky-rainbow';
export const SKY_RAINBOW_PASS_ORDER = PASS_ORDER.clouds + 41; // 351: unused slot after meteor-shower (350), before starwell-beams (356)
export const SKY_RAINBOW_UNIFORM_FLOATS = 24; // 96 bytes (6 x vec4f)
export const SKY_RAINBOW_UNIFORM_BYTES = SKY_RAINBOW_UNIFORM_FLOATS * 4;

export const SKY_RAINBOW_MIN_AIR_DENSITY = 0.02;
export const SKY_RAINBOW_MIN_SUN_VIS = 0.12;
export const SKY_RAINBOW_MIN_SUN_ELEV_RAD = 0.01;
/** ~42.4 deg: above this solar elevation the primary 42-deg rainbow drops below the horizon. */
export const SKY_RAINBOW_MAX_SUN_ELEV_RAD = 0.74;
/** Outer angular bound (55 deg) enclosing the 51..53.1 deg secondary bow and outer veil. */
export const SKY_RAINBOW_OUTER_ANGLE_RAD = (55.0 * Math.PI) / 180;
/** Near foreground (< 120 m) strictly occludes the distant rain-curtain rainbow. */
export const SKY_RAINBOW_MIN_FOREGROUND_DIST_M = 120;
/** WCAG-calm maximum additive HDR emission cap. */
export const SKY_RAINBOW_MAX_HDR_CAP = 0.28;

export type SkyRainbowSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'wrecked'
  | 'vacuum'
  | 'night'
  | 'high-sun'
  | 'away-from-antisolar';

export interface SkyRainbowViewInput {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface SkyRainbowDebugOverride {
  readonly sunDir?: readonly [number, number, number];
  readonly sunVisible?: number;
  readonly sunColor?: readonly [number, number, number];
  readonly strength?: number;
}

export interface SkyRainbowPackScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export interface SkyRainbowPackResult {
  readonly skip: boolean;
  readonly reason: SkyRainbowSkipReason;
  readonly strength: number;
  readonly sunElevRad: number;
  readonly dotAntiSun: number;
}

export function createSkyRainbowPackScratch(): SkyRainbowPackScratch {
  return { light: createLightSample() };
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function normalizeZero(v: number): number {
  return v === 0 ? 0 : v;
}

function mulModFinite(a: number, b: number, mod: number): number {
  const aMod = floorMod(a, mod);
  const bMod = floorMod(b, mod);
  const direct = aMod * bMod;
  if (Number.isFinite(direct)) {
    return normalizeZero(floorMod(direct, mod));
  }
  const bInt = Math.trunc(bMod);
  let res = normalizeZero(floorMod(aMod * (bMod - bInt), mod));
  let cur = aMod;
  let rem = bInt;
  while (rem > 0) {
    if (rem % 2 === 1) {
      res = floorMod(res + cur, mod);
    }
    rem = Math.floor(rem / 2);
    if (rem > 0) {
      cur = floorMod(cur + cur, mod);
    }
  }
  return normalizeZero(res);
}

/**
 * Overflow-safe circumferential wrap `(ts0 * TILE_BASE_M + s) mod circumferenceM`
 * without forming `ts0 * TILE_BASE_M` directly (stays exact even near `Number.MAX_VALUE`).
 */
export function wrapSkyRainbowAbsS(ts0: number, s: number, circumferenceM: number): number {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    const raw = safeTs0 * TILE_BASE_M + safeS;
    return Number.isFinite(raw) ? normalizeZero(raw) : 0;
  }
  const tsMod = mulModFinite(safeTs0, TILE_BASE_M, circumferenceM);
  const sMod = floorMod(safeS, circumferenceM);
  return normalizeZero(floorMod(tsMod + sMod, circumferenceM));
}

function isWreckedRing(ring: Readonly<RingSpec>): boolean {
  return typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked';
}

/**
 * Computes physical double-rainbow visibility from atmospheric density, solar visibility,
 * solar elevation in `(0.01, 0.74]` rad (`0.6..42.4 deg`), and ambient ocean/haze moisture.
 */
export function computeSkyRainbowStrength(
  ring: Readonly<RingSpec>,
  sunVisible: number,
  sunElevRad: number,
): number {
  if (isWreckedRing(ring)) return 0;
  const density = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (
    density <= SKY_RAINBOW_MIN_AIR_DENSITY ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= SKY_RAINBOW_MIN_SUN_VIS ||
    !Number.isFinite(sunElevRad) ||
    sunElevRad <= SKY_RAINBOW_MIN_SUN_ELEV_RAD ||
    sunElevRad > SKY_RAINBOW_MAX_SUN_ELEV_RAD
  ) {
    return 0;
  }

  const densityGain = smoothstep(SKY_RAINBOW_MIN_AIR_DENSITY, 0.45, density);
  const sunVisGain = smoothstep(SKY_RAINBOW_MIN_SUN_VIS, 0.45, sunVisible);
  // Peaks in crisp low-to-mid golden sun (6..32 deg) and tapers cleanly to 0 at 42.4 deg.
  const lowRise = smoothstep(SKY_RAINBOW_MIN_SUN_ELEV_RAD, 0.1, sunElevRad);
  const highFade = 1 - smoothstep(0.56, SKY_RAINBOW_MAX_SUN_ELEV_RAD, sunElevRad);
  const haze = clamp(ring.atmosphere?.haze ?? 0.3, 0, 1);
  const ocean = clamp(ring.oceanFraction ?? 0.3, 0, 1);
  const moistureGain = 0.72 + 0.28 * smoothstep(0.05, 0.65, ocean + haze * 0.65);

  return clamp(densityGain * sunVisGain * lowRise * highFade * moistureGain, 0, 1);
}

/**
 * Evaluates fast-skip conditions (`wrecked`, `vacuum`, `night`, `high-sun` > 0.74 rad, and
 * `away-from-antisolar`) and packs `SkyRainbowUniforms` (`96 B`) into `out` with zero
 * per-frame heap allocations. Mutates `resultOut` in place and returns it.
 */
export function packSkyRainbowUniformsInto(
  out: Float32Array,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<SkyRainbowViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  reducedMotion: boolean,
  scratch: SkyRainbowPackScratch,
  override: SkyRainbowDebugOverride | null,
  resultOut: {
    skip: boolean;
    reason: SkyRainbowSkipReason;
    strength: number;
    sunElevRad: number;
    dotAntiSun: number;
  },
  cylinderSources: boolean,
): SkyRainbowPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.strength = 0;
  resultOut.sunElevRad = 0;
  resultOut.dotAntiSun = 0;

  if (!out || out.length < SKY_RAINBOW_UNIFORM_FLOATS || !ring || !view) {
    return resultOut;
  }
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) {
    resultOut.reason = 'zero-viewport';
    return resultOut;
  }
  if (isWreckedRing(ring)) {
    resultOut.reason = 'wrecked';
    return resultOut;
  }

  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 0;
  if (airDensity <= SKY_RAINBOW_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  let sx: number;
  let syDir: number;
  let sz: number;
  let sunVis: number;

  if (override?.sunDir) {
    const ox = override.sunDir[0];
    const oy = override.sunDir[1];
    const oz = override.sunDir[2];
    const len = Math.hypot(ox, oy, oz);
    if (Number.isFinite(len) && len > 1e-6) {
      sx = ox / len;
      syDir = oy / len;
      sz = oz / len;
    } else {
      sx = 0;
      syDir = 0;
      sz = 1;
    }
    sunVis = clamp(override.sunVisible ?? 1, 0, 1);
  } else {
    const camAbsS = wrapSkyRainbowAbsS(view.ts0, view.s, ring.circumferenceM);
    const camU = Number.isFinite(view.u) ? view.u : 0;
    frameLightAtInto(ring, camAbsS, camU, safeTime, scratch.light, cylinderSources);
    sx = scratch.light.sunDirLocal[0];
    syDir = scratch.light.sunDirLocal[1];
    sz = scratch.light.sunDirLocal[2];
    const len = Math.hypot(sx, syDir, sz);
    if (Number.isFinite(len) && len > 1e-6) {
      sx /= len;
      syDir /= len;
      sz /= len;
    } else {
      sx = 0;
      syDir = 0;
      sz = 1;
    }
    sunVis = clamp(override?.sunVisible ?? scratch.light.sunVisible, 0, 1);
  }

  const sunElevRad = Math.asin(clamp(sz, -1, 1));
  resultOut.sunElevRad = sunElevRad;

  if (sunVis <= SKY_RAINBOW_MIN_SUN_VIS || sunElevRad <= SKY_RAINBOW_MIN_SUN_ELEV_RAD) {
    resultOut.reason = 'night';
    return resultOut;
  }

  if (sunElevRad > SKY_RAINBOW_MAX_SUN_ELEV_RAD) {
    resultOut.reason = 'high-sun';
    return resultOut;
  }

  // Left-handed Arcward camera basis (`packages/render/src/frame/camera.ts`):
  // forward = (cp*cy, cp*sy, sp), right = (-sy, cy, 0) so +u is screen-right at yaw = 0.
  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const pitch = Number.isFinite(view.pitch) ? view.pitch : 0;
  const fovRad = clamp(Number.isFinite(view.fovRad) ? view.fovRad : 1.0472, 0.25, 2.4);

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = -sy;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  // Anti-solar unit vector points opposite the sun; primary 42-deg & secondary 51-deg rings
  // sit centered around this axis.
  const asX = -sx;
  const asY = -syDir;
  const asZ = -sz;

  const tanHalfFovY = Math.tan(fovRad * 0.5);
  const aspect = width / height;
  const dotAntiSun = fx * asX + fy * asY + fz * asZ;
  resultOut.dotAntiSun = dotAntiSun;

  // Exact analytical frustum cone cull: a ray inside the viewport can only reach the outer
  // 55-deg secondary bow if angle(forward, antiSun) <= 55 deg + halfDiagonalFov.
  const halfDiagFov = Math.atan(tanHalfFovY * Math.hypot(aspect, 1));
  const maxVisibleAngle = Math.min(Math.PI, SKY_RAINBOW_OUTER_ANGLE_RAD + halfDiagFov);
  if (dotAntiSun < Math.cos(maxVisibleAngle)) {
    resultOut.reason = 'away-from-antisolar';
    return resultOut;
  }

  const strength =
    override?.strength !== undefined
      ? clamp(override.strength, 0, 1)
      : computeSkyRainbowStrength(ring, sunVis, sunElevRad);
  if (strength <= 0.004) {
    resultOut.reason = sunElevRad > 0.6 ? 'high-sun' : 'night';
    return resultOut;
  }

  // Slight golden-hour spectral warming when the sun sits near the horizon.
  const warmMix = 1 - smoothstep(0.03, 0.24, sunElevRad);
  const rawR = clamp(override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0, 0.2, 1.5);
  const rawG = clamp(override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.97, 0.2, 1.5);
  const rawB = clamp(override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.94, 0.2, 1.5);
  const baseR = rawR * (1 + 0.14 * warmMix);
  const baseG = rawG * (1 - 0.06 * warmMix);
  const baseB = rawB * (1 - 0.18 * warmMix);

  // vec4[0]: camForward + tanHalfFovY
  out[0] = fx;
  out[1] = fy;
  out[2] = fz;
  out[3] = tanHalfFovY;

  // vec4[1]: camRight + aspect
  out[4] = rx;
  out[5] = ry;
  out[6] = rz;
  out[7] = aspect;

  // vec4[2]: camUp + animTimeS (strictly 0 under reducedMotion for exact 0-byte freeze)
  out[8] = ux;
  out[9] = uy;
  out[10] = uz;
  out[11] = reducedMotion ? 0 : floorMod(safeTime, 3600);

  // vec4[3]: antiSunDir + strength
  out[12] = asX;
  out[13] = asY;
  out[14] = asZ;
  out[15] = strength;

  // vec4[4]: sunTintRGB + WCAG-calm max HDR cap (<= 0.28)
  out[16] = baseR;
  out[17] = baseG;
  out[18] = baseB;
  out[19] = SKY_RAINBOW_MAX_HDR_CAP;

  // vec4[5]: nearM, minForegroundDistM (120 m), sunElevRad, motionScale
  out[20] = NEAR_M;
  out[21] = SKY_RAINBOW_MIN_FOREGROUND_DIST_M;
  out[22] = sunElevRad;
  out[23] = reducedMotion ? 0 : 1;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.strength = strength;
  return resultOut;
}
