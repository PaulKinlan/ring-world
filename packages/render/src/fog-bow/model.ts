// Pure CPU fast-skip gates, left-handed Arcward camera basis, and uniform packing for `?flags=fog-bow`.
import { absS, floorMod, type RingSpec, type ViewState } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { NEAR_M } from '../frame/camera.ts';
import {
  FOG_BOW_MAX_HDR,
  FOG_BOW_MIN_ALTITUDE_M,
  FOG_BOW_MIN_DISTANCE_M,
  FOG_BOW_MIN_SUN_ELEV_RAD,
  FOG_BOW_UNIFORM_FLOATS,
  FOG_BOW_VACUUM_DENSITY,
  type FogBowDebugOverride,
  type FogBowSkipReason,
} from './types.ts';
import { getFogBowWasmKernel } from './wasm/index.ts';

export interface FogBowPackResult {
  active: boolean;
  reason: FogBowSkipReason;
  sunElevRad: number;
  strength: number;
}

export interface FogBowScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: FogBowPackResult;
  cacheSeedValid: boolean;
  cacheSeed: bigint;
  cacheSeedLo: number;
  cacheSeedHi: number;
}

export function createFogBowScratch(): FogBowScratch {
  return {
    light: createLightSample(),
    result: { active: false, reason: 'uninitialized', sunElevRad: 0, strength: 0 },
    cacheSeedValid: false,
    cacheSeed: 0n,
    cacheSeedLo: 0,
    cacheSeedHi: 0,
  };
}

function writePackResult(
  out: FogBowPackResult,
  active: boolean,
  reason: FogBowSkipReason,
  sunElevRad: number,
  strength: number,
): FogBowPackResult {
  out.active = active;
  out.reason = reason;
  out.sunElevRad = sunElevRad;
  out.strength = strength;
  return out;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepFB(lo: number, hi: number, x: number): number {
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
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 24`).
 * - Airless (`density <= 0.02`), `wrecked`, night (`sunElev <= 0.02 rad`), low-altitude (`h < 120 m`),
 *   conservative frustum `away-from-antisolar`, and disabled overrides return `active: false` (`0` GPU draws).
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packFogBowInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: FogBowDebugOverride | null,
  scratch: FogBowScratch,
  out: Float32Array,
): FogBowPackResult {
  if (!ring || typeof ring !== 'object') {
    return writePackResult(scratch.result, false, 'uninitialized', 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writePackResult(scratch.result, false, 'wrecked', 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= FOG_BOW_VACUUM_DENSITY) {
    return writePackResult(scratch.result, false, 'vacuum', 0, 0);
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
    return writePackResult(scratch.result, false, 'invalid-view', 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return writePackResult(scratch.result, false, 'zero-viewport', 0, 0);
  }

  if (view.h < FOG_BOW_MIN_ALTITUDE_M) {
    return writePackResult(scratch.result, false, 'low-altitude', 0, 0);
  }

  const rawAbsS = absS(view);
  const camAbsS = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, ring.circumferenceM) : 0;
  lightAtInto(ring, camAbsS, view.u, timeS, scratch.light);
  const sdx = finiteOr(scratch.light.sunDirLocal[0], 1);
  const sdy = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sdz = finiteOr(scratch.light.sunDirLocal[2], 0);
  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 1));

  const wasmKernel = getFogBowWasmKernel();
  if (wasmKernel !== null) {
    const { cfgF64, cfgI32, outPacked } = wasmKernel;
    cfgF64[0] = sdx;
    cfgF64[1] = sdy;
    cfgF64[2] = sdz;
    cfgF64[3] = sunVis;
    cfgF64[4] = view.h;
    cfgF64[5] = view.yaw;
    cfgF64[6] = view.pitch;
    cfgF64[7] = view.fovRad;
    cfgF64[8] = widthPx;
    cfgF64[9] = heightPx;
    cfgF64[10] = density;
    cfgF64[11] = timeS;

    const hasOvrElev = override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad);
    const hasOvrAz = override?.sunAzRad !== undefined && Number.isFinite(override.sunAzRad);
    const hasOvrStr = override?.strength !== undefined && Number.isFinite(override.strength);
    const hasOvrTime = override?.timeS !== undefined && Number.isFinite(override.timeS);
    cfgF64[12] = hasOvrElev ? (override.sunElevRad as number) : 0;
    cfgF64[13] = hasOvrAz ? (override.sunAzRad as number) : 0;
    cfgF64[14] = hasOvrStr ? (override.strength as number) : 1;
    cfgF64[15] = hasOvrTime ? (override.timeS as number) : timeS;

    if (!scratch.cacheSeedValid || scratch.cacheSeed !== ring.seed) {
      const rawSeed = BigInt.asUintN(64, ring.seed);
      scratch.cacheSeedValid = true;
      scratch.cacheSeed = ring.seed;
      scratch.cacheSeedLo = Number(rawSeed & 0xffff_ffffn) | 0;
      scratch.cacheSeedHi = Number((rawSeed >> 32n) & 0xffff_ffffn) | 0;
    }
    cfgI32[0] = reducedMotion ? 1 : 0;
    cfgI32[1] = scratch.cacheSeedLo;
    cfgI32[2] = scratch.cacheSeedHi;
    cfgI32[3] = hasOvrElev ? 1 : 0;
    cfgI32[4] = hasOvrAz ? 1 : 0;
    cfgI32[5] = hasOvrStr ? 1 : 0;
    cfgI32[6] = hasOvrTime ? 1 : 0;

    const code = wasmKernel.packFogBowUniforms();
    const sunElevRad = cfgF64[16] ?? 0;
    if (code === 1) {
      return writePackResult(scratch.result, false, 'night', sunElevRad, 0);
    }
    if (code === 2) {
      return writePackResult(scratch.result, false, 'away-from-antisolar', sunElevRad, 0);
    }
    if (code === 3) {
      return writePackResult(scratch.result, false, 'disabled', sunElevRad, 0);
    }
    if (out.length >= FOG_BOW_UNIFORM_FLOATS) {
      if (out.length === FOG_BOW_UNIFORM_FLOATS) {
        out.set(outPacked);
      } else {
        for (let i = 0; i < FOG_BOW_UNIFORM_FLOATS; i++) {
          out[i] = outPacked[i] ?? 0;
        }
      }
    }
    return writePackResult(scratch.result, true, 'active', sunElevRad, cfgF64[17] ?? 0);
  }

  const sLen = Math.hypot(sdx, sdy, sdz);
  const rawNsx = sLen > 1e-6 ? sdx / sLen : 1;
  const rawNsy = sLen > 1e-6 ? sdy / sLen : 0;
  const rawNsz = sLen > 1e-6 ? Math.max(-1, Math.min(1, sdz / sLen)) : 0;

  const computedSunElev = Math.asin(rawNsz);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, override.sunElevRad))
      : computedSunElev;

  if (sunElevRad <= FOG_BOW_MIN_SUN_ELEV_RAD) {
    return writePackResult(scratch.result, false, 'night', sunElevRad, 0);
  }
  if (override?.sunElevRad === undefined && sunVis <= 0.05) {
    return writePackResult(scratch.result, false, 'night', sunElevRad, 0);
  }

  const horizLen = Math.hypot(rawNsx, rawNsy);
  const computedSunAz = horizLen > 1e-5 ? Math.atan2(rawNsy, rawNsx) : 0;
  const sunAzRad =
    override?.sunAzRad !== undefined && Number.isFinite(override.sunAzRad)
      ? override.sunAzRad
      : computedSunAz;

  // Unit solar direction and anti-solar center (-sunDir).
  const cosSe = Math.cos(sunElevRad);
  const sinSe = Math.sin(sunElevRad);
  const sx = cosSe * Math.cos(sunAzRad);
  const sy = cosSe * Math.sin(sunAzRad);
  const sz = sinSe;
  const asx = -sx;
  const asy = -sy;
  const asz = -sz;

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

  // Conservative frustum cone check around the anti-solar point:
  // the cloudbow + inner supernumerary ring live strictly within 44° (0.768 rad) of antiSun.
  const halfDiagFov = Math.acos(1 / Math.hypot(1, tanHalfX, tanHalfY));
  const cosCamToAnti = Math.max(-1, Math.min(1, fx * asx + fy * asy + fz * asz));
  const camAngleToAnti = Math.acos(cosCamToAnti);
  if (camAngleToAnti > 0.8 + halfDiagFov) {
    return writePackResult(scratch.result, false, 'away-from-antisolar', sunElevRad, 0);
  }

  const airFactor = clamp01((density - FOG_BOW_VACUUM_DENSITY) / 0.85);
  const sunGate = smoothstepFB(FOG_BOW_MIN_SUN_ELEV_RAD, 0.12, sunElevRad);
  const altGate = smoothstepFB(FOG_BOW_MIN_ALTITUDE_M, 420, view.h);
  const visGate = override?.sunElevRad !== undefined ? 1 : sunVis;
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(
    sunGate * (0.35 + 0.65 * altGate) * (0.55 + 0.45 * airFactor) * visGate * strengthScale,
  );

  if (strength <= 1e-4) {
    return writePackResult(scratch.result, false, 'disabled', sunElevRad, 0);
  }

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const seedPhase = mixSeedPhase(ring.seed);

  if (out.length >= FOG_BOW_UNIFORM_FLOATS) {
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
    // camUp: xyz, nearM
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = NEAR_M;
    // antiSun: xyz (unit anti-solar direction), strength
    out[12] = asx;
    out[13] = asy;
    out[14] = asz;
    out[15] = strength;
    // params0: animTimeS (0 when reducedMotion), seedPhase, minDistM (80), maxHdr (0.24)
    out[16] = animTimeS;
    out[17] = seedPhase;
    out[18] = FOG_BOW_MIN_DISTANCE_M;
    out[19] = FOG_BOW_MAX_HDR;
    // archDeg: primaryDeg (37.6), outerGoldDeg (40.4), innerCyanDeg (33.2), reducedMotionFlag
    out[20] = 37.6;
    out[21] = 40.4;
    out[22] = 33.2;
    out[23] = reducedMotion ? 1 : 0;
  }

  return writePackResult(scratch.result, true, 'active', sunElevRad, strength);
}
