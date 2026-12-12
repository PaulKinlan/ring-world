// Pure CPU fast-skip gates, dual-habitat Option B cylinder window mask, orthonormal galactic plane
// basis, left-handed Arcward camera basis, and uniform packing for `?flags=galactic-rift`.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  GALACTIC_RIFT_ECLIPSE_SUN_VIS,
  GALACTIC_RIFT_MAX_DAYLIGHT,
  GALACTIC_RIFT_MAX_HDR,
  GALACTIC_RIFT_NIGHT_SUN_ELEV_RAD,
  GALACTIC_RIFT_UNIFORM_FLOATS,
  type GalacticRiftDebugOverride,
  type GalacticRiftMode,
  type GalacticRiftSkipReason,
} from './types.ts';

export interface GalacticRiftPackResult {
  readonly active: boolean;
  readonly reason: GalacticRiftSkipReason;
  readonly mode: GalacticRiftMode | null;
  readonly bandPairs: number;
  readonly daylight: number;
  readonly atmoClarity: number;
  readonly strength: number;
}

export interface MutableGalacticRiftPackResult {
  active: boolean;
  reason: GalacticRiftSkipReason;
  mode: GalacticRiftMode | null;
  bandPairs: number;
  daylight: number;
  atmoClarity: number;
  strength: number;
}

export interface GalacticRiftScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: MutableGalacticRiftPackResult;
}

export function createGalacticRiftScratch(): GalacticRiftScratch {
  return {
    light: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      mode: null,
      bandPairs: 0,
      daylight: 0,
      atmoClarity: 0,
      strength: 0,
    },
  };
}

function writeGalacticRiftResult(
  out: MutableGalacticRiftPackResult,
  active: boolean,
  reason: GalacticRiftSkipReason,
  mode: GalacticRiftMode | null,
  bandPairs: number,
  daylight: number,
  atmoClarity: number,
  strength: number,
): GalacticRiftPackResult {
  out.active = active;
  out.reason = reason;
  out.mode = mode;
  out.bandPairs = bandPairs;
  out.daylight = daylight;
  out.atmoClarity = atmoClarity;
  out.strength = strength;
  return out;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepGR(lo: number, hi: number, x: number): number {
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
export function wrapGalacticRiftAbsS(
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
export function galacticRiftOneillBandPairCount(ring: Readonly<RingSpec>): number {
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
 * Pure Option B glass window-strip mask matching `galactic-rift.wgsl`'s `grWindowMask(sNorm, bandPairs)` verbatim:
 * - On Option B (`bandPairs >= 1`, e.g., 3+3 Island Three), returns `> 0` strictly on transparent glass window
 *   strips (`fract(sNorm * bandPairs) in (0.515..0.985)`) and exact `0.0` across all opaque land strips `[0.0, 0.5]`.
 */
export function galacticRiftWindowMask(sNorm: number, bandPairs: number): number {
  if (!(bandPairs >= 0.5) || !Number.isFinite(sNorm)) return 0;
  const ph = floorMod(sNorm * bandPairs, 1);
  return smoothstepGR(0.515, 0.565, ph) * (1 - smoothstepGR(0.935, 0.985, ph));
}

/**
 * Pure fast-skip classifier + dual-habitat (Open Ring + O'Neill Option B Window Sky) uniform packer (`out.length >= 40`).
 * - Option A solid cylinders (`ends === 'caps' && bands <= 1`), `wrecked`, bright daytime skies,
 *   zero viewports, invalid views, and disabled overrides return `active: false` (`0` GPU draws).
 * - Crispest on airless/thin-air worlds (`density <= 0.02` -> full `1.0` clarity), softly attenuated
 *   by dense atmosphere.
 */
export function packGalacticRiftInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: GalacticRiftDebugOverride | null,
  scratch: GalacticRiftScratch,
  out: Float32Array,
  cylinderSources: boolean,
  resultOut: MutableGalacticRiftPackResult = scratch.result,
): GalacticRiftPackResult {
  if (!ring || typeof ring !== 'object') {
    return writeGalacticRiftResult(resultOut, false, 'uninitialized', null, 0, 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeGalacticRiftResult(resultOut, false, 'wrecked', null, 0, 0, 0, 0);
  }

  const capped = isCappedCylinder(ring);
  const bandPairs = capped ? galacticRiftOneillBandPairCount(ring) : 0;
  if (capped && bandPairs < 1) {
    return writeGalacticRiftResult(resultOut, false, 'option-a', null, 0, 0, 0, 0);
  }
  const mode: GalacticRiftMode = capped ? 'oneill-option-b' : 'open-ring';

  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return writeGalacticRiftResult(resultOut, false, 'zero-viewport', mode, bandPairs, 0, 0, 0);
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
    return writeGalacticRiftResult(resultOut, false, 'invalid-view', mode, bandPairs, 0, 0, 0);
  }

  const effectiveReducedMotion = override?.reducedMotion ?? reducedMotion;
  const camAbsS = wrapGalacticRiftAbsS(view, ring.circumferenceM);
  const sampleTimeS = effectiveReducedMotion ? 0 : finiteOr(timeS, 0);
  frameLightAtInto(ring, camAbsS, view.u, sampleTimeS, scratch.light, cylinderSources);

  const rawSunZ = Math.max(-1, Math.min(1, finiteOr(scratch.light.sunDirLocal[2], 0)));
  const computedElevRad = Math.asin(rawSunZ);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? override.sunElevRad
      : computedElevRad;
  const sunVis =
    override?.sunVisible !== undefined && Number.isFinite(override.sunVisible)
      ? clamp01(override.sunVisible)
      : clamp01(finiteOr(scratch.light.sunVisible, 0));
  const skyLight = clamp01(finiteOr(scratch.light.skyLight, 0));
  const computedDaylight = clamp01(Math.max(sunVis, skyLight * 0.92));
  const daylight =
    override?.daylight !== undefined && Number.isFinite(override.daylight)
      ? clamp01(override.daylight)
      : computedDaylight;

  // Nocturnal or shadow-square eclipse gate:
  // Active when sun is below horizon (`sunElevRad < -0.02`) OR eclipsed (`sunVisible <= 0.05`) AND daylight is low.
  const isNightOrEclipse =
    sunElevRad < GALACTIC_RIFT_NIGHT_SUN_ELEV_RAD || sunVis <= GALACTIC_RIFT_ECLIPSE_SUN_VIS;
  if (!isNightOrEclipse || daylight >= GALACTIC_RIFT_MAX_DAYLIGHT) {
    return writeGalacticRiftResult(resultOut, false, 'daylight', mode, bandPairs, daylight, 0, 0);
  }

  // Crispest on airless/thin-air worlds (`density <= 0.02` -> 1.0 clarity), softly attenuated by dense atmosphere.
  const density = Math.max(0, finiteOr(ring.atmosphere?.density, 1));
  const atmoClarity = clamp01(1 - 0.36 * Math.min(1.5, density));
  const darknessFactor = 1 - smoothstepGR(0.04, GALACTIC_RIFT_MAX_DAYLIGHT, daylight);
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(darknessFactor * atmoClarity * strengthScale);

  if (strength <= 1e-4) {
    return writeGalacticRiftResult(
      resultOut,
      false,
      'disabled',
      mode,
      bandPairs,
      daylight,
      atmoClarity,
      0,
    );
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

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const rawAnim = effectiveReducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600) * 0.015;
  const animPhase = rawAnim === 0 ? 0 : rawAnim;
  const seedPhase = mixSeedPhase(ring.seed);

  // Orthonormal tilted galactic plane frame `(galFwd, galRight, galPole)`:
  const nodeAz =
    override?.nodeAzimuthRad !== undefined && Number.isFinite(override.nodeAzimuthRad)
      ? override.nodeAzimuthRad + animPhase
      : seedPhase + animPhase;
  const tiltRad =
    override?.planeTiltRad !== undefined && Number.isFinite(override.planeTiltRad)
      ? override.planeTiltRad
      : 1.15;
  const cn = Math.cos(nodeAz);
  const sn = Math.sin(nodeAz);
  const ct = Math.cos(tiltRad);
  const st = Math.sin(tiltRad);
  const px = -sn;
  const py = cn;

  // galFwd lies along the ascending node; galRight arches up at inclination `tiltRad`; galPole is normal to the plane.
  const gfX = cn;
  const gfY = sn;
  const gfZ = 0;
  const grX = px * ct;
  const grY = py * ct;
  const grZ = st;
  const gpX = -px * st;
  const gpY = -py * st;
  const gpZ = ct;

  // Cylinder setup (used when `mode === 'oneill-option-b'`, zeroed on open rings).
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

  if (out.length >= GALACTIC_RIFT_UNIFORM_FLOATS) {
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
    // camUp: xyz, isOptionB (1.0 for Option B cylinder, 0.0 for open ring)
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = capped ? 1 : 0;
    // galFwd: xyz, bandPairs
    out[12] = gfX;
    out[13] = gfY;
    out[14] = gfZ;
    out[15] = bandPairs;
    // galRight: xyz, strength
    out[16] = grX;
    out[17] = grY;
    out[18] = grZ;
    out[19] = strength;
    // galPole: xyz, atmoClarity
    out[20] = gpX;
    out[21] = gpY;
    out[22] = gpZ;
    out[23] = atmoClarity;
    // cyl0: rc, cCyl, u0OverR, halfWOverR
    out[24] = rc;
    out[25] = cCyl;
    out[26] = u0OverR;
    out[27] = halfWOverR;
    // cyl1: camSNorm, density, seedPhase, maxHdr
    out[28] = camSNorm;
    out[29] = Math.min(2.0, density);
    out[30] = seedPhase;
    out[31] = GALACTIC_RIFT_MAX_HDR;
    // extra: animPhase, invWidth, invHeight, reserved
    out[32] = animPhase;
    out[33] = 1 / widthPx;
    out[34] = 1 / heightPx;
    out[35] = 0;
    // pad: reserved
    out[36] = 0;
    out[37] = 0;
    out[38] = 0;
    out[39] = 0;
  }

  return writeGalacticRiftResult(
    resultOut,
    true,
    'active',
    mode,
    bandPairs,
    daylight,
    atmoClarity,
    strength,
  );
}
