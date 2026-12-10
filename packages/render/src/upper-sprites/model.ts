// Pure CPU fast-skip gates, analytic O(1) O'Neill Option B barrel window mask, left-handed Arcward
// camera basis, and uniform packing for `?flags=upper-sprites`.
import { absS, floorMod, type RingSpec, type ViewState } from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  UPPER_SPRITES_MAX_HDR,
  UPPER_SPRITES_MAX_RAY_Z,
  UPPER_SPRITES_MAX_SUN_ELEV_RAD,
  UPPER_SPRITES_MIN_RAY_Z,
  UPPER_SPRITES_UNIFORM_FLOATS,
  UPPER_SPRITES_VACUUM_DENSITY,
  type UpperSpritesDebugOverride,
  type UpperSpritesHabitatMode,
  type UpperSpritesSkipReason,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;

export interface UpperSpritesScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export function createUpperSpritesScratch(): UpperSpritesScratch {
  return { light: createLightSample() };
}

export interface UpperSpritesPackResult {
  readonly active: boolean;
  readonly reason: UpperSpritesSkipReason;
  readonly mode: UpperSpritesHabitatMode | null;
  readonly bandPairs: number;
  readonly sunElevRad: number;
  readonly strength: number;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepUS(lo: number, hi: number, x: number): number {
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
  return (Number(mixed & 0xffffffn) / 0x1000000) * TWO_PI;
}

/**
 * Analytic `O(1)` O'Neill Option B barrel Window Strip aperture mask matching `upper-sprites.wgsl` verbatim.
 * - Camera in normalized cylinder-axis space (`R = 1`): `(0, u0OverR, -rc)` with barrel `x^2 + z^2 = 1`
 *   and opaque end-cap discs at `|y| >= halfWOverR`.
 * - Returns exact `0` on end-cap discs (`|hitY| >= halfWOverR`) and solid Land Strips (`bandPhase <= 0.508`
 *   or `bandPhase >= 0.992`), and smoothly feathers to `1` inside open Window Strips (`bandPhase in [0.53, 0.97]`).
 */
export function upperSpritesWindowMask(
  rayX: number,
  rayY: number,
  rayZ: number,
  u0OverR: number,
  rc: number,
  halfWOverR: number,
  camSNorm: number,
  bandPairs: number,
): number {
  if (
    !Number.isFinite(rayX) ||
    !Number.isFinite(rayY) ||
    !Number.isFinite(rayZ) ||
    !Number.isFinite(u0OverR) ||
    !Number.isFinite(rc) ||
    !Number.isFinite(halfWOverR) ||
    !Number.isFinite(camSNorm) ||
    !(bandPairs >= 1) ||
    !(halfWOverR > 0)
  ) {
    return 0;
  }

  const a = rayX * rayX + rayZ * rayZ;
  if (!(a > 1e-8)) {
    // Strictly axial ray hits an opaque end-cap disc.
    return 0;
  }
  const b = -rc * rayZ;
  const c = rc * rc - 1;
  const disc = b * b - a * c;
  if (!(disc > 0)) return 0;
  const tBarrel = (-b + Math.sqrt(disc)) / a;
  if (!(tBarrel > 0)) return 0;

  const hitY = u0OverR + tBarrel * rayY;
  const absHitY = Math.abs(hitY);
  if (absHitY >= halfWOverR) {
    return 0;
  }

  const hitX = tBarrel * rayX;
  const hitZ = -rc + tBarrel * rayZ;
  const dTheta = Math.atan2(hitX, -hitZ);
  const sNorm = floorMod(camSNorm + dTheta * INV_TWO_PI, 1);
  const bandPhase = floorMod(sNorm * bandPairs, 1);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) {
    return 0;
  }

  const winIn = smoothstepUS(0.508, 0.532, bandPhase);
  const winOut = 1 - smoothstepUS(0.968, 0.992, bandPhase);
  const capEdge = 1 - smoothstepUS(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp01(winIn * winOut * capEdge);
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 36`).
 * - Supports BOTH `open-ring` (upper horizon band `ray.z in [0.04, 0.42]`) and `oneill-option-b`
 *   (normalizing even `6` & odd `3` bands via `windowBandPairCount`, analytic `O(1)` barrel mask).
 * - Closed Option A tubes (`ends === 'caps'` with `bandPairs === 0`), `wrecked`, vacuum (`<= 0.02`),
 *   daylight (`sunElevRad > -0.06`), zero viewports, invalid views, and disabled overrides skip `0` draws.
 */
export function packUpperSpritesInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  lightTimeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: UpperSpritesDebugOverride | null,
  scratch: UpperSpritesScratch,
  out: Float32Array,
): UpperSpritesPackResult {
  if (!ring || typeof ring !== 'object') {
    return {
      active: false,
      reason: 'uninitialized',
      mode: null,
      bandPairs: 0,
      sunElevRad: 0,
      strength: 0,
    };
  }
  if (isWreckedRing(ring)) {
    return {
      active: false,
      reason: 'wrecked',
      mode: null,
      bandPairs: 0,
      sunElevRad: 0,
      strength: 0,
    };
  }

  const capped = isCappedCylinder(ring);
  const bandPairs = capped ? windowBandPairCount(ring) : 0;
  if (capped && bandPairs <= 0) {
    return {
      active: false,
      reason: 'option-a',
      mode: null,
      bandPairs: 0,
      sunElevRad: 0,
      strength: 0,
    };
  }
  const mode: UpperSpritesHabitatMode = capped ? 'oneill-option-b' : 'open-ring';

  const density = finiteOr(ring.atmosphere?.density, 1);
  if (density <= UPPER_SPRITES_VACUUM_DENSITY) {
    return {
      active: false,
      reason: 'vacuum',
      mode,
      bandPairs,
      sunElevRad: 0,
      strength: 0,
    };
  }

  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return {
      active: false,
      reason: 'zero-viewport',
      mode,
      bandPairs,
      sunElevRad: 0,
      strength: 0,
    };
  }

  if (
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(view.fovRad) ||
    !(ring.circumferenceM > 0) ||
    !(ring.widthM > 0)
  ) {
    return {
      active: false,
      reason: 'invalid-view',
      mode,
      bandPairs,
      sunElevRad: 0,
      strength: 0,
    };
  }

  const rawAbsS = absS(view);
  const camAbsS = Number.isFinite(rawAbsS) ? floorMod(rawAbsS, ring.circumferenceM) : 0;
  lightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light);

  const rawSunZ = Math.max(-1, Math.min(1, finiteOr(scratch.light.sunDirLocal[2], 0)));
  const computedElevRad = Math.asin(rawSunZ);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? override.sunElevRad
      : computedElevRad;

  if (sunElevRad > UPPER_SPRITES_MAX_SUN_ELEV_RAD) {
    return {
      active: false,
      reason: 'daylight',
      mode,
      bandPairs,
      sunElevRad,
      strength: 0,
    };
  }

  // Smooth nocturnal rise from astronomical twilight (`-0.06 rad`) into deep night (`-0.24 rad`).
  const nightDepth = smoothstepUS(-0.06, -0.24, sunElevRad);
  const airFactor = clamp01((density - UPPER_SPRITES_VACUUM_DENSITY) / 0.98);
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01((0.35 + 0.65 * nightDepth) * (0.45 + 0.55 * airFactor) * strengthScale);

  if (strength <= 1e-4) {
    return {
      active: false,
      reason: 'disabled',
      mode,
      bandPairs,
      sunElevRad,
      strength: 0,
    };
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

  const effectiveReducedMotion = override?.reducedMotion ?? reducedMotion;
  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : lightTimeS;
  // Exact 0-byte freeze under reducedMotion: phase locks to 0.0 and reducedFlag = 1.0.
  const animTimeS = effectiveReducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const reducedFlag = effectiveReducedMotion ? 1 : 0;

  const seedPhase = mixSeedPhase(ring.seed);
  const stormAzimuthRad =
    override?.stormAzimuthRad !== undefined && Number.isFinite(override.stormAzimuthRad)
      ? override.stormAzimuthRad
      : seedPhase;

  const radiusM = ring.circumferenceM * INV_TWO_PI;
  const invR = radiusM > 1e-3 ? 1 / radiusM : 0;
  const clampedH = clampSkyBasinHeightM(ring, view.u, view.h);
  const rc = Math.max(0.001, Math.min(0.9999, (radiusM - clampedH) * invR));
  const u0OverR = view.u * invR;
  const halfWOverR = ring.widthM * 0.5 * invR;
  const camSNorm = floorMod(camAbsS / ring.circumferenceM, 1);

  if (out.length >= UPPER_SPRITES_UNIFORM_FLOATS) {
    // [0..3] camFwd: xyz, tanHalfY
    out[0] = fx;
    out[1] = fy;
    out[2] = fz;
    out[3] = tanHalfY;
    // [4..7] camRight: xyz, tanHalfX
    out[4] = rx;
    out[5] = ry;
    out[6] = rz;
    out[7] = tanHalfX;
    // [8..11] camUp: xyz, stormAzimuthRad
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = stormAzimuthRad;
    // [12..15] params: strength, animTimeS, seedPhase, maxHdr
    out[12] = strength;
    out[13] = animTimeS;
    out[14] = seedPhase;
    out[15] = UPPER_SPRITES_MAX_HDR;
    // [16..19] habitat: modeFlag (0=open-ring, 1=oneill-option-b), bandPairs, camSNorm, reducedFlag
    out[16] = mode === 'oneill-option-b' ? 1 : 0;
    out[17] = bandPairs;
    out[18] = camSNorm;
    out[19] = reducedFlag;
    // [20..23] cyl: u0OverR, rc, halfWOverR, nightDepth
    out[20] = u0OverR;
    out[21] = rc;
    out[22] = halfWOverR;
    out[23] = nightDepth;
    // [24..27] band: minRayZ, maxRayZ, invWidth, invHeight
    out[24] = UPPER_SPRITES_MIN_RAY_Z;
    out[25] = UPPER_SPRITES_MAX_RAY_Z;
    out[26] = 1 / widthPx;
    out[27] = 1 / heightPx;
    // [28..31] stormCosSin: cos(az0), sin(az0), cos(az1), sin(az1)
    const az1 = stormAzimuthRad + 2.15;
    out[28] = Math.cos(stormAzimuthRad);
    out[29] = Math.sin(stormAzimuthRad);
    out[30] = Math.cos(az1);
    out[31] = Math.sin(az1);
    // [32..35] storm2: cos(az2), sin(az2), airFactor, 0
    const az2 = stormAzimuthRad - 2.2;
    out[32] = Math.cos(az2);
    out[33] = Math.sin(az2);
    out[34] = airFactor;
    out[35] = 0;
  }

  return {
    active: true,
    reason: 'active',
    mode,
    bandPairs,
    sunElevRad,
    strength,
  };
}
