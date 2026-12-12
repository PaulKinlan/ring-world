// Pure CPU fast-skip gates, conservative end-cap frustum visibility check, left-handed Arcward
// camera basis, and uniform packing for `?flags=endcap-veil`.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { NEAR_M } from '../frame/camera.ts';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  ENDCAP_VEIL_MAX_HDR,
  ENDCAP_VEIL_MIN_DAYLIGHT,
  ENDCAP_VEIL_UNIFORM_FLOATS,
  ENDCAP_VEIL_VACUUM_DENSITY,
  type EndcapVeilDebugOverride,
  type EndcapVeilMode,
  type EndcapVeilSkipReason,
} from './types.ts';

export interface EndcapVeilScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: EndcapVeilPackResult;
}

export interface EndcapVeilPackResult {
  active: boolean;
  reason: EndcapVeilSkipReason;
  mode: EndcapVeilMode | null;
  bandPairs: number;
  daylight: number;
  strength: number;
}

export function createEndcapVeilScratch(): EndcapVeilScratch {
  return {
    light: createLightSample(),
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

function writeEndcapVeilOut(
  target: EndcapVeilPackResult | undefined,
  active: boolean,
  reason: EndcapVeilSkipReason,
  mode: EndcapVeilMode | null,
  bandPairs: number,
  daylight: number,
  strength: number,
): EndcapVeilPackResult {
  if (!target) {
    return { active, reason, mode, bandPairs, daylight, strength };
  }
  target.active = active;
  target.reason = reason;
  target.mode = mode;
  target.bandPairs = bandPairs;
  target.daylight = daylight;
  target.strength = strength;
  return target;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepEV(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return cond === 'wrecked';
}

function mixSeedPhase(seed: unknown): number {
  if (typeof seed !== 'bigint') return 0;
  const mixed = BigInt.asUintN(64, (seed ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n);
  return (Number(mixed & 0xffffffn) / 0x1000000) * Math.PI * 2;
}

/**
 * Normalizes O'Neill cylinder band-pair count for `?flags=endcap-veil`:
 * - Open rings (`ends !== 'caps'`) -> `0`.
 * - Explicit finite `bands < 2` -> `0` (Option A continuous land).
 * - Explicit finite `bands >= 2` -> `windowBandPairCount(ring)` (even `6` & odd `3` -> `3` pairs).
 * - Omitted or non-finite `bands` on `'oneill-banded-v1'` -> `3` pairs (defaulted Option B).
 */
export function endcapVeilBandPairCount(ring: RingSpec | null | undefined): number {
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
function wrapEndcapAbsS(view: Readonly<ViewState>, circM: number): number {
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
 * Conservative bounding-sphere cone visibility test for closed cylinder end-cap discs (`y = ±halfWOverR`, `r <= 1`).
 * Returns `true` if EITHER end-cap disc can possibly intersect the camera view frustum; returns `false`
 * ONLY when mathematically guaranteed that no frustum ray can reach either end-cap disc (zero false culls).
 */
export function isAnyEndcapInFrustum(
  fx: number,
  fy: number,
  fz: number,
  tanHalfX: number,
  tanHalfY: number,
  rc: number,
  u0OverR: number,
  halfWOverR: number,
): boolean {
  if (
    !Number.isFinite(fx) ||
    !Number.isFinite(fy) ||
    !Number.isFinite(fz) ||
    !Number.isFinite(tanHalfX) ||
    !Number.isFinite(tanHalfY) ||
    !Number.isFinite(rc) ||
    !Number.isFinite(u0OverR) ||
    !Number.isFinite(halfWOverR) ||
    !(halfWOverR > 0)
  ) {
    return false;
  }
  const frustumHalfDiag = Math.atan(Math.hypot(tanHalfX, tanHalfY));
  const safetyRad = 0.02;

  for (const sideSign of [-1, 1] as const) {
    // End-cap disc center relative to camera `(0, u0OverR, -rc)` in units of R:
    // center = `(0, sideSign * halfWOverR - u0OverR, +rc)` with bounding radius `1.0`.
    const cy = sideSign * halfWOverR - u0OverR;
    const cz = rc;
    const dist = Math.hypot(cy, cz);
    if (dist <= 1.001) return true;
    const invDist = 1 / dist;
    const dot = Math.max(-1, Math.min(1, (fy * cy + fz * cz) * invDist));
    const angleToCenter = Math.acos(dot);
    const halfCapAngle = Math.asin(Math.min(1, invDist));
    if (angleToCenter <= frustumHalfDiag + halfCapAngle + safetyRad) {
      return true;
    }
  }
  return false;
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 32`).
 * - Open Ringworlds (`ends !== 'caps'`), airless vacuum (`density <= 0.02`), `wrecked`, deep night
 *   (`daylight <= 0.02`), cameras looking strictly away from both end-caps (`away-from-endcap`),
 *   invalid views, zero viewports, and disabled overrides return `active: false` (`0` GPU draws).
 * - Works on BOTH Option A (`bands <= 1`) and Option B (`bands >= 2`, even `6` or odd `3`) cylinders.
 */
export function packEndcapVeilInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: EndcapVeilDebugOverride | null,
  scratch: EndcapVeilScratch,
  out: Float32Array,
  cylinderSources: boolean,
  resultOut?: EndcapVeilPackResult,
): EndcapVeilPackResult {
  if (!ring || typeof ring !== 'object') {
    return writeEndcapVeilOut(resultOut, false, 'uninitialized', null, 0, 0, 0);
  }
  if (!isCappedCylinder(ring)) {
    return writeEndcapVeilOut(resultOut, false, 'open-ring', null, 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeEndcapVeilOut(resultOut, false, 'wrecked', null, 0, 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 1);
  if (density <= ENDCAP_VEIL_VACUUM_DENSITY) {
    return writeEndcapVeilOut(resultOut, false, 'vacuum', null, 0, 0, 0);
  }
  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return writeEndcapVeilOut(resultOut, false, 'zero-viewport', null, 0, 0, 0);
  }
  if (
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(view.fovRad) ||
    !(ring.radiusM > 0) ||
    !(ring.widthM > 0) ||
    !(ring.circumferenceM > 0)
  ) {
    return writeEndcapVeilOut(resultOut, false, 'invalid-view', null, 0, 0, 0);
  }

  const bandPairs = endcapVeilBandPairCount(ring);
  const mode: EndcapVeilMode = bandPairs >= 1 ? 'option-b' : 'option-a';

  const safeTimeS = finiteOr(timeS, 0);
  const camAbsS = wrapEndcapAbsS(view, ring.circumferenceM);
  frameLightAtInto(ring, camAbsS, view.u, safeTimeS, scratch.light, cylinderSources);
  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 0));
  const skyLight = clamp01(finiteOr(scratch.light.skyLight, 0));
  const computedDaylight = clamp01(Math.max(sunVis, skyLight * 0.92));
  const daylight =
    override?.daylight !== undefined && Number.isFinite(override.daylight)
      ? clamp01(override.daylight)
      : computedDaylight;

  if (daylight <= ENDCAP_VEIL_MIN_DAYLIGHT) {
    return writeEndcapVeilOut(resultOut, false, 'night', mode, bandPairs, daylight, 0);
  }

  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const airFactor = clamp01((density - ENDCAP_VEIL_VACUUM_DENSITY) / 0.98);
  const daylightGain = smoothstepEV(ENDCAP_VEIL_MIN_DAYLIGHT, 0.32, daylight);
  const strength = clamp01(daylightGain * (0.45 + 0.55 * airFactor) * strengthScale);

  if (strength <= 1e-4) {
    return writeEndcapVeilOut(resultOut, false, 'disabled', mode, bandPairs, daylight, 0);
  }

  const safeH = clampSkyBasinHeightM(ring, view.u, view.h);
  const R = ring.radiusM;
  const halfW = 0.5 * ring.widthM;
  const safeU = finiteOr(view.u, 0);
  const eh = finiteOr(safeH, 0) / R;
  const rc = 1 - eh;
  const cCyl = eh * (2 - eh);
  const halfWOverR = halfW / R;
  const u0Norm = safeU / halfW;
  const u0OverR = safeU / R;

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

  if (!isAnyEndcapInFrustum(fx, fy, fz, tanHalfX, tanHalfY, rc, u0OverR, halfWOverR)) {
    return writeEndcapVeilOut(resultOut, false, 'away-from-endcap', mode, bandPairs, daylight, 0);
  }

  const sunX = finiteOr(scratch.light.sunDirLocal[0], 0);
  const sunZ = finiteOr(scratch.light.sunDirLocal[2], 1);
  const sunCapLen = Math.hypot(sunX, sunZ);
  const sunCapX = sunCapLen > 1e-5 ? sunX / sunCapLen : 0;
  const sunCapZ = sunCapLen > 1e-5 ? sunZ / sunCapLen : 1;
  const sunElevSin = Math.max(-1, Math.min(1, sunZ));

  // Warm golden-hour shift when daylight is intermediate (dawn/dusk) or sun is low.
  const goldenFactor = clamp01(
    Math.max(1 - smoothstepEV(0.18, 0.72, daylight), 1 - smoothstepEV(0.12, 0.55, sunElevSin)),
  );

  const effectiveReducedMotion = override?.reducedMotion ?? reducedMotion;
  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : safeTimeS;
  const animPhase = effectiveReducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600) * 0.45;
  const seedPhase = mixSeedPhase(ring.seed);
  // Subtle boost to the axial-hub sunlight halo on Option B solar-mirrored cylinders while staying
  // luminous on Option A linear/axial light cylinders as well.
  const hubHaloGain = mode === 'option-b' ? 1.0 : 0.88;

  if (out.length >= ENDCAP_VEIL_UNIFORM_FLOATS) {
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
    // cyl1: radiusM, atmoDensity, daylight, goldenFactor
    out[16] = ring.radiusM;
    out[17] = Math.min(2.0, Math.max(0.05, density));
    out[18] = daylight;
    out[19] = goldenFactor;
    // sunDir: sunCapX, sunCapZ, sunElevSin, strength
    out[20] = sunCapX;
    out[21] = sunCapZ;
    out[22] = sunElevSin;
    out[23] = strength;
    // params: animPhase, seedPhase, maxHdr, bandPairs
    out[24] = animPhase;
    out[25] = seedPhase;
    out[26] = ENDCAP_VEIL_MAX_HDR;
    out[27] = bandPairs;
    // screen: invWidth, invHeight, hubHaloGain, reserved
    out[28] = 1 / widthPx;
    out[29] = 1 / heightPx;
    out[30] = hubHaloGain;
    out[31] = 0;
  }

  return writeEndcapVeilOut(resultOut, true, 'active', mode, bandPairs, daylight, strength);
}
