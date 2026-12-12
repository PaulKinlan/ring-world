// Pure CPU fast-skip gates, left-handed Arcward camera basis, anti-solar fan basis, and uniform packing.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  ANTICREPUSCULAR_RAYS_MAX_HDR,
  ANTICREPUSCULAR_RAYS_MAX_SUN_ELEV_RAD,
  ANTICREPUSCULAR_RAYS_MIN_SUN_ELEV_RAD,
  ANTICREPUSCULAR_RAYS_UNIFORM_FLOATS,
  ANTICREPUSCULAR_RAYS_VACUUM_DENSITY,
  type AnticrepuscularRaysDebugOverride,
  type AnticrepuscularRaysSkipReason,
} from './types.ts';

export interface AnticrepuscularRaysScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: AnticrepuscularRaysPackResult;
}

export interface AnticrepuscularRaysPackResult {
  active: boolean;
  reason: AnticrepuscularRaysSkipReason;
  sunElevRad: number;
  sunAzRad: number;
  strength: number;
}

export function createAnticrepuscularRaysScratch(): AnticrepuscularRaysScratch {
  return {
    light: createLightSample(),
    result: { active: false, reason: 'uninitialized', sunElevRad: 0, sunAzRad: 0, strength: 0 },
  };
}

function writeAnticrepuscularResult(
  dst: AnticrepuscularRaysPackResult,
  active: boolean,
  reason: AnticrepuscularRaysSkipReason,
  sunElevRad: number,
  sunAzRad: number,
  strength: number,
): AnticrepuscularRaysPackResult {
  dst.active = active;
  dst.reason = reason;
  dst.sunElevRad = sunElevRad;
  dst.sunAzRad = sunAzRad;
  dst.strength = strength;
  return dst;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepAR(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return typeof cond === 'string' && cond.trim().toLowerCase() === 'wrecked';
}

/**
 * Overflow-safe wrapped circumferential camera coordinate `s` on `[0, circumferenceM)`.
 * Avoids `ts0 * TILE_BASE_M` float overflow even at extreme `ts0 = 1e305`.
 */
export function wrapAnticrepuscularRaysAbsS(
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

function mixSeedPhase(seed: bigint): number {
  const mixed = BigInt.asUintN(64, (seed ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n);
  return (Number(mixed & 0xffffffn) / 0x1000000) * Math.PI * 2;
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & anti-solar tangent basis packer (`out.length >= 28`).
 * - Closed O'Neill cylinders (`ends === 'caps'`), airless (`density <= 0.02`), `wrecked`,
 *   deep night (`sunElev < -0.06 rad`), high sun (`sunElev > 0.20 rad`), conservative frustum
 *   `away-from-antisolar`, and disabled overrides return `active: false` (`0` GPU draws).
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packAnticrepuscularRaysInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: AnticrepuscularRaysDebugOverride | null,
  scratch: AnticrepuscularRaysScratch,
  out: Float32Array,
  cylinderSources: boolean,
): AnticrepuscularRaysPackResult {
  if (!ring || typeof ring !== 'object') {
    return writeAnticrepuscularResult(scratch.result, false, 'uninitialized', 0, 0, 0);
  }
  if (isCappedCylinder(ring)) {
    return writeAnticrepuscularResult(scratch.result, false, 'cylinder', 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeAnticrepuscularResult(scratch.result, false, 'wrecked', 0, 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= ANTICREPUSCULAR_RAYS_VACUUM_DENSITY) {
    return writeAnticrepuscularResult(scratch.result, false, 'vacuum', 0, 0, 0);
  }
  if (
    !Number.isFinite(ring.radiusM) ||
    !(ring.radiusM > 0) ||
    !Number.isFinite(ring.circumferenceM) ||
    !(ring.circumferenceM > 0) ||
    !Number.isFinite(view.ts0) ||
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(view.fovRad) ||
    !(view.fovRad > 0) ||
    !Number.isFinite(timeS)
  ) {
    return writeAnticrepuscularResult(scratch.result, false, 'invalid-view', 0, 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return writeAnticrepuscularResult(scratch.result, false, 'zero-viewport', 0, 0, 0);
  }

  const camAbsS = wrapAnticrepuscularRaysAbsS(view, ring.circumferenceM);
  const lightTimeS = reducedMotion ? 0 : timeS;
  frameLightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light, cylinderSources);
  const sdx = finiteOr(scratch.light.sunDirLocal[0], 1);
  const sdy = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sdz = finiteOr(scratch.light.sunDirLocal[2], 0);
  const sLen = Math.hypot(sdx, sdy, sdz);
  const rawNsx = sLen > 1e-6 ? sdx / sLen : 1;
  const rawNsy = sLen > 1e-6 ? sdy / sLen : 0;
  const rawNsz = sLen > 1e-6 ? Math.max(-1, Math.min(1, sdz / sLen)) : 0;
  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 1));

  const computedSunElev = Math.asin(rawNsz);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, override.sunElevRad))
      : computedSunElev;

  const horizLen = Math.hypot(rawNsx, rawNsy);
  const computedSunAz = horizLen > 1e-5 ? Math.atan2(rawNsy, rawNsx) : 0;
  const sunAzRad =
    override?.sunAzRad !== undefined && Number.isFinite(override.sunAzRad)
      ? override.sunAzRad
      : computedSunAz;

  if (sunElevRad < ANTICREPUSCULAR_RAYS_MIN_SUN_ELEV_RAD) {
    return writeAnticrepuscularResult(scratch.result, false, 'deep-night', sunElevRad, sunAzRad, 0);
  }
  if (sunElevRad > ANTICREPUSCULAR_RAYS_MAX_SUN_ELEV_RAD) {
    return writeAnticrepuscularResult(scratch.result, false, 'high-sun', sunElevRad, sunAzRad, 0);
  }

  // Orthonormal anti-solar fan basis:
  // antiSun = (-cos(se)*cos(az), -cos(se)*sin(az), -sin(se))
  // antiRight = (sin(az), -cos(az), 0)
  // antiUp = (-sin(se)*cos(az), -sin(se)*sin(az), cos(se))
  const cosSe = Math.cos(sunElevRad);
  const sinSe = Math.sin(sunElevRad);
  const cosAz = Math.cos(sunAzRad);
  const sinAz = Math.sin(sunAzRad);
  const asx = -cosSe * cosAz;
  const asy = -cosSe * sinAz;
  const asz = -sinSe;
  const arx = sinAz;
  const ary = -cosAz;
  const arz = 0;
  const aux = -sinSe * cosAz;
  const auy = -sinSe * sinAz;
  const auz = cosSe;

  // Left-handed Arcward camera basis matching packages/render/src/frame/camera.ts verbatim:
  const cy = Math.cos(view.yaw);
  const syaw = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  const fx = cp * cy;
  const fy = cp * syaw;
  const fz = sp;
  const rx = -syaw;
  const ry = cy;
  const rz = 0;
  const ux = -sp * cy;
  const uy = -sp * syaw;
  const uz = cp;

  const safeFov = Math.max(0.2, Math.min(2.6, view.fovRad));
  const tanHalfY = Math.tan(safeFov * 0.5);
  const tanHalfX = tanHalfY * (widthPx / heightPx);

  // Conservative frustum culling: anti-crepuscular rays live strictly within 1.36 rad (~78°) of antiSun.
  const halfDiagFov = Math.acos(1 / Math.hypot(1, tanHalfX, tanHalfY));
  const cosCamToAnti = Math.max(-1, Math.min(1, fx * asx + fy * asy + fz * asz));
  const camAngleToAnti = Math.acos(cosCamToAnti);
  if (camAngleToAnti > 1.38 + halfDiagFov) {
    return writeAnticrepuscularResult(
      scratch.result,
      false,
      'away-from-antisolar',
      sunElevRad,
      sunAzRad,
      0,
    );
  }

  // Twilight envelope: peaks around sunset/golden twilight (-0.01..+0.09 rad).
  const riseGate = smoothstepAR(ANTICREPUSCULAR_RAYS_MIN_SUN_ELEV_RAD, -0.005, sunElevRad);
  const fallGate = 1 - smoothstepAR(0.085, ANTICREPUSCULAR_RAYS_MAX_SUN_ELEV_RAD, sunElevRad);
  const twilightBell = riseGate * fallGate;
  const airFactor = clamp01((density - ANTICREPUSCULAR_RAYS_VACUUM_DENSITY) / 0.85);
  const eclipseGate = override?.sunElevRad !== undefined ? 1 : 0.25 + 0.75 * sunVis;
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(twilightBell * (0.55 + 0.45 * airFactor) * eclipseGate * strengthScale);

  if (strength <= 1e-4) {
    return writeAnticrepuscularResult(scratch.result, false, 'disabled', sunElevRad, sunAzRad, 0);
  }

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const seedPhase = mixSeedPhase(ring.seed);

  if (out.length >= ANTICREPUSCULAR_RAYS_UNIFORM_FLOATS) {
    // camFwd: xyz, tanHalfY
    out[0] = fx;
    out[1] = fy;
    out[2] = fz;
    out[3] = tanHalfY;
    // camRight: xyz, tanHalfX
    out[4] = rx;
    out[5] = ry;
    out[6] = rz;
    out[7] = tanHalfX;
    // camUp: xyz, maxHdr (0.20)
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = ANTICREPUSCULAR_RAYS_MAX_HDR;
    // antiSun: xyz, strength
    out[12] = asx;
    out[13] = asy;
    out[14] = asz;
    out[15] = strength;
    // antiRight: xyz, animTimeS (0 when reducedMotion)
    out[16] = arx;
    out[17] = ary;
    out[18] = arz;
    out[19] = animTimeS;
    // antiUp: xyz, seedPhase
    out[20] = aux;
    out[21] = auy;
    out[22] = auz;
    out[23] = seedPhase;
    // params0: sunElevRad, airFactor, reducedMotionFlag, reserved
    out[24] = sunElevRad;
    out[25] = airFactor;
    out[26] = reducedMotion ? 1 : 0;
    out[27] = 0;
  }

  return writeAnticrepuscularResult(scratch.result, true, 'active', sunElevRad, sunAzRad, strength);
}
