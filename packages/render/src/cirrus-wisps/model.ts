// Pure CPU fast-skip gates, dual-habitat Option B cylinder window mask, left-handed Arcward
// camera basis, and uniform packing for `?flags=cirrus-wisps`.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  CIRRUS_WISPS_MAX_HDR,
  CIRRUS_WISPS_MIN_SUN_ELEV_RAD,
  CIRRUS_WISPS_UNIFORM_FLOATS,
  CIRRUS_WISPS_VACUUM_DENSITY,
  type CirrusWispsDebugOverride,
  type CirrusWispsMode,
  type CirrusWispsSkipReason,
} from './types.ts';

export interface CirrusWispsPackResult {
  active: boolean;
  reason: CirrusWispsSkipReason;
  mode: CirrusWispsMode | null;
  bandPairs: number;
  sunElevRad: number;
  twilightFactor: number;
  strength: number;
}

export interface CirrusWispsScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: CirrusWispsPackResult;
}

export function createCirrusWispsScratch(): CirrusWispsScratch {
  return {
    light: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      mode: null,
      bandPairs: 0,
      sunElevRad: 0,
      twilightFactor: 0,
      strength: 0,
    },
  };
}

function writeCirrusWispsResult(
  out: CirrusWispsPackResult,
  active: boolean,
  reason: CirrusWispsSkipReason,
  mode: CirrusWispsMode | null,
  bandPairs: number,
  sunElevRad: number,
  twilightFactor: number,
  strength: number,
): CirrusWispsPackResult {
  out.active = active;
  out.reason = reason;
  out.mode = mode;
  out.bandPairs = bandPairs;
  out.sunElevRad = sunElevRad;
  out.twilightFactor = twilightFactor;
  out.strength = strength;
  return out;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepCW(lo: number, hi: number, x: number): number {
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
export function wrapCirrusWispsAbsS(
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

/**
 * Normalizes O'Neill Option B land/window strip pair count across explicit `bands`
 * (even `6 -> 3`, odd `3 -> 3`, capped `<= 12`) and defaulted `generator: 'oneill-banded-v1'` (`-> 3`).
 */
export function cirrusWispsOneillBandPairCount(ring: Readonly<RingSpec>): number {
  if (!isCappedCylinder(ring)) return 0;
  const base = windowBandPairCount(ring);
  if (Number.isFinite(base) && base > 0) {
    return Math.min(12, Math.floor(base));
  }
  const bands = ring.bands;
  if (typeof bands === 'number' && Number.isFinite(bands) && bands >= 2) {
    const pairs = bands >= 4 && bands % 2 === 0 ? bands / 2 : bands;
    return Math.min(12, Math.max(1, Math.floor(pairs)));
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (bands === undefined && gen === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

function mixSeedPhase(seed: bigint): number {
  const mixed = BigInt.asUintN(64, (seed ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n);
  return (Number(mixed & 0xffffffn) / 0x1000000) * Math.PI * 2;
}

/**
 * Pure Option B glass window-strip mask matching `cirrus-wisps.wgsl`'s `cwWindowMask(sNorm, bandPairs)` verbatim:
 * - On Option B (`bandPairs >= 1`, normalizing even `6` & odd `3` bands -> `3L+3W`), returns `> 0`
 *   strictly on transparent glass window strips (`fract(sNorm * bandPairs) in (0.515..0.985)`)
 *   and exact `0.0` across all opaque land strips `[0.0, 0.5]`.
 */
export function cirrusWispsWindowMask(sNorm: number, bandPairs: number): number {
  if (!(bandPairs >= 0.5) || !Number.isFinite(sNorm)) return 0;
  const ph = floorMod(sNorm * bandPairs, 1);
  return smoothstepCW(0.515, 0.565, ph) * (1 - smoothstepCW(0.935, 0.985, ph));
}

/**
 * Pure fast-skip classifier + dual-habitat (Open Ring + O'Neill Option B Window Sky) uniform packer (`out.length >= 36`).
 * - Option A solid cylinders (`ends === 'caps' && bands <= 1`), `wrecked`, airless vacuum (`density <= 0.02`),
 *   deep night (`sunElevRad < -0.14 && daylight < 0.03`), zero viewports, invalid views, and disabled
 *   overrides return `active: false` (`0` GPU draws).
 */
export function packCirrusWispsInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  lightTimeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: CirrusWispsDebugOverride | null,
  scratch: CirrusWispsScratch,
  out: Float32Array,
  cylinderSources: boolean,
): CirrusWispsPackResult {
  if (!ring || typeof ring !== 'object') {
    return writeCirrusWispsResult(scratch.result, false, 'uninitialized', null, 0, 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeCirrusWispsResult(scratch.result, false, 'wrecked', null, 0, 0, 0, 0);
  }

  const capped = isCappedCylinder(ring);
  const bandPairs = capped ? cirrusWispsOneillBandPairCount(ring) : 0;
  if (capped && bandPairs < 1) {
    return writeCirrusWispsResult(scratch.result, false, 'option-a', null, 0, 0, 0, 0);
  }
  const mode: CirrusWispsMode = capped ? 'oneill-option-b' : 'open-ring';

  const density = finiteOr(ring.atmosphere?.density, 1);
  if (density <= CIRRUS_WISPS_VACUUM_DENSITY) {
    return writeCirrusWispsResult(scratch.result, false, 'vacuum', mode, bandPairs, 0, 0, 0);
  }
  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return writeCirrusWispsResult(scratch.result, false, 'zero-viewport', mode, bandPairs, 0, 0, 0);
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
    return writeCirrusWispsResult(scratch.result, false, 'invalid-view', mode, bandPairs, 0, 0, 0);
  }

  const effectiveReducedMotion = override?.reducedMotion ?? reducedMotion;
  const camAbsS = wrapCirrusWispsAbsS(view, ring.circumferenceM);
  const sampleTimeS = effectiveReducedMotion ? 0 : finiteOr(lightTimeS, 0);
  frameLightAtInto(ring, camAbsS, view.u, sampleTimeS, scratch.light, cylinderSources);

  const rawSunX = finiteOr(scratch.light.sunDirLocal[0], 1);
  const rawSunY = finiteOr(scratch.light.sunDirLocal[1], 0);
  const rawSunZ = Math.max(-1, Math.min(1, finiteOr(scratch.light.sunDirLocal[2], 0.35)));
  const computedElevRad = Math.asin(rawSunZ);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? override.sunElevRad
      : computedElevRad;

  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 0));
  const skyLight = clamp01(finiteOr(scratch.light.skyLight, 0));
  const computedDaylight = clamp01(Math.max(sunVis, skyLight * 0.92));
  const daylight =
    override?.daylight !== undefined && Number.isFinite(override.daylight)
      ? clamp01(override.daylight)
      : computedDaylight;

  if (sunElevRad < CIRRUS_WISPS_MIN_SUN_ELEV_RAD && daylight < 0.03) {
    return writeCirrusWispsResult(
      scratch.result,
      false,
      'deep-night',
      mode,
      bandPairs,
      sunElevRad,
      0,
      0,
    );
  }

  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const airFactor = clamp01((density - CIRRUS_WISPS_VACUUM_DENSITY) / 0.98);
  const elevGain = smoothstepCW(CIRRUS_WISPS_MIN_SUN_ELEV_RAD, 0.06, sunElevRad);
  const lightGain = Math.max(elevGain, smoothstepCW(0.02, 0.25, daylight));
  const strength = clamp01(lightGain * (0.45 + 0.55 * airFactor) * strengthScale);

  if (strength <= 1e-4) {
    return writeCirrusWispsResult(
      scratch.result,
      false,
      'disabled',
      mode,
      bandPairs,
      sunElevRad,
      0,
      0,
    );
  }

  // Smooth twilight gold-apricot-rose afterglow factor (`1` when sun is grazing/below horizon, `0` at bright high noon).
  const twilightFactor = clamp01(1 - smoothstepCW(-0.04, 0.28, sunElevRad));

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
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : lightTimeS;
  const rawAnim = effectiveReducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600) * 0.045;
  const animPhase = rawAnim === 0 ? 0 : rawAnim;
  const seedPhase = mixSeedPhase(ring.seed);

  const jetAz =
    override?.jetAzimuthRad !== undefined && Number.isFinite(override.jetAzimuthRad)
      ? override.jetAzimuthRad
      : seedPhase * 0.5 + 0.35;
  const jetCos = Math.cos(jetAz);
  const jetSin = Math.sin(jetAz);

  const sunLen = Math.hypot(rawSunX, rawSunY, rawSunZ);
  const sdx = sunLen > 1e-5 ? rawSunX / sunLen : 1;
  const sdy = sunLen > 1e-5 ? rawSunY / sunLen : 0;
  const sdz = sunLen > 1e-5 ? rawSunZ / sunLen : 0.35;

  let rc = 1;
  let cCyl = 0;
  let u0OverR = 0;
  let halfWOverR = 1;
  let camSNorm = 0;
  if (capped) {
    const safeH = clampSkyBasinHeightM(ring, view.u, view.h);
    const eh = safeH / ring.radiusM;
    rc = 1 - eh;
    cCyl = eh * (2 - eh);
    u0OverR = view.u / ring.radiusM;
    halfWOverR = (0.5 * ring.widthM) / ring.radiusM;
    camSNorm = camAbsS / ring.circumferenceM;
  }

  if (out.length >= CIRRUS_WISPS_UNIFORM_FLOATS) {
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
    // camUp: xyz, isOptionB (1.0 or 0.0)
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = capped ? 1 : 0;
    // sunDir: xyz, twilightFactor
    out[12] = sdx;
    out[13] = sdy;
    out[14] = sdz;
    out[15] = twilightFactor;
    // jet: jetCos, jetSin, animPhase, seedPhase
    out[16] = jetCos;
    out[17] = jetSin;
    out[18] = animPhase;
    out[19] = seedPhase;
    // params: strength, maxHdr, bandPairs, density
    out[20] = strength;
    out[21] = CIRRUS_WISPS_MAX_HDR;
    out[22] = bandPairs;
    out[23] = Math.min(2.0, density);
    // cyl0: rc, cCyl, u0OverR, halfWOverR
    out[24] = rc;
    out[25] = cCyl;
    out[26] = u0OverR;
    out[27] = halfWOverR;
    // cyl1: camSNorm, invWidth, invHeight, reserved
    out[28] = camSNorm;
    out[29] = 1 / widthPx;
    out[30] = 1 / heightPx;
    out[31] = 0;
    // pad
    out[32] = 0;
    out[33] = 0;
    out[34] = 0;
    out[35] = 0;
  }

  return writeCirrusWispsResult(
    scratch.result,
    true,
    'active',
    mode,
    bandPairs,
    sunElevRad,
    twilightFactor,
    strength,
  );
}
