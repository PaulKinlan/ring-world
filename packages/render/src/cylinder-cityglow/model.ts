// Pure CPU fast-skip gates, left-handed Arcward camera basis, and uniform packing for `?flags=cylinder-cityglow`.
import { absS, floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { NEAR_M } from '../frame/camera.ts';
import { clampSkyBasinHeightM, writeSkyCameraUniforms } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  CYLINDER_CITYGLOW_MAX_DAYLIGHT,
  CYLINDER_CITYGLOW_MAX_HDR,
  CYLINDER_CITYGLOW_UNIFORM_FLOATS,
  CYLINDER_CITYGLOW_VACUUM_DENSITY,
  type CylinderCityglowDebugOverride,
  type CylinderCityglowMode,
  type CylinderCityglowSkipReason,
} from './types.ts';

export interface CylinderCityglowScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly skyUniforms: Float32Array;
  readonly result: CylinderCityglowPackResult;
}

export interface CylinderCityglowPackResult {
  active: boolean;
  reason: CylinderCityglowSkipReason;
  mode: CylinderCityglowMode | null;
  bandPairs: number;
  daylight: number;
  strength: number;
}

export function createCylinderCityglowScratch(): CylinderCityglowScratch {
  return {
    light: createLightSample(),
    skyUniforms: new Float32Array(16),
    result: {
      active: false,
      reason: 'uninitialized',
      mode: null,
      bandPairs: 0,
      daylight: 0,
      strength: 0,
    },
  };
}

function writeCylinderCityglowResult(
  dst: CylinderCityglowPackResult,
  active: boolean,
  reason: CylinderCityglowSkipReason,
  mode: CylinderCityglowMode | null,
  bandPairs: number,
  daylight: number,
  strength: number,
): CylinderCityglowPackResult {
  dst.active = active;
  dst.reason = reason;
  dst.mode = mode;
  dst.bandPairs = bandPairs;
  dst.daylight = daylight;
  dst.strength = strength;
  return dst;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepCG(lo: number, hi: number, x: number): number {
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
 * Resolves O'Neill Option B strip pair count (`0` on open rings or explicit Option A `bands < 2`):
 * normalizes explicit `bands >= 2` via `windowBandPairCount(ring)` and defaults omitted or
 * non-finite `bands` on `ends === 'caps'` + trimmed case-insensitive `'oneill-banded-v1'` to `3` (`3L+3W`).
 */
export function cylinderCityglowBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const raw = 'bands' in ring ? ring.bands : undefined;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return windowBandPairCount(ring);
  }
  const gen = 'generator' in ring && typeof ring.generator === 'string' ? ring.generator : '';
  return gen.trim().toLowerCase() === 'oneill-banded-v1' ? 3 : 0;
}

function wrapCityglowAbsS(view: Readonly<ViewState>, circM: number): number {
  const rawAbsS = absS(view);
  if (Number.isFinite(rawAbsS)) return floorMod(rawAbsS, circM);
  const ts0 = Number.isFinite(view.ts0) ? view.ts0 : 0;
  const s = Number.isFinite(view.s) ? view.s : 0;
  const tilesPerCirc = circM / TILE_BASE_M;
  if (Number.isFinite(tilesPerCirc) && tilesPerCirc > 0) {
    return floorMod(floorMod(ts0, tilesPerCirc) * TILE_BASE_M + s, circM);
  }
  return floorMod(s, circM);
}

/**
 * Pure Option B window-strip land mask matching `cylinder-cityglow.wgsl`'s `cgLandMask(sNorm, bandPairs)` verbatim:
 * - On Option A (`bandPairs <= 0`), returns `1.0` across all `360°`.
 * - On Option B (`bandPairs >= 1`, e.g., 3+3 Island Three), returns `> 0` strictly on land strips
 *   (`fract(sNorm * bandPairs) in (0.015..0.485)`) and exact `0.0` across all transparent window strips `[0.5, 1.0)`.
 */
export function cylinderCityglowLandMask(sNorm: number, bandPairs: number): number {
  if (!(bandPairs >= 0.5)) return 1;
  const ph = floorMod(sNorm * bandPairs, 1);
  return smoothstepCG(0.015, 0.065, ph) * (1 - smoothstepCG(0.435, 0.485, ph));
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 32`).
 * - Open rings (`ends !== 'caps'`), airless (`density <= 0.02`), `wrecked`, bright daytime
 *   (`daylight >= 0.45`), and disabled overrides return `active: false` (`0` GPU draws).
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packCylinderCityglowInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: CylinderCityglowDebugOverride | null,
  scratch: CylinderCityglowScratch,
  out: Float32Array,
  cylinderSources: boolean,
): CylinderCityglowPackResult {
  if (!ring || typeof ring !== 'object') {
    return writeCylinderCityglowResult(scratch.result, false, 'uninitialized', null, 0, 0, 0);
  }
  if (!isCappedCylinder(ring)) {
    return writeCylinderCityglowResult(scratch.result, false, 'open-ring', null, 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeCylinderCityglowResult(scratch.result, false, 'wrecked', null, 0, 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= CYLINDER_CITYGLOW_VACUUM_DENSITY) {
    return writeCylinderCityglowResult(scratch.result, false, 'vacuum', null, 0, 0, 0);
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
    return writeCylinderCityglowResult(scratch.result, false, 'invalid-view', null, 0, 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return writeCylinderCityglowResult(scratch.result, false, 'zero-viewport', null, 0, 0, 0);
  }

  const camAbsS = wrapCityglowAbsS(view, ring.circumferenceM);
  const lightTimeS = reducedMotion ? 0 : timeS;
  frameLightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light, cylinderSources);
  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 0));
  const skyLight = clamp01(finiteOr(scratch.light.skyLight, 0));
  const computedDaylight = clamp01(Math.max(sunVis, skyLight * 0.92));
  const daylight =
    override?.daylight !== undefined && Number.isFinite(override.daylight)
      ? clamp01(override.daylight)
      : computedDaylight;

  if (daylight >= CYLINDER_CITYGLOW_MAX_DAYLIGHT) {
    return writeCylinderCityglowResult(scratch.result, false, 'daytime', null, 0, daylight, 0);
  }

  const bandPairs = cylinderCityglowBandPairCount(ring);
  const mode: CylinderCityglowMode = bandPairs >= 1 ? 'option-b' : 'option-a';
  const airFactor = clamp01((density - CYLINDER_CITYGLOW_VACUUM_DENSITY) / 0.85);
  const nightFactor = 1 - smoothstepCG(0.08, CYLINDER_CITYGLOW_MAX_DAYLIGHT, daylight);
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(nightFactor * (0.55 + 0.45 * airFactor) * strengthScale);

  if (strength <= 1e-4) {
    return writeCylinderCityglowResult(
      scratch.result,
      false,
      'disabled',
      mode,
      bandPairs,
      daylight,
      0,
    );
  }

  const safeH = clampSkyBasinHeightM(ring, view.u, view.h);
  const sky = scratch.skyUniforms;
  writeSkyCameraUniforms(ring, view.ts0, view.s, view.u, safeH, lightTimeS, 0, sky, 0);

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

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const seedPhase = mixSeedPhase(ring.seed);

  if (out.length >= CYLINDER_CITYGLOW_UNIFORM_FLOATS) {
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
    out[12] = sky[2] ?? 1;
    out[13] = sky[3] ?? 0;
    out[14] = sky[6] ?? 0;
    out[15] = sky[4] ?? 0;
    // cyl1: rOverHalfW, camSNorm, bandPairs, strength
    out[16] = sky[5] ?? 0;
    out[17] = sky[0] ?? 0;
    out[18] = bandPairs;
    out[19] = strength;
    // cityCol: warm amber-gold settlement airglow RGB, maxHdr (0.24)
    out[20] = 0.98;
    out[21] = 0.62;
    out[22] = 0.22;
    out[23] = CYLINDER_CITYGLOW_MAX_HDR;
    // beaconCol: cool-cyan docking beacon RGB, airFactor
    out[24] = 0.28;
    out[25] = 0.88;
    out[26] = 1.0;
    out[27] = airFactor;
    // anim0: animTimeS (0 when reducedMotion), seedPhase, reducedMotionFlag, daylight
    out[28] = animTimeS;
    out[29] = seedPhase;
    out[30] = reducedMotion ? 1 : 0;
    out[31] = daylight;
  }

  return writeCylinderCityglowResult(
    scratch.result,
    true,
    'active',
    mode,
    bandPairs,
    daylight,
    strength,
  );
}
