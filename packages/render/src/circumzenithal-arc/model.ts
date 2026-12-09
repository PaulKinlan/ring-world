// Pure CPU fast-skip gates, Snell's-law CZA elevation, left-handed Arcward camera basis, and uniform packing.
import { absS, floorMod, type RingSpec, type ViewState } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  CIRCUMZENITHAL_ARC_MAX_HDR,
  CIRCUMZENITHAL_ARC_MAX_SUN_ELEV_RAD,
  CIRCUMZENITHAL_ARC_MIN_SUN_ELEV_RAD,
  CIRCUMZENITHAL_ARC_UNIFORM_FLOATS,
  CIRCUMZENITHAL_ARC_VACUUM_DENSITY,
  type CircumzenithalArcDebugOverride,
  type CircumzenithalArcSkipReason,
} from './types.ts';

export interface CircumzenithalArcScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export function createCircumzenithalArcScratch(): CircumzenithalArcScratch {
  return { light: createLightSample() };
}

export interface CircumzenithalArcPackResult {
  readonly active: boolean;
  readonly reason: CircumzenithalArcSkipReason;
  readonly sunElevRad: number;
  readonly czaElevDeg: number;
  readonly strength: number;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepCZA(lo: number, hi: number, x: number): number {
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
  return (Number(mixed & 0xffffffn) / 0x1000000) * Math.PI * 2;
}

/**
 * Exact Snell's-law center elevation (degrees) of the Circumzenithal Arc for horizontal hexagonal
 * ice plates (`n = 1.312` mid-green): `sin(elev) = sqrt(n^2 - cos^2(sunElev))`.
 */
export function computeCircumzenithalElevDeg(sunElevRad: number): number {
  const n = 1.312;
  const cosH = Math.cos(sunElevRad);
  const sinCza = Math.sqrt(Math.max(0.25, Math.min(0.999, n * n - cosH * cosH)));
  return (Math.asin(sinCza) * 180) / Math.PI;
}

/**
 * Pure fast-skip classifier + Snell's-law CZA elevation & left-handed Arcward camera basis packer (`out.length >= 24`).
 * - Closed O'Neill cylinders (`ends === 'caps'`), airless (`density <= 0.02`), `wrecked`,
 *   sun outside `[0.08, 0.56]` rad, looking away from the upper zenith vault (`away-from-zenith`),
 *   and disabled overrides return `active: false` (`0` GPU draws).
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packCircumzenithalArcInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: CircumzenithalArcDebugOverride | null,
  scratch: CircumzenithalArcScratch,
  out: Float32Array,
): CircumzenithalArcPackResult {
  if (!ring || typeof ring !== 'object') {
    return { active: false, reason: 'uninitialized', sunElevRad: 0, czaElevDeg: 0, strength: 0 };
  }
  if (isCappedCylinder(ring)) {
    return { active: false, reason: 'cylinder', sunElevRad: 0, czaElevDeg: 0, strength: 0 };
  }
  if (isWreckedRing(ring)) {
    return { active: false, reason: 'wrecked', sunElevRad: 0, czaElevDeg: 0, strength: 0 };
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= CIRCUMZENITHAL_ARC_VACUUM_DENSITY) {
    return { active: false, reason: 'vacuum', sunElevRad: 0, czaElevDeg: 0, strength: 0 };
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
    return { active: false, reason: 'invalid-view', sunElevRad: 0, czaElevDeg: 0, strength: 0 };
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return { active: false, reason: 'zero-viewport', sunElevRad: 0, czaElevDeg: 0, strength: 0 };
  }

  const rawAbsS = absS(view);
  const camAbsS = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, ring.circumferenceM) : 0;
  lightAtInto(ring, camAbsS, view.u, timeS, scratch.light);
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

  if (sunElevRad < CIRCUMZENITHAL_ARC_MIN_SUN_ELEV_RAD) {
    return { active: false, reason: 'low-sun', sunElevRad, czaElevDeg: 0, strength: 0 };
  }
  if (sunElevRad > CIRCUMZENITHAL_ARC_MAX_SUN_ELEV_RAD) {
    return { active: false, reason: 'high-sun', sunElevRad, czaElevDeg: 0, strength: 0 };
  }
  if (override?.sunElevRad === undefined && sunVis <= 0.05) {
    return { active: false, reason: 'low-sun', sunElevRad, czaElevDeg: 0, strength: 0 };
  }

  const horizLen = Math.hypot(rawNsx, rawNsy);
  const computedSunAz = horizLen > 1e-5 ? Math.atan2(rawNsy, rawNsx) : 0;
  const sunAzRad =
    override?.sunAzRad !== undefined && Number.isFinite(override.sunAzRad)
      ? override.sunAzRad
      : computedSunAz;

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

  // Conservative zenith-elevation frustum check: the CZA always sits >= 54° (0.94 rad) above horizon.
  // If the camera frustum cannot reach 0.82 rad (~47°), skip with 0 draws.
  const halfDiagFov = Math.acos(1 / Math.hypot(1, tanHalfX, tanHalfY));
  if (view.pitch + halfDiagFov < 0.82) {
    return { active: false, reason: 'away-from-zenith', sunElevRad, czaElevDeg: 0, strength: 0 };
  }

  // Real CZA Brewster window peaks near ~22° (0.384 rad) and physically vanishes at ~32.2° (0.562 rad).
  const riseGate = smoothstepCZA(CIRCUMZENITHAL_ARC_MIN_SUN_ELEV_RAD, 0.2, sunElevRad);
  const fallGate = 1 - smoothstepCZA(0.45, CIRCUMZENITHAL_ARC_MAX_SUN_ELEV_RAD, sunElevRad);
  const windowBell = riseGate * fallGate;
  const airFactor = clamp01((density - CIRCUMZENITHAL_ARC_VACUUM_DENSITY) / 0.85);
  const visGate = override?.sunElevRad !== undefined ? 1 : sunVis;
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(windowBell * (0.55 + 0.45 * airFactor) * visGate * strengthScale);

  if (strength <= 1e-4) {
    return { active: false, reason: 'disabled', sunElevRad, czaElevDeg: 0, strength: 0 };
  }

  const czaElevDeg = computeCircumzenithalElevDeg(sunElevRad);
  const cosSunAz = Math.cos(sunAzRad);
  const sinSunAz = Math.sin(sunAzRad);
  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const seedPhase = mixSeedPhase(ring.seed);

  if (out.length >= CIRCUMZENITHAL_ARC_UNIFORM_FLOATS) {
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
    // camUp: xyz, maxHdr (0.28)
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = CIRCUMZENITHAL_ARC_MAX_HDR;
    // sunBasis: cosSunAz, sinSunAz, czaElevDeg, strength
    out[12] = cosSunAz;
    out[13] = sinSunAz;
    out[14] = czaElevDeg;
    out[15] = strength;
    // params0: animTimeS (0 when reducedMotion), seedPhase, reducedMotionFlag, sunElevRad
    out[16] = animTimeS;
    out[17] = seedPhase;
    out[18] = reducedMotion ? 1 : 0;
    out[19] = sunElevRad;
    // arcSpan: azHalfSpanDeg (52), azInnerFullDeg (26), bandHalfWidthDeg (3.2), reserved
    out[20] = 52.0;
    out[21] = 26.0;
    out[22] = 3.2;
    out[23] = 0;
  }

  return { active: true, reason: 'active', sunElevRad, czaElevDeg, strength };
}
