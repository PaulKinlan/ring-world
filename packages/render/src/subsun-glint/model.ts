// High-Altitude Aviator's Subsun Specular Ice-Plate Mirror Reflection model
// (`?flags=subsun-glint`, order 377 = PASS_ORDER.clouds + 67).
//
// Features:
// - Activates aloft (`camH >= 350 m`) during sunlit daylight (`sunElevRad in [0.05, 1.15]`,
//   `sunVisible > 0.05`) on atmospheric open rings (`density > 0.02`), casting an elongated
//   pearly-gold mirrored subsun column at `-sunElevRad` along the solar azimuth with subtle
//   horizontal subparhelic side-glint wings.
// - Strict `0`-draw / `0`-writeBuffer fast-skips: `disabled`, `zero-viewport`, `cylinder`
//   (`ends === 'caps'`), `wrecked`, `vacuum` (`<= 0.02`), `low-altitude` (`< 350 m`),
//   `night` (`sunElevRad <= 0.05` or `sunVisible <= 0.05`), `high-sun` (`> 1.15 rad`),
//   and `away-from-subsun` (conservative camera frustum cull).
// - Tight projected NDC bounding quad (`draw(6)`) around `(sunDir.x, sunDir.y, -sunDir.z)`
//   plus exact left-handed Arcward camera basis matching `frame/camera.ts`.
// - WCAG-calm HDR cap (`<= 0.36`), exact `0`-byte `reducedMotion` freeze, zero per-frame allocs.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';

/** Feature flag gating high-altitude aviator's subsun ice-plate reflection (`?flags=subsun-glint`). */
export const SUBSUN_GLINT_FLAG = 'subsun-glint';

/**
 * Unused pass order: `PASS_ORDER.clouds + 67` (`377`), strictly after `canyon-swifts` (`376`)
 * and well before `PASS_ORDER.resolve` (`800`).
 */
export const SUBSUN_GLINT_PASS_ORDER = PASS_ORDER.clouds + 67; // 377

/** Minimum flight altitude (metres) required for the subsun crystal column below the aviator. */
export const SUBSUN_GLINT_MIN_ALT_M = 350;
/** Minimum sun elevation (rad) above horizon before `night` skip. */
export const SUBSUN_GLINT_MIN_SUN_ELEV_RAD = 0.05;
/** Maximum sun elevation (rad) above horizon before `high-sun` skip. */
export const SUBSUN_GLINT_MAX_SUN_ELEV_RAD = 1.15;
/** Minimum atmospheric density below which no ice plates exist (`vacuum` skip). */
export const SUBSUN_GLINT_MIN_AIR_DENSITY = 0.02;
/** Outer angular radius (rad, ~16 deg) enclosing vertical subsun column + subparhelic wings. */
export const SUBSUN_GLINT_OUTER_RADIUS_RAD = 0.28;
/** WCAG-calm additive HDR luminance ceiling per channel. */
export const SUBSUN_GLINT_HDR_CAP = 0.36;
/** Reversed-Z camera near plane (metres) matching `frame/camera.ts`. */
export const SUBSUN_GLINT_NEAR_M = 0.05;
/** Close foreground distance (metres) below which terrain/craft occludes the subsun completely. */
export const SUBSUN_GLINT_MIN_DIST_M = 180;

/** Uniform block: 8 x vec4<f32> = 128 bytes. */
export const SUBSUN_GLINT_UNIFORM_FLOATS = 32;
export const SUBSUN_GLINT_UNIFORM_BYTES = SUBSUN_GLINT_UNIFORM_FLOATS * 4;

export type SubsunGlintSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'zero-viewport'
  | 'cylinder'
  | 'wrecked'
  | 'vacuum'
  | 'low-altitude'
  | 'night'
  | 'high-sun'
  | 'away-from-subsun';

export interface SubsunGlintViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface SubsunGlintDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly starColor?: readonly [number, number, number] | null;
  readonly strengthBoost?: number | null;
}

export interface SubsunGlintPackScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export interface SubsunGlintPackResult {
  skip: boolean;
  reason: SubsunGlintSkipReason;
  strength: number;
  sunElevRad: number;
  dotSubSun: number;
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

/**
 * Overflow-safe wrapped circumferential position `floorMod(ts0 * TILE_BASE_M + s, circM)`.
 * Keeps extreme tile indices (e.g. `ts0 = 1e305`) finite and wrapped in `[0, circM)` with `-0 -> 0`.
 */
export function wrapSubsunGlintAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (!Number.isFinite(circM) || !(circM > 0)) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tileRem = floorMod(TILE_BASE_M, circM);
  const ts0Rem = floorMod(ts0, circM);
  const sRem = floorMod(s, circM);
  const wrapped = floorMod(ts0Rem * tileRem + sRem, circM);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
}

function isWreckedRing(ring: Readonly<RingSpec>): boolean {
  const rec = ring as Readonly<RingSpec> & {
    readonly condition?: unknown;
    readonly wrecked?: unknown;
  };
  return (
    (typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked') ||
    rec.wrecked === true
  );
}

/** Allocates reusable zero-allocation scratch state for `SubsunGlintPass`. */
export function createSubsunGlintPackScratch(): SubsunGlintPackScratch {
  return {
    light: createLightSample(),
  };
}

/**
 * Evaluates subsun optical strength `[0, 1]` from flight altitude, sun elevation, sun visibility,
 * and atmospheric density.
 */
export function computeSubsunGlintStrength(
  camH: number,
  sunElevRad: number,
  sunVisible: number,
  airDensity: number,
): number {
  if (
    !Number.isFinite(camH) ||
    camH < SUBSUN_GLINT_MIN_ALT_M ||
    !Number.isFinite(sunElevRad) ||
    sunElevRad <= SUBSUN_GLINT_MIN_SUN_ELEV_RAD ||
    sunElevRad > SUBSUN_GLINT_MAX_SUN_ELEV_RAD ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= 0.05 ||
    !Number.isFinite(airDensity) ||
    airDensity <= SUBSUN_GLINT_MIN_AIR_DENSITY
  ) {
    return 0;
  }

  const altGain = 0.25 + 0.75 * smoothstep(SUBSUN_GLINT_MIN_ALT_M, 1200, camH);
  const elevRise = smoothstep(SUBSUN_GLINT_MIN_SUN_ELEV_RAD, 0.22, sunElevRad);
  const elevFall = 1.0 - smoothstep(0.86, SUBSUN_GLINT_MAX_SUN_ELEV_RAD, sunElevRad);
  const airGain = smoothstep(SUBSUN_GLINT_MIN_AIR_DENSITY, 0.35, airDensity);
  return clamp01(altGain * elevRise * elevFall * airGain * clamp01(sunVisible));
}

/**
 * Evaluates fast-skips and packs the 128-byte `SubsunGlintUniforms` buffer with zero allocations.
 */
export function packSubsunGlintUniformsInto(
  outUniforms: Float32Array,
  ring: Readonly<RingSpec> | null | undefined,
  view: Readonly<SubsunGlintViewInput> | null | undefined,
  width: number,
  height: number,
  timeS: number,
  active: boolean,
  reducedMotion: boolean,
  scratch: SubsunGlintPackScratch,
  override: SubsunGlintDebugOverride | null,
  resultOut: SubsunGlintPackResult,
  cylinderSources: boolean,
): SubsunGlintPackResult {
  resultOut.skip = true;
  resultOut.reason = 'uninitialized';
  resultOut.strength = 0;
  resultOut.sunElevRad = 0;
  resultOut.dotSubSun = -1;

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
  if (isWreckedRing(ring)) {
    resultOut.reason = 'wrecked';
    return resultOut;
  }
  const density = ring.atmosphere?.density;
  if (!Number.isFinite(density) || density <= SUBSUN_GLINT_MIN_AIR_DENSITY) {
    resultOut.reason = 'vacuum';
    return resultOut;
  }
  const camH = Number.isFinite(view.h) ? view.h : 0;
  if (camH < SUBSUN_GLINT_MIN_ALT_M) {
    resultOut.reason = 'low-altitude';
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
    const camS = wrapSubsunGlintAbsS(view, ring.circumferenceM);
    const camU = Number.isFinite(view.u) ? view.u : 0;
    frameLightAtInto(ring, camS, camU, safeTime, scratch.light, cylinderSources);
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

  const sunElevRad = Math.asin(clamp(sz, -1, 1));
  resultOut.sunElevRad = sunElevRad;

  if (sunElevRad <= SUBSUN_GLINT_MIN_SUN_ELEV_RAD || sunVis <= 0.05) {
    resultOut.reason = 'night';
    return resultOut;
  }
  if (sunElevRad > SUBSUN_GLINT_MAX_SUN_ELEV_RAD) {
    resultOut.reason = 'high-sun';
    return resultOut;
  }

  // Exact mirrored subsun unit vector at `-sunElevRad` along the solar azimuth.
  const subX = sx;
  const subY = sy;
  const subZ = -sz;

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

  // Conservative camera frustum cull against outer subsun column + wings (~16 deg).
  const halfDiagRad = Math.atan(Math.hypot(tanHalfX, tanHalfY));
  const dotSubSun = fx * subX + fy * subY + fz * subZ;
  resultOut.dotSubSun = dotSubSun;
  const minCos = Math.cos(Math.min(Math.PI, halfDiagRad + SUBSUN_GLINT_OUTER_RADIUS_RAD));
  if (dotSubSun < minCos) {
    resultOut.reason = 'away-from-subsun';
    return resultOut;
  }

  const baseStrength = computeSubsunGlintStrength(camH, sunElevRad, sunVis, density);
  const boost =
    override?.strengthBoost !== undefined &&
    override.strengthBoost !== null &&
    Number.isFinite(override.strengthBoost)
      ? clamp(override.strengthBoost, 0, 1.5)
      : 1.0;
  const strength = clamp(baseStrength * boost, 0, 1.4);
  if (strength <= 0.002) {
    resultOut.reason = 'night';
    return resultOut;
  }

  // Orthonormal subsun optical frame:
  // azRight = horizontal tangent perpendicular to solar azimuth (subparhelic side-glint wings)
  const horizLen = Math.hypot(subX, subY);
  const ax = horizLen > 1e-6 ? -subY / horizLen : 0;
  const ay = horizLen > 1e-6 ? subX / horizLen : 1;
  const az = 0;

  // colUp = cross(azRight, subSunDir) (vertical column elongation along mirror tilt plane)
  let cx = ay * subZ - az * subY;
  let cyCol = az * subX - ax * subZ;
  let cz = ax * subY - ay * subX;
  const cLen = Math.hypot(cx, cyCol, cz) || 1;
  cx /= cLen;
  cyCol /= cLen;
  cz /= cLen;

  // Tight projected NDC bounding quad around the mirrored subsun direction.
  const camX = subX * rx + subY * ry + subZ * rz;
  const camY = subX * ux + subY * uy + subZ * uz;
  const camZ = dotSubSun;
  let minNdcX = -1;
  let minNdcY = -1;
  let maxNdcX = 1;
  let maxNdcY = 1;
  if (camZ > 0.3) {
    const centerNdcX = camX / (camZ * tanHalfX);
    const centerNdcY = camY / (camZ * tanHalfY);
    const padTan = Math.tan(SUBSUN_GLINT_OUTER_RADIUS_RAD + 0.03);
    const invZ = 1.0 / Math.max(camZ - padTan, 0.14);
    const radX = (padTan * invZ * (1.0 + Math.abs(camX))) / tanHalfX;
    const radY = (padTan * invZ * (1.0 + Math.abs(camY))) / tanHalfY;
    minNdcX = clamp(centerNdcX - radX, -1, 1);
    maxNdcX = clamp(centerNdcX + radX, -1, 1);
    minNdcY = clamp(centerNdcY - radY, -1, 1);
    maxNdcY = clamp(centerNdcY + radY, -1, 1);
    if (maxNdcX <= minNdcX + 1e-4 || maxNdcY <= minNdcY + 1e-4) {
      resultOut.reason = 'away-from-subsun';
      return resultOut;
    }
  }

  const starR = override?.starColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0;
  const starG = override?.starColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.96;
  const starB = override?.starColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.9;

  // Exact 0-byte reducedMotion freeze: animTimeS locked to 0.0 when reducedMotion is enabled,
  // and bounded to [0, 3600) via floorMod so float32 phase precision never degrades over long sessions.
  const wrappedTime = floorMod(safeTime, 3600);
  const animTimeS = reducedMotion ? 0.0 : wrappedTime === 0 ? 0 : wrappedTime;

  // Pack 8 x vec4<f32> = 128 bytes.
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
  // 3: subSunDirAndStrength (subX, subY, subZ, strength)
  outUniforms[12] = subX;
  outUniforms[13] = subY;
  outUniforms[14] = subZ;
  outUniforms[15] = strength;
  // 4: azRightAndNear (ax, ay, az, nearM)
  outUniforms[16] = ax;
  outUniforms[17] = ay;
  outUniforms[18] = az;
  outUniforms[19] = SUBSUN_GLINT_NEAR_M;
  // 5: colUpAndMinDist (cx, cyCol, cz, minDistM)
  outUniforms[20] = cx;
  outUniforms[21] = cyCol;
  outUniforms[22] = cz;
  outUniforms[23] = SUBSUN_GLINT_MIN_DIST_M;
  // 6: starTintAndCap (starR, starG, starB, hdrCap = 0.36)
  outUniforms[24] = clamp(starR, 0.25, 1.2);
  outUniforms[25] = clamp(starG, 0.25, 1.2);
  outUniforms[26] = clamp(starB, 0.25, 1.2);
  outUniforms[27] = SUBSUN_GLINT_HDR_CAP;
  // 7: quadBounds (minNdcX, minNdcY, maxNdcX, maxNdcY)
  outUniforms[28] = minNdcX;
  outUniforms[29] = minNdcY;
  outUniforms[30] = maxNdcX;
  outUniforms[31] = maxNdcY;

  resultOut.skip = false;
  resultOut.reason = 'ok';
  resultOut.strength = strength;
  return resultOut;
}
