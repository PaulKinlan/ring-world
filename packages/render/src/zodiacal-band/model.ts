// Pure CPU fast-skip gates, left-handed Arcward camera basis, orthonormal ecliptic basis, and uniform packing.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  ZODIACAL_BAND_MAX_HDR,
  ZODIACAL_BAND_MAX_SUN_ELEV_RAD,
  ZODIACAL_BAND_UNIFORM_FLOATS,
  type ZodiacalBandDebugOverride,
  type ZodiacalBandSkipReason,
} from './types.ts';

export interface ZodiacalBandPackResult {
  active: boolean;
  reason: ZodiacalBandSkipReason;
  sunElevRad: number;
  sunAzRad: number;
  strength: number;
}

export interface ZodiacalBandScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: ZodiacalBandPackResult;
}

export function createZodiacalBandScratch(): ZodiacalBandScratch {
  return {
    light: createLightSample(),
    result: { active: false, reason: 'uninitialized', sunElevRad: 0, sunAzRad: 0, strength: 0 },
  };
}

function writeZodiacalResult(
  scratch: ZodiacalBandScratch,
  active: boolean,
  reason: ZodiacalBandSkipReason,
  sunElevRad: number,
  sunAzRad: number,
  strength: number,
): ZodiacalBandPackResult {
  const r = scratch.result;
  r.active = active;
  r.reason = reason;
  r.sunElevRad = sunElevRad;
  r.sunAzRad = sunAzRad;
  r.strength = strength;
  return r;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepZB(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function unzero(n: number): number {
  return n === 0 ? 0 : n;
}

function mulModFinite(a: number, b: number, mod: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(mod) || !(mod > 0)) return 0;
  const aInt = Math.trunc(a);
  const aFrac = a - aInt;
  let intPart = 0;
  if (aInt !== 0) {
    if (
      Math.abs(aInt) <= 1e15 &&
      Number.isSafeInteger(b) &&
      Math.abs(aInt * b) <= Number.MAX_SAFE_INTEGER
    ) {
      intPart = floorMod(aInt * b, mod);
    } else {
      const sign = aInt < 0 ? -1 : 1;
      let rem = Math.abs(aInt);
      let term = floorMod(b, mod);
      let acc = 0;
      while (rem > 0) {
        const half = Math.floor(rem * 0.5);
        if (rem - half * 2 >= 1) {
          acc = floorMod(acc + term, mod);
        }
        term = floorMod(term + term, mod);
        rem = half;
      }
      intPart = sign < 0 ? floorMod(-acc, mod) : acc;
    }
  }
  const fracPart = aFrac !== 0 ? floorMod(aFrac * b, mod) : 0;
  return unzero(floorMod(intPart + fracPart, mod));
}

/**
 * Overflow-safe wrap of `ts0 * TILE_BASE_M + s` into `[0, circM)` (finite even at `ts0 = 1e305`,
 * normalizes `-0 -> 0`).
 */
export function wrapZodiacalBandAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>> | null | undefined,
  circM: number,
): number {
  if (!pos || !Number.isFinite(circM) || !(circM > 0)) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const tsPart = mulModFinite(ts0, TILE_BASE_M, circM);
  const sPart = floorMod(s, circM);
  return unzero(floorMod(tsPart + sPart, circM));
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return typeof cond === 'string' && cond.trim().toLowerCase() === 'wrecked';
}

function ringSeedBigInt(seed: unknown): bigint {
  if (typeof seed === 'bigint') return seed;
  if (typeof seed === 'number' && Number.isFinite(seed)) return BigInt(Math.trunc(seed));
  return 0n;
}

function mixSeedPhase(seed: unknown): number {
  const mixed = BigInt.asUintN(
    64,
    (ringSeedBigInt(seed) ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n,
  );
  return (Number(mixed & 0xffffffn) / 0x1000000) * Math.PI * 2;
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & orthonormal ecliptic basis packer (`out.length >= 28`).
 * - Works on both atmospheric AND airless/vacuum open rings (dimmed subtly by dense atmospheric haze).
 * - Closed O'Neill cylinders (`ends === 'caps'`), `wrecked`, daylight (`sunElev > 0.04 rad`),
 *   and disabled overrides return `active: false` (`0` GPU draws).
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packZodiacalBandInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: ZodiacalBandDebugOverride | null,
  scratch: ZodiacalBandScratch,
  out: Float32Array,
  cylinderSources: boolean,
): ZodiacalBandPackResult {
  if (!ring || typeof ring !== 'object') {
    return writeZodiacalResult(scratch, false, 'uninitialized', 0, 0, 0);
  }
  if (isCappedCylinder(ring)) {
    return writeZodiacalResult(scratch, false, 'cylinder', 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeZodiacalResult(scratch, false, 'wrecked', 0, 0, 0);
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
    return writeZodiacalResult(scratch, false, 'invalid-view', 0, 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return writeZodiacalResult(scratch, false, 'zero-viewport', 0, 0, 0);
  }

  const camAbsS = wrapZodiacalBandAbsS(view, ring.circumferenceM);
  frameLightAtInto(ring, camAbsS, view.u, timeS, scratch.light, cylinderSources);
  const sdx = finiteOr(scratch.light.sunDirLocal[0], 1);
  const sdy = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sdz = finiteOr(scratch.light.sunDirLocal[2], 0);
  const sLen = Math.hypot(sdx, sdy, sdz);
  const rawNsx = sLen > 1e-6 ? sdx / sLen : 1;
  const rawNsy = sLen > 1e-6 ? sdy / sLen : 0;
  const rawNsz = sLen > 1e-6 ? Math.max(-1, Math.min(1, sdz / sLen)) : 0;
  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 1));

  // Shadow-square eclipse totality darkens the sky cleanly so the zodiacal dust band emerges.
  const rawSunElev = Math.asin(rawNsz);
  const computedSunElev = sunVis <= 0.05 && rawSunElev > 0 ? -0.22 : rawSunElev;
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

  if (sunElevRad > ZODIACAL_BAND_MAX_SUN_ELEV_RAD) {
    return writeZodiacalResult(scratch, false, 'daylight', sunElevRad, sunAzRad, 0);
  }

  // Atmospheric clarity: crispest on airless/clear worlds (1.0), subtly softened by dense overcast haze (0.72..1.0).
  const density = Math.max(0, finiteOr(ring.atmosphere?.density, 0));
  const atmosClarity = 1 - 0.28 * clamp01(density / 2.0);
  const darkGate = 1 - smoothstepZB(-0.14, ZODIACAL_BAND_MAX_SUN_ELEV_RAD, sunElevRad);
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(darkGate * atmosClarity * strengthScale);

  if (strength <= 1e-4) {
    return writeZodiacalResult(scratch, false, 'disabled', sunElevRad, sunAzRad, 0);
  }

  // Orthonormal ecliptic basis (sunDir, eclipticRight, eclipticPole):
  // sunDir = (cos(se)*cos(az), cos(se)*sin(az), sin(se))
  // hRight = (-sin(az), cos(az), 0)
  // hUp    = (-sin(se)*cos(az), -sin(se)*sin(az), cos(se))
  const cosSe = Math.cos(sunElevRad);
  const sinSe = Math.sin(sunElevRad);
  const cosAz = Math.cos(sunAzRad);
  const sinAz = Math.sin(sunAzRad);
  const sx = cosSe * cosAz;
  const sy = cosSe * sinAz;
  const sz = sinSe;

  const hrx = -sinAz;
  const hry = cosAz;
  const hrz = 0;
  const hux = -sinSe * cosAz;
  const huy = -sinSe * sinAz;
  const huz = cosSe;

  const orbitTilt = ring.light?.kind === 'orbital' ? finiteOr(ring.light.orbit?.tiltRad, 0) : 0;
  const defaultRoll = Math.abs(orbitTilt) >= 0.15 ? orbitTilt : 0.42;
  const eclipticRoll =
    override?.eclipticTiltRad !== undefined && Number.isFinite(override.eclipticTiltRad)
      ? override.eclipticTiltRad
      : defaultRoll;
  const cr = Math.cos(eclipticRoll);
  const sr = Math.sin(eclipticRoll);

  // eclipticRight runs along the tilted ecliptic plane perpendicular to sunDir;
  // eclipticPole is the exact unit normal to the ecliptic plane.
  const erx = cr * hux + sr * hrx;
  const ery = cr * huy + sr * hry;
  const erz = cr * huz + sr * hrz;
  const epx = -sr * hux + cr * hrx;
  const epy = -sr * huy + cr * hry;
  const epz = -sr * huz + cr * hrz;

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

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : unzero(floorMod(rawAnimTimeS, 3_600));
  const seedPhase = mixSeedPhase(ring.seed);

  if (out.length >= ZODIACAL_BAND_UNIFORM_FLOATS) {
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
    // camUp: xyz, maxHdr (0.18)
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = ZODIACAL_BAND_MAX_HDR;
    // sunDir: xyz (unit solar direction), strength
    out[12] = sx;
    out[13] = sy;
    out[14] = sz;
    out[15] = strength;
    // eclipticRight: xyz, animTimeS (0 when reducedMotion)
    out[16] = erx;
    out[17] = ery;
    out[18] = erz;
    out[19] = animTimeS;
    // eclipticPole: xyz, seedPhase
    out[20] = epx;
    out[21] = epy;
    out[22] = epz;
    out[23] = seedPhase;
    // params0: sunElevRad, atmosClarity, reducedMotionFlag, reserved
    out[24] = sunElevRad;
    out[25] = atmosClarity;
    out[26] = reducedMotion ? 1 : 0;
    out[27] = 0;
  }

  return writeZodiacalResult(scratch, true, 'active', sunElevRad, sunAzRad, strength);
}
