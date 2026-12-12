// Pure zero-allocation CPU fast-skip gates, dual-habitat placement (open-ring spinward rim ports
// & O'Neill Cylinder axial end-cap hubs), analytic O(1) Option B barrel window mask, and 128 B
// uniform packer for `?flags=rim-launch-plumes` (M6 Rim-Port Spinward Launch Plumes).
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  RIM_LAUNCH_PLUMES_MAX_HDR,
  RIM_LAUNCH_PLUMES_MAX_RAY_Z,
  RIM_LAUNCH_PLUMES_MIN_RAY_Z,
  RIM_LAUNCH_PLUMES_UNDERGROUND_H_M,
  RIM_LAUNCH_PLUMES_UNIFORM_FLOATS,
  type RimLaunchHabitatMode,
  type RimLaunchOverride,
  type RimLaunchSkipReason,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;

export interface RimLaunchScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export function createRimLaunchScratch(): RimLaunchScratch {
  return { light: createLightSample() };
}

export interface RimLaunchPackResult {
  active: boolean;
  reason: RimLaunchSkipReason;
  mode: RimLaunchHabitatMode | null;
  bandPairs: number;
  airFactor: number;
  strength: number;
}

export function createRimLaunchPackResult(): RimLaunchPackResult {
  return {
    active: false,
    reason: 'uninitialized',
    mode: null,
    bandPairs: 0,
    airFactor: 1,
    strength: 0,
  };
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

function smoothstepRL(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return typeof cond === 'string' && cond.trim().toLowerCase() === 'wrecked';
}

function hashSeedUnit(seed: unknown, salt: bigint): number {
  const safeSeed = typeof seed === 'bigint' ? seed : 0n;
  const mixed = BigInt.asUintN(64, (safeSeed ^ salt) * 0xbf58476d1ce4e5b9n);
  return Number(mixed & 0xffffffn) / 0x1000000;
}

/**
 * Overflow-safe modular `absS` wrap in `[0, circumferenceM)` that reduces `ts0` modulo tiles-per-ring
 * before multiplying by `TILE_BASE_M`, avoiding float64 precision loss / `Infinity` at huge `ts0`.
 */
export function wrapRimLaunchAbsS(ts0: number, s: number, circumferenceM: number): number {
  if (!(circumferenceM > 0) || !Number.isFinite(circumferenceM)) return 0;
  const safeS = Number.isFinite(s) ? floorMod(s, circumferenceM) : 0;
  const tilesPerWrap = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(ts0) || !(tilesPerWrap > 0) || !Number.isFinite(tilesPerWrap)) {
    return safeS;
  }
  const wrappedTiles = floorMod(ts0, tilesPerWrap);
  return floorMod(wrappedTiles * TILE_BASE_M + safeS, circumferenceM);
}

/**
 * Classifies habitat mode for `RimLaunchPlumesPass`, normalizing O'Neill Option B even `6`, odd `3`,
 * and defaulted `oneill-banded-v1` (omitted/non-finite `bands` -> `3` pairs) while keeping explicit
 * Option A (`bands <= 1`) at `0`.
 */
export function resolveRimLaunchHabitatMode(ring: RingSpec | null | undefined): {
  readonly mode: RimLaunchHabitatMode;
  readonly bandPairs: number;
} {
  if (!ring || !isCappedCylinder(ring)) {
    return { mode: 'open-ring', bandPairs: 0 };
  }
  let bandPairs = windowBandPairCount(ring);
  if (bandPairs === 0) {
    const rawBands = (ring as RingSpec & { bands?: unknown }).bands;
    const bandsMissingOrNonFinite =
      rawBands === undefined ||
      rawBands === null ||
      (typeof rawBands === 'number' && !Number.isFinite(rawBands));
    const genRaw = (ring as RingSpec & { generator?: unknown }).generator;
    const isBandedGen =
      typeof genRaw === 'string' && genRaw.trim().toLowerCase() === 'oneill-banded-v1';
    if (bandsMissingOrNonFinite && isBandedGen) {
      bandPairs = 3;
    }
  }
  return bandPairs > 0
    ? { mode: 'oneill-option-b', bandPairs }
    : { mode: 'oneill-option-a', bandPairs: 0 };
}

/**
 * Analytic `O(1)` O'Neill Option B barrel Window Strip aperture mask matching `rim-launch-plumes.wgsl`
 * verbatim. Returns `0` on solid Land Strips & opaque end-cap discs, smoothly feathering to `1`
 * across translucent Glass Window Strips.
 */
export function rimLaunchWindowMask(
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
  if (!(a > 1e-8)) return 0;
  const b = -rc * rayZ;
  const c = rc * rc - 1;
  const disc = b * b - a * c;
  if (!(disc > 0)) return 0;
  const tBarrel = (-b + Math.sqrt(disc)) / a;
  if (!(tBarrel > 0)) return 0;

  const hitY = u0OverR + tBarrel * rayY;
  const absHitY = Math.abs(hitY);
  if (absHitY >= halfWOverR) return 0;

  const hitX = tBarrel * rayX;
  const hitZ = -rc + tBarrel * rayZ;
  const dTheta = Math.atan2(hitX, -hitZ);
  const sNorm = floorMod(camSNorm + dTheta * INV_TWO_PI, 1);
  const bandPhase = floorMod(sNorm * bandPairs, 1);

  if (bandPhase <= 0.508 || bandPhase >= 0.992) return 0;

  const winIn = smoothstepRL(0.508, 0.532, bandPhase);
  const winOut = 1 - smoothstepRL(0.968, 0.992, bandPhase);
  const capEdge = 1 - smoothstepRL(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp(winIn * winOut * capEdge, 0, 1);
}

function setSkipped(
  res: RimLaunchPackResult,
  reason: RimLaunchSkipReason,
  mode: RimLaunchHabitatMode | null,
  bandPairs: number,
): RimLaunchPackResult {
  res.active = false;
  res.reason = reason;
  res.mode = mode;
  res.bandPairs = bandPairs;
  res.airFactor = 0;
  res.strength = 0;
  return res;
}

/**
 * Pure zero-allocation uniform packer & fast-skip gate for `RimLaunchPlumesPass` (`out.length >= 32`).
 */
export function packRimLaunchPlumesInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  lightTimeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: RimLaunchOverride | null,
  scratch: RimLaunchScratch,
  out: Float32Array,
  cylinderSources: boolean,
  resultOut?: RimLaunchPackResult,
): RimLaunchPackResult {
  const res = resultOut ?? createRimLaunchPackResult();

  if (!ring || typeof ring !== 'object') {
    return setSkipped(res, 'uninitialized', null, 0);
  }
  const hab = resolveRimLaunchHabitatMode(ring);

  if (override?.enabled === false) {
    return setSkipped(res, 'disabled', hab.mode, hab.bandPairs);
  }
  if (isWreckedRing(ring)) {
    return setSkipped(res, 'wrecked', hab.mode, hab.bandPairs);
  }
  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return setSkipped(res, 'zero-viewport', hab.mode, hab.bandPairs);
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
    return setSkipped(res, 'invalid-view', hab.mode, hab.bandPairs);
  }
  if (view.h < RIM_LAUNCH_PLUMES_UNDERGROUND_H_M) {
    return setSkipped(res, 'underground', hab.mode, hab.bandPairs);
  }

  const intensity = clamp(finiteOr(override?.intensity, 1.0), 0, 1);
  if (intensity <= 1e-4) {
    return setSkipped(res, 'disabled', hab.mode, hab.bandPairs);
  }

  // Left-handed Arcward camera basis matching packages/render/src/frame/camera.ts verbatim.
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

  const safeFov = clamp(view.fovRad, 0.2, 2.6);
  const aspect = clamp(widthPx / heightPx, 0.25, 4.0);
  const tanHalfY = Math.tan(safeFov * 0.5);
  const tanHalfX = tanHalfY * aspect;

  const effectiveReducedMotion = override?.reducedMotion ?? reducedMotion;
  const safeLightTimeS = finiteOr(lightTimeS, 0);
  const camAbsS = wrapRimLaunchAbsS(view.ts0, view.s, ring.circumferenceM);
  frameLightAtInto(
    ring,
    camAbsS,
    view.u,
    effectiveReducedMotion ? 0 : safeLightTimeS,
    scratch.light,
    cylinderSources,
  );
  const sunZ = clamp(finiteOr(scratch.light.sunDirLocal[2], 0.3), -1, 1);
  // Contrail illumination stays vibrant at twilight/day and becomes dramatic ion-glow at night.
  const sunlitFactor = smoothstepRL(-0.18, 0.22, sunZ);

  const density = clamp(finiteOr(ring.atmosphere?.density, 1.0), 0, 2);
  // Atmospheric density: 0 = crisp vacuum ion exhaust, 1 = sunlit atmospheric contrail + plasma base.
  const airFactor = smoothstepRL(0.03, 0.45, density);

  const seedAz = hashSeedUnit(ring.seed, 0x9e3779b97f4a7c15n);
  const seedPhase = seedAz * TWO_PI;

  // Deterministic launch corridor azimuth:
  // - Open Ringworld: spinward rim-wall gantry corridor (`±u` bearing biased spinward `+s`).
  // - O'Neill Cylinder: axial end-cap docking hub corridor (`±u` axis = ±pi/2).
  let az0: number;
  if (override?.corridorAzimuthRad !== undefined && Number.isFinite(override.corridorAzimuthRad)) {
    az0 = override.corridorAzimuthRad;
  } else if (hab.mode === 'open-ring') {
    const rimSide = view.u >= 0 ? 1 : -1;
    az0 = rimSide * 1.12 + (seedAz - 0.5) * 0.36;
  } else {
    const capSide = view.u >= 0 ? 1 : -1;
    az0 = capSide * (Math.PI * 0.5) + (seedAz - 0.5) * 0.14;
  }
  const az1 = az0 + Math.PI; // Opposite rim port / far end-cap hub corridor.

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS)
      ? override.timeS
      : safeLightTimeS;
  // Exact 0-byte freeze under reducedMotion: phase locks to 0.0 and reducedFlag = 1.0.
  const animTimeS = effectiveReducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const reducedFlag = effectiveReducedMotion ? 1 : 0;

  const radiusM = ring.circumferenceM * INV_TWO_PI;
  const invR = radiusM > 1e-3 ? 1 / radiusM : 0;
  const clampedH = clampSkyBasinHeightM(ring, view.u, view.h);
  const rc = clamp((radiusM - clampedH) * invR, 0.001, 0.9999);
  const u0OverR = view.u * invR;
  const halfWOverR = ring.widthM * 0.5 * invR;
  const camSNorm = floorMod(camAbsS / ring.circumferenceM, 1);
  const isExterior = hab.mode === 'oneill-option-b' && view.h > radiusM * 0.65 ? 1 : 0;

  const starRgb = ring.star?.colorRGB;
  const starR = clamp(finiteOr(starRgb?.[0], 1.0), 0.35, 1.4);
  const starG = clamp(finiteOr(starRgb?.[1], 0.94), 0.35, 1.4);
  const starB = clamp(finiteOr(starRgb?.[2], 0.86), 0.35, 1.4);

  if (out.length >= RIM_LAUNCH_PLUMES_UNIFORM_FLOATS) {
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
    // [8..11] camUp: xyz, airFactor
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = airFactor;
    // [12..15] params: intensity, animTimeS, seedPhase, maxHdr
    out[12] = intensity;
    out[13] = animTimeS;
    out[14] = seedPhase;
    out[15] = RIM_LAUNCH_PLUMES_MAX_HDR;
    // [16..19] corridors: cos(az0), sin(az0), cos(az1), sin(az1)
    out[16] = Math.cos(az0);
    out[17] = Math.sin(az0);
    out[18] = Math.cos(az1);
    out[19] = Math.sin(az1);
    // [20..23] band: minRayZ, maxRayZ, sunlitFactor, optionBBandPairs (0 = unmasked)
    out[20] = RIM_LAUNCH_PLUMES_MIN_RAY_Z;
    out[21] = RIM_LAUNCH_PLUMES_MAX_RAY_Z;
    out[22] = sunlitFactor;
    out[23] = hab.mode === 'oneill-option-b' && isExterior === 0 ? hab.bandPairs : 0;
    // [24..27] cyl: u0OverR, rc, halfWOverR, camSNorm
    out[24] = u0OverR;
    out[25] = rc;
    out[26] = halfWOverR;
    out[27] = camSNorm;
    // [28..31] star: r, g, b, reducedFlag
    out[28] = starR;
    out[29] = starG;
    out[30] = starB;
    out[31] = reducedFlag;
  }

  res.active = true;
  res.reason = 'active';
  res.mode = hab.mode;
  res.bandPairs = hab.bandPairs;
  res.airFactor = airFactor;
  res.strength = intensity;
  return res;
}
