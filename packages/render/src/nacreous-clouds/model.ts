// Pure CPU fast-skip gates, left-handed Arcward camera basis, and uniform packing for `?flags=nacreous-clouds`.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  NACREOUS_CLOUDS_MAX_HDR,
  NACREOUS_CLOUDS_MAX_SUN_ELEV_RAD,
  NACREOUS_CLOUDS_MIN_SUN_ELEV_RAD,
  NACREOUS_CLOUDS_UNIFORM_FLOATS,
  NACREOUS_CLOUDS_VACUUM_DENSITY,
  type NacreousCloudsDebugOverride,
  type NacreousCloudsSkipReason,
} from './types.ts';

export interface MutableNacreousCloudsPackResult {
  active: boolean;
  reason: NacreousCloudsSkipReason;
  sunElevRad: number;
  sunAzRad: number;
  strength: number;
}

export interface NacreousCloudsScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: MutableNacreousCloudsPackResult;
}

export function createNacreousCloudsScratch(): NacreousCloudsScratch {
  return {
    light: createLightSample(),
    result: { active: false, reason: 'uninitialized', sunElevRad: 0, sunAzRad: 0, strength: 0 },
  };
}

export interface NacreousCloudsPackResult {
  readonly active: boolean;
  readonly reason: NacreousCloudsSkipReason;
  readonly sunElevRad: number;
  readonly sunAzRad: number;
  readonly strength: number;
}

function writeResult(
  dst: MutableNacreousCloudsPackResult,
  active: boolean,
  reason: NacreousCloudsSkipReason,
  sunElevRad: number,
  sunAzRad: number,
  strength: number,
): NacreousCloudsPackResult {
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

function smoothstepNC(lo: number, hi: number, x: number): number {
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
export function wrapNacreousCloudsAbsS(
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
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 24`).
 * - Closed O'Neill cylinders (`ends === 'caps'`), airless (`density <= 0.02`), `wrecked`,
 *   deep night (`sunElev < -0.10 rad`), high sun (`sunElev > 0.24 rad`), facing away from solar
 *   sector, and disabled overrides return `active: false` (`0` GPU draws).
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packNacreousCloudsInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: NacreousCloudsDebugOverride | null,
  scratch: NacreousCloudsScratch,
  out: Float32Array,
  cylinderSources: boolean,
): NacreousCloudsPackResult {
  const dst = scratch.result;
  if (!ring || typeof ring !== 'object') {
    return writeResult(dst, false, 'uninitialized', 0, 0, 0);
  }
  if (isCappedCylinder(ring)) {
    return writeResult(dst, false, 'cylinder', 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeResult(dst, false, 'wrecked', 0, 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= NACREOUS_CLOUDS_VACUUM_DENSITY) {
    return writeResult(dst, false, 'vacuum', 0, 0, 0);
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
    return writeResult(dst, false, 'invalid-view', 0, 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return writeResult(dst, false, 'zero-viewport', 0, 0, 0);
  }

  const camAbsS = wrapNacreousCloudsAbsS(view, ring.circumferenceM);
  const lightTimeS = reducedMotion ? 0 : timeS;
  frameLightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light, cylinderSources);
  const sdx = finiteOr(scratch.light.sunDirLocal[0], 1);
  const sdy = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sdz = finiteOr(scratch.light.sunDirLocal[2], 0);
  const sLen = Math.hypot(sdx, sdy, sdz);
  const nsx = sLen > 1e-6 ? sdx / sLen : 1;
  const nsy = sLen > 1e-6 ? sdy / sLen : 0;
  const nsz = sLen > 1e-6 ? Math.max(-1, Math.min(1, sdz / sLen)) : 0;
  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 1));

  const computedSunElev = Math.asin(nsz);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, override.sunElevRad))
      : computedSunElev;

  const horizLen = Math.hypot(nsx, nsy);
  const computedSunAz = horizLen > 1e-5 ? Math.atan2(nsy, nsx) : 0;
  const sunAzRad =
    override?.sunAzRad !== undefined && Number.isFinite(override.sunAzRad)
      ? override.sunAzRad
      : computedSunAz;

  if (sunElevRad < NACREOUS_CLOUDS_MIN_SUN_ELEV_RAD) {
    return writeResult(dst, false, 'deep-night', sunElevRad, sunAzRad, 0);
  }
  if (sunElevRad > NACREOUS_CLOUDS_MAX_SUN_ELEV_RAD) {
    return writeResult(dst, false, 'high-sun', sunElevRad, sunAzRad, 0);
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

  const cosSunAz = Math.cos(sunAzRad);
  const sinSunAz = Math.sin(sunAzRad);

  // Conservative view-cone culling: clouds exist strictly inside |dAz| <= 38° and elev in [6°, 28°].
  // Any ray in that sector lies within 0.90 rad of the horizontal solar direction; skip with 0 draws
  // only when the entire view frustum cannot reach within 0.95 rad of sunHoriz.
  const halfDiagFov = Math.acos(1 / Math.hypot(1, tanHalfX, tanHalfY));
  const camCosToSunHoriz = Math.max(-1, Math.min(1, fx * cosSunAz + fy * sinSunAz));
  const camAngleToSunHoriz = Math.acos(camCosToSunHoriz);
  if (camAngleToSunHoriz > 0.95 + halfDiagFov) {
    return writeResult(dst, false, 'away-from-sun', sunElevRad, sunAzRad, 0);
  }

  // Twilight prominence curve: strongest around civil twilight & low golden sun (-0.04..+0.12 rad),
  // tapering smoothly to 0 at -0.10 rad (deep night) and +0.24 rad (high sun).
  const riseGate = smoothstepNC(NACREOUS_CLOUDS_MIN_SUN_ELEV_RAD, -0.025, sunElevRad);
  const fallGate = 1 - smoothstepNC(0.11, NACREOUS_CLOUDS_MAX_SUN_ELEV_RAD, sunElevRad);
  const twilightBell = riseGate * fallGate;
  const airFactor = clamp01((density - NACREOUS_CLOUDS_VACUUM_DENSITY) / 0.85);
  // Shadow-square eclipse dims direct stratosphere illumination unless debug override explicitly sets sunElevRad.
  const eclipseGate = override?.sunElevRad !== undefined ? 1 : 0.2 + 0.8 * sunVis;
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(twilightBell * (0.55 + 0.45 * airFactor) * eclipseGate * strengthScale);

  if (strength <= 1e-4) {
    return writeResult(dst, false, 'disabled', sunElevRad, sunAzRad, 0);
  }

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const seedPhase = mixSeedPhase(ring.seed);

  if (out.length >= NACREOUS_CLOUDS_UNIFORM_FLOATS) {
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
    // camUp: xyz, maxHdr (0.22)
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = NACREOUS_CLOUDS_MAX_HDR;
    // sunBasis: cosSunAz, sinSunAz, sunElevRad, strength
    out[12] = cosSunAz;
    out[13] = sinSunAz;
    out[14] = sunElevRad;
    out[15] = strength;
    // params0: animTimeS (0 when reducedMotion), seedPhase, reducedMotionFlag, iridescenceBoost
    out[16] = animTimeS;
    out[17] = seedPhase;
    out[18] = reducedMotion ? 1 : 0;
    out[19] = 1.0;
    // sectorDeg: minAzDeg (12), maxAzDeg (38), minElevDeg (6), maxElevDeg (28)
    out[20] = 12.0;
    out[21] = 38.0;
    out[22] = 6.0;
    out[23] = 28.0;
  }

  return writeResult(dst, true, 'active', sunElevRad, sunAzRad, strength);
}
