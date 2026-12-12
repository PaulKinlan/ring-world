// Pure CPU regime weights, left-handed Arcward camera basis, fast-skip gates, and uniform packing
// for Ice-Crystal Vertical Sun Pillars, Circumzenithal Arc & Aviation Subsun (`?flags=sun-pillars`).
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  SUN_PILLARS_MAX_HDR,
  SUN_PILLARS_MAX_SUN_ELEV_RAD,
  SUN_PILLARS_MIN_SUN_ELEV_RAD,
  SUN_PILLARS_SUBSUN_MIN_AGL_M,
  SUN_PILLARS_UNIFORM_FLOATS,
  SUN_PILLARS_VACUUM_DENSITY,
  type SunPillarsDebugOverride,
  type SunPillarsSkipReason,
} from './types.ts';

export interface MutableSunPillarsPackResult {
  active: boolean;
  reason: SunPillarsSkipReason;
  sunElevRad: number;
  pillarWeight: number;
  czaWeight: number;
  subsunWeight: number;
}

export interface SunPillarsScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: MutableSunPillarsPackResult;
}

export function createSunPillarsScratch(): SunPillarsScratch {
  return {
    light: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      sunElevRad: 0,
      pillarWeight: 0,
      czaWeight: 0,
      subsunWeight: 0,
    },
  };
}

export interface SunPillarsPackResult {
  readonly active: boolean;
  readonly reason: SunPillarsSkipReason;
  readonly sunElevRad: number;
  readonly pillarWeight: number;
  readonly czaWeight: number;
  readonly subsunWeight: number;
}

function writeResult(
  dst: MutableSunPillarsPackResult,
  active: boolean,
  reason: SunPillarsSkipReason,
  sunElevRad: number,
  pillarWeight: number,
  czaWeight: number,
  subsunWeight: number,
): SunPillarsPackResult {
  dst.active = active;
  dst.reason = reason;
  dst.sunElevRad = sunElevRad;
  dst.pillarWeight = pillarWeight;
  dst.czaWeight = czaWeight;
  dst.subsunWeight = subsunWeight;
  return dst;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepSP(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return cond === 'wrecked';
}

/**
 * Returns the Option B O'Neill window-band pair count for a capped cylinder, matching
 * `windowBandPairCount` for finite `bands >= 2` (capped at 12) while also honoring a
 * defaulted/non-finite `bands` on `'oneill-banded-v1'` (`3` pairs).
 */
export function sunPillarsOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const bands = ring.bands;
  if (typeof bands === 'number' && Number.isFinite(bands)) {
    const n = Math.floor(bands);
    if (n < 2) return 0;
    return Math.min(12, n % 2 === 0 ? n / 2 : n);
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Overflow-safe circumferential `s` wrap (stays finite even when `ts0 = 1e305` would overflow
 * `ts0 * TILE_BASE_M`).
 */
export function wrapSunPillarsAbsS(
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
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 28`).
 * - Airless (`density <= 0.02`), `wrecked`, enclosed Option A cylinders, deep night (`sunElev < -0.06`),
 *   and high noon (`sunElev > 0.56`) return `active: false` (`0` GPU draws).
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packSunPillarsInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: SunPillarsDebugOverride | null,
  scratch: SunPillarsScratch,
  out: Float32Array,
  cylinderSources: boolean,
): SunPillarsPackResult {
  const dst = scratch.result;
  if (!ring || typeof ring !== 'object') {
    return writeResult(dst, false, 'uninitialized', 0, 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeResult(dst, false, 'wrecked', 0, 0, 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= SUN_PILLARS_VACUUM_DENSITY) {
    return writeResult(dst, false, 'vacuum', 0, 0, 0, 0);
  }
  if (isCappedCylinder(ring) && sunPillarsOneillBandPairCount(ring) <= 0) {
    return writeResult(dst, false, 'cylinder-enclosed', 0, 0, 0, 0);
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
    return writeResult(dst, false, 'invalid-view', 0, 0, 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return writeResult(dst, false, 'zero-viewport', 0, 0, 0, 0);
  }

  const camAbsS = wrapSunPillarsAbsS(view, ring.circumferenceM);
  const lightTimeS = reducedMotion ? 0 : timeS;
  frameLightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light, cylinderSources);
  const sdx = finiteOr(scratch.light.sunDirLocal[0], 1);
  const sdy = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sdz = finiteOr(scratch.light.sunDirLocal[2], 0);
  const sLen = Math.hypot(sdx, sdy, sdz);
  const nsdx = sLen > 1e-6 ? sdx / sLen : 1;
  const nsdy = sLen > 1e-6 ? sdy / sLen : 0;
  const nsdz = sLen > 1e-6 ? Math.max(-1, Math.min(1, sdz / sLen)) : 0;

  const computedSunElev = Math.asin(nsdz);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, override.sunElevRad))
      : computedSunElev;

  if (sunElevRad < SUN_PILLARS_MIN_SUN_ELEV_RAD) {
    return writeResult(dst, false, 'night', sunElevRad, 0, 0, 0);
  }
  if (sunElevRad > SUN_PILLARS_MAX_SUN_ELEV_RAD) {
    return writeResult(dst, false, 'high-noon', sunElevRad, 0, 0, 0);
  }

  const airFactor = clamp01((density - SUN_PILLARS_VACUUM_DENSITY) / 0.85);
  const aglM =
    override?.aglM !== undefined && Number.isFinite(override.aglM)
      ? Math.max(0, override.aglM)
      : Math.max(0, view.h);
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;

  // 1. Vertical Sun Pillar: active at low sun [-0.06 .. 0.35 rad], strongest near dawn/dusk.
  const rawPillar =
    smoothstepSP(SUN_PILLARS_MIN_SUN_ELEV_RAD, 0.005, sunElevRad) *
    (1 - smoothstepSP(0.2, 0.35, sunElevRad));
  // 2. Circumzenithal Arc ("Sky Smile"): active for sunElev in [0.05 .. 0.54 rad], peaking around 0.36 rad (~21°).
  const rawCza = smoothstepSP(0.05, 0.14, sunElevRad) * (1 - smoothstepSP(0.45, 0.54, sunElevRad));
  // 3. Aviation Subsun Glint: active when elevated (AGL > 180 m) and sun in [0.04 .. 0.54 rad].
  const rawSubsun =
    smoothstepSP(SUN_PILLARS_SUBSUN_MIN_AGL_M, 340, aglM) *
    smoothstepSP(0.04, 0.12, sunElevRad) *
    (1 - smoothstepSP(0.45, 0.54, sunElevRad));

  const envGain = (0.45 + 0.55 * airFactor) * strengthScale;
  const pillarWeight = clamp01(rawPillar * envGain);
  const czaWeight = clamp01(rawCza * envGain);
  const subsunWeight = clamp01(rawSubsun * envGain);

  if (pillarWeight <= 1e-4 && czaWeight <= 1e-4 && subsunWeight <= 1e-4) {
    return writeResult(dst, false, 'disabled', sunElevRad, 0, 0, 0);
  }

  // Solar horizontal unit vector.
  let shx = nsdx;
  let shy = nsdy;
  if (override?.sunAzimuthRad !== undefined && Number.isFinite(override.sunAzimuthRad)) {
    shx = Math.cos(override.sunAzimuthRad);
    shy = Math.sin(override.sunAzimuthRad);
  } else {
    const hLen = Math.hypot(shx, shy);
    if (hLen > 1e-5) {
      shx /= hLen;
      shy /= hLen;
    } else {
      shx = 1;
      shy = 0;
    }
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

  // Physical CZA elevation above horizon: ~1.02..1.28 rad (~58°..73°), descending slightly as sun rises.
  const czaElevRad = Math.max(1.0, Math.min(1.32, 1.28 - Math.max(0, sunElevRad - 0.05) * 0.56));
  // Golden dawn/dusk warmth blend for vertical pillar (warm amber near horizon -> pale gold higher up).
  const warmth = 1 - smoothstepSP(-0.02, 0.24, sunElevRad);
  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);

  if (out.length >= SUN_PILLARS_UNIFORM_FLOATS) {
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
    out[11] = SUN_PILLARS_MAX_HDR;
    // sun0: sunHoriz.x, sunHoriz.y, sunElevRad, czaElevRad
    out[12] = shx;
    out[13] = shy;
    out[14] = sunElevRad;
    out[15] = czaElevRad;
    // weights0: pillarWeight, czaWeight, subsunWeight, warmth
    out[16] = pillarWeight;
    out[17] = czaWeight;
    out[18] = subsunWeight;
    out[19] = warmth;
    // pillarCol: warm amber-gold -> champagne RGB, animTimeS (0 when reducedMotion)
    out[20] = 0.28 + 0.08 * warmth;
    out[21] = 0.23 - 0.06 * warmth;
    out[22] = 0.16 - 0.1 * warmth;
    out[23] = animTimeS;
    // subsunCol: silvery-gold RGB, reducedMotionFlag
    out[24] = 0.3;
    out[25] = 0.27;
    out[26] = 0.21;
    out[27] = reducedMotion ? 1 : 0;
  }

  return writeResult(dst, true, 'active', sunElevRad, pillarWeight, czaWeight, subsunWeight);
}
