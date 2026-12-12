// Pure zero-allocation CPU fast-skip gates, dual-habitat placement (open-ring solar-collector
// relay satellites & traffic lanes; O'Neill Cylinder external mirror-maintenance drones & beacon
// trains), analytic O(1) Option B barrel window mask, and 128 B uniform packer for `?flags=orbital-relays`.
import { absS, floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import {
  ORBITAL_RELAYS_MAX_HDR,
  ORBITAL_RELAYS_MAX_RAY_Z,
  ORBITAL_RELAYS_MIN_RAY_Z,
  ORBITAL_RELAYS_UNDERGROUND_H_M,
  ORBITAL_RELAYS_UNIFORM_FLOATS,
  type OrbitalRelaysHabitatMode,
  type OrbitalRelaysOverride,
  type OrbitalRelaysSkipReason,
} from './types.ts';

const TWO_PI = Math.PI * 2;
const INV_TWO_PI = 1 / TWO_PI;

export interface OrbitalRelaysScratch {
  readonly light: ReturnType<typeof createLightSample>;
}

export function createOrbitalRelaysScratch(): OrbitalRelaysScratch {
  return { light: createLightSample() };
}

export interface OrbitalRelaysPackResult {
  active: boolean;
  reason: OrbitalRelaysSkipReason;
  mode: OrbitalRelaysHabitatMode | null;
  bandPairs: number;
  sunlitFactor: number;
  strength: number;
}

export function createOrbitalRelaysPackResult(): OrbitalRelaysPackResult {
  return {
    active: false,
    reason: 'uninitialized',
    mode: null,
    bandPairs: 0,
    sunlitFactor: 0,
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

function smoothstepOR(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp((x - lo) / (hi - lo), 0, 1);
  return t * t * (3 - 2 * t);
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return cond === 'wrecked';
}

function hashSeedUnit(seed: bigint, salt: bigint): number {
  const mixed = BigInt.asUintN(64, (seed ^ salt) * 0xbf58476d1ce4e5b9n);
  return Number(mixed & 0xffffffn) / 0x1000000;
}

/**
 * Resolves O'Neill Option B strip pair count (`0` on open rings or explicit Option A `bands < 2`):
 * normalizes explicit `bands >= 2` via `windowBandPairCount(ring)` and defaults omitted or
 * non-finite `bands` on `ends === 'caps'` + trimmed case-insensitive `'oneill-banded-v1'` to `3` (`3L+3W`).
 */
export function orbitalRelaysOneillBandPairCount(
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

function wrapOrbitalRelaysAbsS(view: Readonly<ViewState>, circM: number): number {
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
 * Classifies habitat mode for `OrbitalRelaysPass`, normalizing explicit & defaulted O'Neill Option B
 * `oneill-banded-v1` cylinders cleanly.
 */
export function resolveOrbitalRelaysHabitatMode(ring: RingSpec | null | undefined): {
  readonly mode: OrbitalRelaysHabitatMode;
  readonly bandPairs: number;
} {
  if (!ring || !isCappedCylinder(ring)) {
    return { mode: 'open-ring', bandPairs: 0 };
  }
  const bandPairs = orbitalRelaysOneillBandPairCount(ring);
  return bandPairs > 0
    ? { mode: 'oneill-option-b', bandPairs }
    : { mode: 'oneill-option-a', bandPairs: 0 };
}

/**
 * Analytic `O(1)` O'Neill Option B barrel Window Strip aperture mask matching `orbital-relays.wgsl`
 * verbatim. Returns `0` on solid Land Strips & opaque end-cap discs, smoothly feathering to `1`
 * across translucent Glass Window Strips.
 */
export function orbitalRelaysWindowMask(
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

  const winIn = smoothstepOR(0.508, 0.532, bandPhase);
  const winOut = 1 - smoothstepOR(0.968, 0.992, bandPhase);
  const capEdge = 1 - smoothstepOR(halfWOverR * 0.95, halfWOverR, absHitY);
  return clamp(winIn * winOut * capEdge, 0, 1);
}

function setSkipped(
  res: OrbitalRelaysPackResult,
  reason: OrbitalRelaysSkipReason,
  mode: OrbitalRelaysHabitatMode | null,
  bandPairs: number,
): OrbitalRelaysPackResult {
  res.active = false;
  res.reason = reason;
  res.mode = mode;
  res.bandPairs = bandPairs;
  res.sunlitFactor = 0;
  res.strength = 0;
  return res;
}

/**
 * Pure zero-allocation uniform packer & fast-skip gate for `OrbitalRelaysPass` (`out.length >= 32`).
 */
export function packOrbitalRelaysInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  lightTimeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: OrbitalRelaysOverride | null,
  scratch: OrbitalRelaysScratch,
  out: Float32Array,
  cylinderSources: boolean,
  resultOut?: OrbitalRelaysPackResult,
): OrbitalRelaysPackResult {
  const res = resultOut ?? createOrbitalRelaysPackResult();

  if (!ring || typeof ring !== 'object') {
    return setSkipped(res, 'uninitialized', null, 0);
  }
  const hab = resolveOrbitalRelaysHabitatMode(ring);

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
  if (view.h < ORBITAL_RELAYS_UNDERGROUND_H_M) {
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
  const safeLightTimeS = effectiveReducedMotion ? 0 : finiteOr(lightTimeS, 0);

  const camAbsS = wrapOrbitalRelaysAbsS(view, ring.circumferenceM);
  frameLightAtInto(ring, camAbsS, view.u, safeLightTimeS, scratch.light, cylinderSources);
  const sunZ = clamp(finiteOr(scratch.light.sunDirLocal[2], 0.25), -1, 1);
  // High-orbit solar collectors catch starlight well into twilight & night (`sunZ > -0.35`).
  const sunlitFactor = smoothstepOR(-0.35, 0.15, sunZ);

  const seedUnit = hashSeedUnit(ring.seed, 0x9e3779b97f4a7c15n);
  const seedPhase = seedUnit * TWO_PI;

  // Lane orientation:
  // - Open Ringworld: traces the spinward equatorial plane (`az = 0` along `±s`).
  // - O'Neill Cylinder: traces external station-keeping mirror tracks along the barrel axis (`±u`).
  const laneAz =
    override?.laneAzimuthRad !== undefined && Number.isFinite(override.laneAzimuthRad)
      ? override.laneAzimuthRad
      : hab.mode === 'open-ring'
        ? (seedUnit - 0.5) * 0.12
        : Math.PI * 0.5 + (seedUnit - 0.5) * 0.08;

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
  const isCylinder = hab.mode !== 'open-ring' ? 1 : 0;

  const starRgb = ring.star?.colorRGB;
  const starR = clamp(finiteOr(starRgb?.[0], 1.0), 0.35, 1.4);
  const starG = clamp(finiteOr(starRgb?.[1], 0.95), 0.35, 1.4);
  const starB = clamp(finiteOr(starRgb?.[2], 0.88), 0.35, 1.4);

  if (out.length >= ORBITAL_RELAYS_UNIFORM_FLOATS) {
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
    // [8..11] camUp: xyz, isCylinder
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = isCylinder;
    // [12..15] params: intensity, animTimeS, seedPhase, maxHdr
    out[12] = intensity;
    out[13] = animTimeS;
    out[14] = seedPhase;
    out[15] = ORBITAL_RELAYS_MAX_HDR;
    // [16..19] lane: cos(laneAz), sin(laneAz), sunlitFactor, reducedFlag
    out[16] = Math.cos(laneAz);
    out[17] = Math.sin(laneAz);
    out[18] = sunlitFactor;
    out[19] = reducedFlag;
    // [20..23] band: minRayZ, maxRayZ, optionBBandPairs (0 = unmasked), 0
    out[20] = ORBITAL_RELAYS_MIN_RAY_Z;
    out[21] = ORBITAL_RELAYS_MAX_RAY_Z;
    out[22] = hab.mode === 'oneill-option-b' && isExterior === 0 ? hab.bandPairs : 0;
    out[23] = 0;
    // [24..27] cyl: u0OverR, rc, halfWOverR, camSNorm
    out[24] = u0OverR;
    out[25] = rc;
    out[26] = halfWOverR;
    out[27] = camSNorm;
    // [28..31] star: r, g, b, 0
    out[28] = starR;
    out[29] = starG;
    out[30] = starB;
    out[31] = 0;
  }

  res.active = true;
  res.reason = 'active';
  res.mode = hab.mode;
  res.bandPairs = hab.bandPairs;
  res.sunlitFactor = sunlitFactor;
  res.strength = intensity;
  return res;
}
