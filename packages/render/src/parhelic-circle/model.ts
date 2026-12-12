// 360-degree Horizontal Ice-Crystal Parhelic Circle, ±120-degree Parhelia & 180-degree Anthelion
// Glow model (`?flags=parhelic-circle`, order 380 = PASS_ORDER.clouds + 70).
//
// Features:
// - Projects a crisp, luminous 360° horizontal pearly-white parhelic ring circling the entire sky
//   vault at exact constant solar elevation (`dir.z ≈ sin(sunElevRad)`), with luminous nodes at
//   the ±120° parhelia (`cosRelAz = -0.5`) and 180° Anthelion (`cosRelAz = -1.0`).
// - Active during sunlit atmospheric ice-optics window (`sunElevRad in [0.06, 0.72]`,
//   `sunVisible > 0.08`, `density > 0.02`) on open rings.
// - Strict `0`-draw / `0`-writeBuffer fast-skips: `disabled`, `zero-viewport`, `cylinder`
//   (`ends === 'caps'`), `wrecked`, `vacuum` (`<= 0.02`), `low-sun` (`< 0.06` or `sunVisible <= 0.08`),
//   `high-sun` (`> 0.72`), and `away-from-parhelic-band` (exact analytical frustum elevation cull).
// - Exact left-handed Arcward camera basis matching `frame/camera.ts`, tight vertical NDC band
//   bounds (`draw(6)`), WCAG-calm HDR cap (`<= 0.24`), exact `0`-byte `reducedMotion` freeze,
//   and zero per-frame allocations.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';

/** Feature flag gating the 360-degree parhelic circle & anthelion pass (`?flags=parhelic-circle`). */
export const PARHELIC_CIRCLE_FLAG = 'parhelic-circle';

/**
 * Unused pass order: `PASS_ORDER.clouds + 70` (`380`), strictly after `green-flash` (`379`)
 * and well before `PASS_ORDER.resolve` (`800`).
 */
export const PARHELIC_CIRCLE_PASS_ORDER = PASS_ORDER.clouds + 70; // 380

/** Minimum sun elevation (rad) above horizon before `low-sun` skip. */
export const PARHELIC_CIRCLE_MIN_SUN_ELEV_RAD = 0.06;
/** Maximum sun elevation (rad) above horizon before `high-sun` skip. */
export const PARHELIC_CIRCLE_MAX_SUN_ELEV_RAD = 0.72;
/** Minimum direct sun visibility fraction before `low-sun` skip. */
export const PARHELIC_CIRCLE_MIN_SUN_VISIBLE = 0.08;
/** Minimum atmospheric density below which no ice crystals form (`vacuum` skip). */
export const PARHELIC_CIRCLE_MIN_AIR_DENSITY = 0.02;
/** Fast fragment elevation-band half-width `|dir.z - sinSunElev| <= 0.085` BEFORE `depthTex`. */
export const PARHELIC_CIRCLE_BAND_HALF_DZ = 0.085;
/** WCAG-calm additive HDR luminance ceiling per channel. */
export const PARHELIC_CIRCLE_HDR_CAP = 0.24;

/** Uniform block: 7 x vec4<f32> = 112 bytes. */
export const PARHELIC_CIRCLE_UNIFORM_FLOATS = 28;
export const PARHELIC_CIRCLE_UNIFORM_BYTES = PARHELIC_CIRCLE_UNIFORM_FLOATS * 4;

export type ParhelicCircleSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'zero-viewport'
  | 'cylinder'
  | 'wrecked'
  | 'vacuum'
  | 'low-sun'
  | 'high-sun'
  | 'away-from-parhelic-band';

export interface ParhelicCircleViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface ParhelicCircleDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly starColor?: readonly [number, number, number] | null;
  readonly strengthBoost?: number | null;
}

export interface ParhelicCirclePackScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export interface ParhelicCirclePackResult {
  skip: boolean;
  reason: ParhelicCircleSkipReason;
  strength: number;
  sunElevRad: number;
  sinSunElev: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : Math.min(v, hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (!Number.isFinite(e0) || !Number.isFinite(e1) || !Number.isFinite(x)) return 0;
  const span = e1 - e0;
  if (!(span > 0)) return x >= e1 ? 1 : 0;
  const t = clamp01((x - e0) / span);
  return t * t * (3 - 2 * t);
}

/** Allocates reusable zero-allocation scratch state for `ParhelicCirclePass`. */
export function createParhelicCirclePackScratch(): ParhelicCirclePackScratch {
  return {
    light: createLightSample(),
  };
}

/**
 * Overflow-safe circumferential `s` wrap (stays finite even when `ts0 = 1e305` would overflow
 * `ts0 * TILE_BASE_M`).
 */
export function wrapParhelicCircleAbsS(
  pos: Readonly<{ ts0?: number; s?: number }>,
  circM: number,
): number {
  if (!Number.isFinite(circM) || !(circM > 0)) return 0;
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const direct = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(direct)) {
    const w = floorMod(direct, circM);
    return Number.isFinite(w) ? w || 0 : 0;
  }
  const tileStep = floorMod(TILE_BASE_M, circM);
  const tsMod = floorMod(ts0, circM);
  const sMod = floorMod(s, circM);
  const w = floorMod(tsMod * tileStep + sMod, circM);
  return Number.isFinite(w) ? w || 0 : 0;
}

/**
 * Evaluates parhelic circle strength `[0, 1]` from sun elevation (`[0.06, 0.72]`), sun visibility
 * (`> 0.08`), and atmospheric density (`> 0.02`).
 */
export function computeParhelicCircleStrength(
  sunElevRad: number,
  sunVisible: number,
  airDensity: number,
): number {
  if (
    !Number.isFinite(sunElevRad) ||
    sunElevRad < PARHELIC_CIRCLE_MIN_SUN_ELEV_RAD ||
    sunElevRad > PARHELIC_CIRCLE_MAX_SUN_ELEV_RAD ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= PARHELIC_CIRCLE_MIN_SUN_VISIBLE ||
    !Number.isFinite(airDensity) ||
    airDensity <= PARHELIC_CIRCLE_MIN_AIR_DENSITY
  ) {
    return 0;
  }

  const elevRise = smoothstep(PARHELIC_CIRCLE_MIN_SUN_ELEV_RAD, 0.16, sunElevRad);
  const elevFall = 1.0 - smoothstep(0.54, PARHELIC_CIRCLE_MAX_SUN_ELEV_RAD, sunElevRad);
  const airGain = smoothstep(PARHELIC_CIRCLE_MIN_AIR_DENSITY, 0.3, airDensity);
  const visGain = smoothstep(PARHELIC_CIRCLE_MIN_SUN_VISIBLE, 0.35, sunVisible);
  return clamp01(elevRise * elevFall * airGain * visGain);
}

/**
 * Evaluates exact `[minRayZ, maxRayZ]` across the camera frustum (with `camRight.z === 0`)
 * to cull the entire pass when the parhelic elevation band lies outside the viewport.
 */
function frustumRayZRange(
  fz: number,
  uz: number,
  tanHalfX: number,
  tanHalfY: number,
): [number, number] {
  let minZ = 1;
  let maxZ = -1;
  // Check top/bottom center and all 4 corners (exact extrema of rawZ / len for roll-free camera).
  const xs = [0, -1, 1];
  const ys = [-1, 1];
  for (let iy = 0; iy < 2; iy++) {
    const ny = ys[iy] ?? 0;
    const rawZ = fz + ny * tanHalfY * uz;
    for (let ix = 0; ix < 3; ix++) {
      const nx = xs[ix] ?? 0;
      const len = Math.hypot(1, nx * tanHalfX, ny * tanHalfY);
      const rz = rawZ / len;
      if (rz < minZ) minZ = rz;
      if (rz > maxZ) maxZ = rz;
    }
  }
  return [minZ, maxZ];
}

/**
 * Evaluates fast-skips and packs the 112-byte `ParhelicCircleUniforms` buffer with zero allocations.
 */
export function packParhelicCircleUniformsInto(
  outUniforms: Float32Array,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<ParhelicCircleViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  active: boolean,
  reducedMotion: boolean,
  scratch: ParhelicCirclePackScratch,
  override: ParhelicCircleDebugOverride | null,
  resultOut: ParhelicCirclePackResult,
  cylinderSources: boolean,
): ParhelicCirclePackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.strength = 0;
  resultOut.sunElevRad = 0;
  resultOut.sinSunElev = 0;

  if (!ring || !view) return resultOut;
  if (!active) {
    resultOut.reason = 'disabled';
    return resultOut;
  }
  if (!(width > 0 && height > 0)) {
    resultOut.reason = 'zero-viewport';
    return resultOut;
  }
  if (isCappedCylinder(ring)) {
    resultOut.reason = 'cylinder';
    return resultOut;
  }
  if (ring.condition === 'wrecked') {
    resultOut.reason = 'wrecked';
    return resultOut;
  }
  const density = ring.atmosphere?.density;
  if (!Number.isFinite(density) || density <= PARHELIC_CIRCLE_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  let sx: number;
  let sy: number;
  let sz: number;
  let sunVis: number;

  if (override?.sunDir) {
    const ox = override.sunDir[0];
    const oy = override.sunDir[1];
    const oz = override.sunDir[2];
    const len = Math.hypot(ox, oy, oz) || 1;
    sx = ox / len;
    sy = oy / len;
    sz = oz / len;
    sunVis =
      override.sunVisible !== undefined && override.sunVisible !== null
        ? clamp01(override.sunVisible)
        : 1.0;
  } else {
    const camS = wrapParhelicCircleAbsS(view, ring.circumferenceM);
    const camU = Number.isFinite(view.u) ? view.u : 0;
    const lightTime = reducedMotion ? 0 : safeTime;
    frameLightAtInto(ring, camS, camU, lightTime, scratch.light, cylinderSources);
    const lx = scratch.light.sunDirLocal[0];
    const ly = scratch.light.sunDirLocal[1];
    const lz = scratch.light.sunDirLocal[2];
    const len = Math.hypot(lx, ly, lz) || 1;
    sx = lx / len;
    sy = ly / len;
    sz = lz / len;
    sunVis =
      override?.sunVisible !== undefined && override.sunVisible !== null
        ? clamp01(override.sunVisible)
        : clamp01(scratch.light.sunVisible);
  }

  const sinSunElev = clamp(sz, -1, 1);
  const sunElevRad = Math.asin(sinSunElev);
  resultOut.sunElevRad = sunElevRad;
  resultOut.sinSunElev = sinSunElev;

  if (sunElevRad < PARHELIC_CIRCLE_MIN_SUN_ELEV_RAD || sunVis <= PARHELIC_CIRCLE_MIN_SUN_VISIBLE) {
    resultOut.reason = 'low-sun';
    return resultOut;
  }
  if (sunElevRad > PARHELIC_CIRCLE_MAX_SUN_ELEV_RAD) {
    resultOut.reason = 'high-sun';
    return resultOut;
  }

  // Exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts`.
  const yaw = Number.isFinite(view.yaw) ? view.yaw : 0;
  const pitch = clamp(
    Number.isFinite(view.pitch) ? view.pitch : 0,
    -Math.PI * 0.495,
    Math.PI * 0.495,
  );
  const fovRad = clamp(
    Number.isFinite(view.fovRad) ? view.fovRad : Math.PI / 3,
    0.15,
    Math.PI * 0.85,
  );
  const aspect = width / height;
  const tanHalfY = Math.tan(fovRad * 0.5);
  const tanHalfX = tanHalfY * aspect;

  const cy = Math.cos(yaw);
  const syYaw = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  const fx = cp * cy;
  const fy = cp * syYaw;
  const fz = sp;
  const rx = -syYaw;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * syYaw;
  const uz = cp;

  // Analytical frustum elevation band check: skip with 0 GPU work if band is completely off-screen.
  const [minRayZ, maxRayZ] = frustumRayZRange(fz, uz, tanHalfX, tanHalfY);
  if (
    sinSunElev + PARHELIC_CIRCLE_BAND_HALF_DZ < minRayZ ||
    sinSunElev - PARHELIC_CIRCLE_BAND_HALF_DZ > maxRayZ
  ) {
    resultOut.reason = 'away-from-parhelic-band';
    return resultOut;
  }

  const baseStrength = computeParhelicCircleStrength(sunElevRad, sunVis, density);
  const boost =
    override?.strengthBoost !== undefined &&
    override.strengthBoost !== null &&
    Number.isFinite(override.strengthBoost)
      ? clamp(override.strengthBoost, 0, 1.5)
      : 1.0;
  const strength = clamp(baseStrength * boost, 0, 1.35);
  if (strength <= 0.002) {
    resultOut.reason = 'low-sun';
    return resultOut;
  }

  // Unit horizontal solar azimuth vector (sunAzX, sunAzY).
  const horizLen = Math.hypot(sx, sy);
  const sunAzX = horizLen > 1e-6 ? sx / horizLen : 1;
  const sunAzY = horizLen > 1e-6 ? sy / horizLen : 0;

  // Conservative vertical NDC ribbon bounds spanning `sinSunElev ± (0.085 + 0.015)` across full X width.
  const maxCornerLen = Math.hypot(1, tanHalfX, tanHalfY);
  const targetLo = sinSunElev - (PARHELIC_CIRCLE_BAND_HALF_DZ + 0.015);
  const targetHi = sinSunElev + (PARHELIC_CIRCLE_BAND_HALF_DZ + 0.015);
  const denom = Math.max(uz * tanHalfY, 0.05);
  // Solve `(fz + ndcY * denom) / len in [targetLo, targetHi]` conservatively over `len in [1, maxCornerLen]`.
  const zMinA = (targetLo * 1.0 - fz) / denom;
  const zMinB = (targetLo * maxCornerLen - fz) / denom;
  const zMaxA = (targetHi * 1.0 - fz) / denom;
  const zMaxB = (targetHi * maxCornerLen - fz) / denom;
  const minNdcY = clamp(Math.min(zMinA, zMinB) - 0.04, -1, 1);
  const maxNdcY = clamp(Math.max(zMaxA, zMaxB) + 0.04, -1, 1);
  if (maxNdcY <= minNdcY + 1e-4) {
    resultOut.reason = 'away-from-parhelic-band';
    return resultOut;
  }

  const starR = override?.starColor?.[0] ?? ring.star.colorRGB[0];
  const starG = override?.starColor?.[1] ?? ring.star.colorRGB[1];
  const starB = override?.starColor?.[2] ?? ring.star.colorRGB[2];

  // Exact 0-byte reducedMotion freeze: animTimeS locked to 0.0 when reducedMotion is enabled.
  const animTimeS = reducedMotion ? 0.0 : floorMod(safeTime, 3_600);

  // Pack 7 x vec4<f32> = 112 bytes.
  // 0: camForward (fx, fy, fz, tanHalfY)
  outUniforms[0] = fx;
  outUniforms[1] = fy;
  outUniforms[2] = fz;
  outUniforms[3] = tanHalfY;
  // 1: camRight (rx, ry, rz, aspect)
  outUniforms[4] = rx;
  outUniforms[5] = ry;
  outUniforms[6] = rz;
  outUniforms[7] = aspect;
  // 2: camUp (ux, uy, uz, animTimeS)
  outUniforms[8] = ux;
  outUniforms[9] = uy;
  outUniforms[10] = uz;
  outUniforms[11] = animTimeS;
  // 3: sunParams (sunAzX, sunAzY, sinSunElev, strength)
  outUniforms[12] = sunAzX;
  outUniforms[13] = sunAzY;
  outUniforms[14] = sinSunElev;
  outUniforms[15] = strength;
  // 4: starTintAndCap (starR, starG, starB, hdrCap = 0.24)
  outUniforms[16] = clamp(starR, 0.25, 1.2);
  outUniforms[17] = clamp(starG, 0.25, 1.2);
  outUniforms[18] = clamp(starB, 0.25, 1.2);
  outUniforms[19] = PARHELIC_CIRCLE_HDR_CAP;
  // 5: bandBounds (minNdcX = -1, minNdcY, maxNdcX = 1, maxNdcY)
  outUniforms[20] = -1;
  outUniforms[21] = minNdcY;
  outUniforms[22] = 1;
  outUniforms[23] = maxNdcY;
  // 6: opticsMeta (bandHalfDz = 0.085, sunElevRad, reserved, reserved)
  outUniforms[24] = PARHELIC_CIRCLE_BAND_HALF_DZ;
  outUniforms[25] = sunElevRad;
  outUniforms[26] = 0;
  outUniforms[27] = 0;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.strength = strength;
  return resultOut;
}
