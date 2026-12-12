// Pure CPU camera basis, fast-skip gates, and uniform packing for `?flags=axial-beams`.
// Zero DOM dependencies, zero per-frame allocations in hot paths.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { NEAR_M } from '../frame/camera.ts';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  AXIAL_BEAMS_MAX_HDR,
  AXIAL_BEAMS_MIN_DAYLIGHT,
  AXIAL_BEAMS_UNIFORM_FLOATS,
  AXIAL_BEAMS_VACUUM_DENSITY,
  type AxialBeamsDebugOverride,
  type AxialBeamsMode,
  type AxialBeamsSkipReason,
} from './types.ts';

export interface AxialBeamsPackResult {
  readonly active: boolean;
  readonly reason: AxialBeamsSkipReason;
  readonly mode: AxialBeamsMode | null;
  readonly bandPairs: number;
  readonly strength: number;
}

interface MutableAxialBeamsPackResult {
  active: boolean;
  reason: AxialBeamsSkipReason;
  mode: AxialBeamsMode | null;
  bandPairs: number;
  strength: number;
}

export interface AxialBeamsScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: MutableAxialBeamsPackResult;
}

export function createAxialBeamsScratch(): AxialBeamsScratch {
  return {
    light: createLightSample(),
    result: { active: false, reason: 'uninitialized', mode: null, bandPairs: 0, strength: 0 },
  };
}

function setResult(
  scratch: AxialBeamsScratch,
  active: boolean,
  reason: AxialBeamsSkipReason,
  mode: AxialBeamsMode | null,
  bandPairs: number,
  strength: number,
): AxialBeamsPackResult {
  const res = scratch.result;
  res.active = active;
  res.reason = reason;
  res.mode = mode;
  res.bandPairs = bandPairs;
  res.strength = strength;
  return res;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return cond === 'wrecked';
}

/**
 * Normalizes O'Neill cylinder band-pair count for `?flags=axial-beams`:
 * - Open rings (`ends !== 'caps'`) -> `0`.
 * - Explicit finite `bands < 2` -> `0` (Option A continuous land / axial light-tube).
 * - Explicit finite `bands >= 2` -> `windowBandPairCount(ring)` (even `6` & odd `3` -> `3` pairs).
 * - Omitted or non-finite `bands` on `'oneill-banded-v1'` -> `3` pairs (defaulted Option B).
 */
export function axialBeamsBandPairCount(ring: RingSpec | null | undefined): number {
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
function wrapAxialBeamsAbsS(view: Readonly<ViewState>, circM: number): number {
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
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 32`).
 * - Open Ringworlds (`ends !== 'caps'`), airless (`density <= 0.02`), `wrecked`, or night (`daylight <= 0.05`)
 *   return `active: false` so `AxialBeamsPass` issues strictly `0` GPU draws.
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packAxialBeamsInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  frameIndex: number,
  reducedMotion: boolean,
  override: AxialBeamsDebugOverride | null,
  scratch: AxialBeamsScratch,
  out: Float32Array,
  cylinderSources: boolean,
): AxialBeamsPackResult {
  if (!ring || typeof ring !== 'object') {
    return setResult(scratch, false, 'uninitialized', null, 0, 0);
  }
  if (!isCappedCylinder(ring)) {
    return setResult(scratch, false, 'open-ring', null, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return setResult(scratch, false, 'wrecked', null, 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= AXIAL_BEAMS_VACUUM_DENSITY) {
    return setResult(scratch, false, 'vacuum', null, 0, 0);
  }
  if (
    !Number.isFinite(ring.radiusM) ||
    !(ring.radiusM > 0) ||
    !Number.isFinite(ring.widthM) ||
    !(ring.widthM > 0) ||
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
    return setResult(scratch, false, 'invalid-view', null, 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return setResult(scratch, false, 'zero-viewport', null, 0, 0);
  }

  const camAbsS = wrapAxialBeamsAbsS(view, ring.circumferenceM);
  frameLightAtInto(ring, camAbsS, view.u, timeS, scratch.light, cylinderSources);
  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 0));
  const skyLight = clamp01(finiteOr(scratch.light.skyLight, 0));
  const computedDaylight = clamp01(Math.max(sunVis, skyLight * 0.92));
  const daylight =
    override?.daylight !== undefined && Number.isFinite(override.daylight)
      ? clamp01(override.daylight)
      : computedDaylight;

  if (daylight <= AXIAL_BEAMS_MIN_DAYLIGHT) {
    return setResult(scratch, false, 'night', null, 0, 0);
  }

  const bandPairs = axialBeamsBandPairCount(ring);
  const mode: AxialBeamsMode = bandPairs >= 1 ? 'option-b' : 'option-a';
  const airFactor = clamp01((density - AXIAL_BEAMS_VACUUM_DENSITY) / 0.85);
  const baseStrength = clamp01(daylight * (0.45 + 0.55 * airFactor));
  const strength =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : baseStrength;

  if (strength <= 1e-4) {
    return setResult(scratch, false, 'disabled', mode, bandPairs, 0);
  }

  const safeH = clampSkyBasinHeightM(ring, view.u, view.h);
  const radiusM = ring.radiusM;
  const halfWM = 0.5 * ring.widthM;
  const camSNorm = floorMod(camAbsS / ring.circumferenceM, 1);
  const eh = safeH / radiusM;
  const rc = 1 - eh;
  const cCyl = eh * (2 - eh);
  const halfWOverR = halfWM / radiusM;
  const rOverHalfW = radiusM / halfWM;
  const u0Norm = view.u / halfWM;

  // Left-handed Arcward camera basis matching packages/render/src/frame/camera.ts verbatim:
  //   forward = (cos(pitch)*cos(yaw), cos(pitch)*sin(yaw), sin(pitch))
  //   right   = (-sin(yaw), cos(yaw), 0)
  //   up      = (-sin(pitch)*cos(yaw), -sin(pitch)*sin(yaw), cos(pitch))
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
  const aspect = widthPx / heightPx;
  const tanHalfX = tanHalfY * aspect;

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const jitterPhase = reducedMotion ? 0 : floorMod(finiteOr(frameIndex, 0), 64);

  // Warm sunlight tint blended with cylinder atmosphere scatter tint.
  const tint = ring.atmosphere?.tintRGB;
  const tr = clamp01(finiteOr(tint?.[0], 0.48));
  const tg = clamp01(finiteOr(tint?.[1], 0.68));
  const tb = clamp01(finiteOr(tint?.[2], 0.92));
  // Option B mirror beams lean warm golden-cream with a cool atmospheric shadow skirt;
  // Option A axial light-tube leans warm solar amber-white.
  const beamR = mode === 'option-b' ? 0.96 * 0.72 + tr * 0.28 : 1.0 * 0.8 + tr * 0.2;
  const beamG = mode === 'option-b' ? 0.88 * 0.72 + tg * 0.28 : 0.9 * 0.8 + tg * 0.2;
  const beamB = mode === 'option-b' ? 0.74 * 0.72 + tb * 0.28 : 0.72 * 0.8 + tb * 0.2;

  if (out.length >= AXIAL_BEAMS_UNIFORM_FLOATS) {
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
    // camUp: xyz, nearOverR
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = NEAR_M / ring.radiusM;
    // cyl0: rc, cCyl, u0Norm, halfWOverR
    out[12] = rc;
    out[13] = cCyl;
    out[14] = u0Norm;
    out[15] = halfWOverR;
    // cyl1: rOverHalfW, camSNorm, bandPairs, strength
    out[16] = rOverHalfW;
    out[17] = camSNorm;
    out[18] = bandPairs;
    out[19] = strength;
    // beamCol: rgb, maxHdr
    out[20] = beamR;
    out[21] = beamG;
    out[22] = beamB;
    out[23] = AXIAL_BEAMS_MAX_HDR;
    // mistCol: rgb (cool axial zero-G haze), daylight
    out[24] = tr * 0.55 + 0.35;
    out[25] = tg * 0.55 + 0.42;
    out[26] = tb * 0.55 + 0.5;
    out[27] = daylight;
    // anim0: animTimeS, jitterPhase, reducedMotionFlag, airFactor
    out[28] = animTimeS;
    out[29] = jitterPhase;
    out[30] = reducedMotion ? 1 : 0;
    out[31] = airFactor;
  }

  return setResult(scratch, true, 'active', mode, bandPairs, strength);
}
