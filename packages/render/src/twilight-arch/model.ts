// Pure CPU regime weights, left-handed camera basis, fast-skip gates, and uniform packing
// for Belt of Venus Antitwilight Arch & Zodiacal Light (`?flags=twilight-arch`).
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  TWILIGHT_ARCH_MAX_HDR,
  TWILIGHT_ARCH_MAX_SUN_ELEV_RAD,
  TWILIGHT_ARCH_UNIFORM_FLOATS,
  TWILIGHT_ARCH_VACUUM_DENSITY,
  type TwilightArchDebugOverride,
  type TwilightArchRegime,
  type TwilightArchSkipReason,
} from './types.ts';

export interface TwilightArchPackResult {
  active: boolean;
  reason: TwilightArchSkipReason;
  regime: TwilightArchRegime | null;
  sunElevRad: number;
  twilightWeight: number;
  zodiacalWeight: number;
}

export interface TwilightArchScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: TwilightArchPackResult;
}

export function createTwilightArchScratch(): TwilightArchScratch {
  return {
    light: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      regime: null,
      sunElevRad: 0,
      twilightWeight: 0,
      zodiacalWeight: 0,
    },
  };
}

function writePackResult(
  target: TwilightArchPackResult,
  active: boolean,
  reason: TwilightArchSkipReason,
  regime: TwilightArchRegime | null,
  sunElevRad: number,
  twilightWeight: number,
  zodiacalWeight: number,
): TwilightArchPackResult {
  target.active = active;
  target.reason = reason;
  target.regime = regime;
  target.sunElevRad = sunElevRad;
  target.twilightWeight = twilightWeight;
  target.zodiacalWeight = zodiacalWeight;
  return target;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepTA(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return cond === 'wrecked';
}

function mixSeed01(seed: bigint, salt: bigint): number {
  const mixed = BigInt.asUintN(64, (seed ^ salt) * 0xbf58476d1ce4e5b9n);
  return Number(mixed & 0xffffffn) / 0x1000000;
}

/**
 * Overflow-safe wrapped circumferential camera coordinate `s` on `[0, circumferenceM)`.
 * Avoids `ts0 * TILE_BASE_M` float overflow even at extreme `ts0 = 1e305`.
 */
export function wrapTwilightArchAbsS(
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
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 28`).
 * - Closed O'Neill cylinders (`ends === 'caps'`), airless (`density <= 0.02`), `wrecked`, and bright
 *   midday (`sunElev > 0.14 rad`) return `active: false` so `TwilightArchPass` issues `0` GPU draws.
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packTwilightArchInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: TwilightArchDebugOverride | null,
  scratch: TwilightArchScratch,
  out: Float32Array,
  cylinderSources: boolean,
): TwilightArchPackResult {
  const res = scratch.result;
  if (!ring || typeof ring !== 'object') {
    return writePackResult(res, false, 'uninitialized', null, 0, 0, 0);
  }
  if (isCappedCylinder(ring)) {
    return writePackResult(res, false, 'cylinder', null, 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writePackResult(res, false, 'wrecked', null, 0, 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= TWILIGHT_ARCH_VACUUM_DENSITY) {
    return writePackResult(res, false, 'vacuum', null, 0, 0, 0);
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
    return writePackResult(res, false, 'invalid-view', null, 0, 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return writePackResult(res, false, 'zero-viewport', null, 0, 0, 0);
  }

  const camAbsS = wrapTwilightArchAbsS(view, ring.circumferenceM);
  const lightTimeS = reducedMotion ? 0 : timeS;
  frameLightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light, cylinderSources);
  const sdx = finiteOr(scratch.light.sunDirLocal[0], 0);
  const sdy = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sdz = finiteOr(scratch.light.sunDirLocal[2], 1);
  const sLen = Math.hypot(sdx, sdy, sdz);
  const nsdx = sLen > 1e-6 ? sdx / sLen : 0;
  const nsdy = sLen > 1e-6 ? sdy / sLen : 0;
  const nsdz = sLen > 1e-6 ? Math.max(-1, Math.min(1, sdz / sLen)) : 1;

  const computedSunElev = Math.asin(nsdz);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, override.sunElevRad))
      : computedSunElev;

  if (sunElevRad > TWILIGHT_ARCH_MAX_SUN_ELEV_RAD) {
    return writePackResult(res, false, 'daylight', null, sunElevRad, 0, 0);
  }

  const airFactor = clamp01((density - TWILIGHT_ARCH_VACUUM_DENSITY) / 0.85);
  // Dawn/dusk Belt of Venus + Antitwilight Arch bell across [-0.14, +0.14] rad.
  const rawTwilight =
    smoothstepTA(-0.14, -0.025, sunElevRad) * (1 - smoothstepTA(0.025, 0.14, sunElevRad));
  // Deep night / archlight pearlescent Zodiacal Light & Gegenschein below -0.10 rad.
  const rawZodiacal = smoothstepTA(-0.1, -0.22, sunElevRad);

  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const twilightWeight = clamp01(rawTwilight * (0.45 + 0.55 * airFactor) * strengthScale);
  const zodiacalWeight = clamp01(rawZodiacal * strengthScale);

  if (twilightWeight <= 1e-4 && zodiacalWeight <= 1e-4) {
    return writePackResult(res, false, 'disabled', null, sunElevRad, 0, 0);
  }

  const regime: TwilightArchRegime =
    twilightWeight > 0.05 && zodiacalWeight > 0.05
      ? 'blend'
      : twilightWeight >= zodiacalWeight
        ? 'twilight'
        : 'zodiacal';

  // Anti-solar horizontal unit vector (opposite the sun along the horizon).
  let ahx = -nsdx;
  let ahy = -nsdy;
  if (override?.antiAzimuthRad !== undefined && Number.isFinite(override.antiAzimuthRad)) {
    ahx = Math.cos(override.antiAzimuthRad);
    ahy = Math.sin(override.antiAzimuthRad);
  } else {
    const hLen = Math.hypot(ahx, ahy);
    if (hLen > 1e-5) {
      ahx /= hLen;
      ahy /= hLen;
    } else {
      ahx = -1;
      ahy = 0;
    }
  }

  // Anti-solar 3D unit vector & tilted ecliptic normal for the Zodiacal cone + Gegenschein.
  const cosE = Math.cos(sunElevRad);
  const sinE = Math.sin(sunElevRad);
  const antiX = ahx * cosE;
  const antiY = ahy * cosE;
  const antiZ = -sinE;

  // Tilt ecliptic plane deterministically per ring seed in [48°, 74°] from horizon.
  const seedTilt = (48 + mixSeed01(ring.seed, 0x9e3779b97f4a7c15n) * 26) * (Math.PI / 180);
  const perpX = -ahy;
  const perpY = ahx;
  const cTilt = Math.cos(seedTilt);
  const sTilt = Math.sin(seedTilt);
  // Ecliptic normal orthogonal to anti-solar horizon axis and tilted cleanly across the night sky.
  const eclNx = perpX * sTilt;
  const eclNy = perpY * sTilt;
  const eclNz = cTilt;
  const eclLen = Math.hypot(eclNx, eclNy, eclNz);
  const nEclX = eclLen > 1e-6 ? eclNx / eclLen : 0;
  const nEclY = eclLen > 1e-6 ? eclNy / eclLen : 1;
  const nEclZ = eclLen > 1e-6 ? eclNz / eclLen : 0;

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

  // Antitwilight shadow arch height rises smoothly from ~2° at sunElev=+0.08 to ~10.5° at sunElev=-0.12.
  const archTopDeg = Math.max(1.5, Math.min(11.5, 4.4 - sunElevRad * 46.0));
  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : timeS;
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);

  const tint = ring.atmosphere.tintRGB;
  const tr = clamp01(finiteOr(tint?.[0], 0.45));
  const tg = clamp01(finiteOr(tint?.[1], 0.62));
  const tb = clamp01(finiteOr(tint?.[2], 0.9));

  if (out.length >= TWILIGHT_ARCH_UNIFORM_FLOATS) {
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
    out[11] = TWILIGHT_ARCH_MAX_HDR;
    // anti0: antiX, antiY, antiZ, twilightWeight
    out[12] = antiX;
    out[13] = antiY;
    out[14] = antiZ;
    out[15] = twilightWeight;
    // anti1: ahx, ahy, archTopDeg, zodiacalWeight
    out[16] = ahx;
    out[17] = ahy;
    out[18] = archTopDeg;
    out[19] = zodiacalWeight;
    // ecl0: eclN.xyz, animTimeS (0 when reducedMotion)
    out[20] = nEclX;
    out[21] = nEclY;
    out[22] = nEclZ;
    out[23] = animTimeS;
    // tint0: atmos tint RGB, reducedMotionFlag
    out[24] = tr;
    out[25] = tg;
    out[26] = tb;
    out[27] = reducedMotion ? 1 : 0;
  }

  return writePackResult(res, true, 'active', regime, sunElevRad, twilightWeight, zodiacalWeight);
}
