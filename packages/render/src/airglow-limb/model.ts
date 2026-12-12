// Pure CPU fast-skip gates, left-handed Arcward camera basis, and uniform packing for `?flags=airglow-limb`.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  AIRGLOW_LIMB_MAX_HDR,
  AIRGLOW_LIMB_MAX_SUN_ELEV_RAD,
  AIRGLOW_LIMB_UNIFORM_FLOATS,
  AIRGLOW_LIMB_VACUUM_DENSITY,
  type AirglowLimbDebugOverride,
  type AirglowLimbSkipReason,
} from './types.ts';

export interface MutableAirglowLimbPackResult {
  active: boolean;
  reason: AirglowLimbSkipReason;
  sunElevRad: number;
  strength: number;
}

export interface AirglowLimbScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: MutableAirglowLimbPackResult;
}

export function createAirglowLimbScratch(): AirglowLimbScratch {
  return {
    light: createLightSample(),
    result: { active: false, reason: 'uninitialized', sunElevRad: 0, strength: 0 },
  };
}

export interface AirglowLimbPackResult {
  readonly active: boolean;
  readonly reason: AirglowLimbSkipReason;
  readonly sunElevRad: number;
  readonly strength: number;
}

function writeResult(
  dst: MutableAirglowLimbPackResult,
  active: boolean,
  reason: AirglowLimbSkipReason,
  sunElevRad: number,
  strength: number,
): AirglowLimbPackResult {
  dst.active = active;
  dst.reason = reason;
  dst.sunElevRad = sunElevRad;
  dst.strength = strength;
  return dst;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepAL(lo: number, hi: number, x: number): number {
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
export function wrapAirglowLimbAbsS(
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

function mixSeedPhase(seed: bigint): number {
  const mixed = BigInt.asUintN(64, (seed ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n);
  return (Number(mixed & 0xffffffn) / 0x1000000) * Math.PI * 2;
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 24`).
 * - Closed O'Neill cylinders (`ends === 'caps'`), airless (`density <= 0.02`), `wrecked`, and
 *   daylight (`sunElev > 0.04 rad`) return `active: false` (`0` GPU draws).
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packAirglowLimbInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: AirglowLimbDebugOverride | null,
  scratch: AirglowLimbScratch,
  out: Float32Array,
  cylinderSources: boolean,
): AirglowLimbPackResult {
  const dst = scratch.result;
  if (!ring || typeof ring !== 'object') {
    return writeResult(dst, false, 'uninitialized', 0, 0);
  }
  if (isCappedCylinder(ring)) {
    return writeResult(dst, false, 'cylinder', 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeResult(dst, false, 'wrecked', 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= AIRGLOW_LIMB_VACUUM_DENSITY) {
    return writeResult(dst, false, 'vacuum', 0, 0);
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
    return writeResult(dst, false, 'invalid-view', 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return writeResult(dst, false, 'zero-viewport', 0, 0);
  }

  const camAbsS = wrapAirglowLimbAbsS(view, ring.circumferenceM);
  const lightTimeS = reducedMotion ? 0 : timeS;
  frameLightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light, cylinderSources);
  const sdx = finiteOr(scratch.light.sunDirLocal[0], 0);
  const sdy = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sdz = finiteOr(scratch.light.sunDirLocal[2], 1);
  const sLen = Math.hypot(sdx, sdy, sdz);
  const nsdz = sLen > 1e-6 ? Math.max(-1, Math.min(1, sdz / sLen)) : 1;
  const sunVis = clamp01(finiteOr(scratch.light.sunVisible, 1));

  // On shadow-square rings (`sunVisible == 0` during eclipse totality even when star is overhead),
  // treat eclipse totality cleanly as nocturnal airglow (`sunElevEff = -0.25 rad`).
  const rawSunElev = Math.asin(nsdz);
  const computedSunElev = sunVis <= 0.05 && rawSunElev > 0 ? -0.25 : rawSunElev;
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, override.sunElevRad))
      : computedSunElev;

  if (sunElevRad > AIRGLOW_LIMB_MAX_SUN_ELEV_RAD) {
    return writeResult(dst, false, 'daylight', sunElevRad, 0);
  }

  const airFactor = clamp01((density - AIRGLOW_LIMB_VACUUM_DENSITY) / 0.85);
  const darkGate = 1 - smoothstepAL(-0.12, AIRGLOW_LIMB_MAX_SUN_ELEV_RAD, sunElevRad);
  const altBoost = 1 + 0.35 * smoothstepAL(500, 12_000, Math.max(0, view.h));
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(darkGate * (0.55 + 0.45 * airFactor) * altBoost * strengthScale);

  if (strength <= 1e-4) {
    return writeResult(dst, false, 'disabled', sunElevRad, 0);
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
  const animTimeS = reducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600);
  const seedPhase = mixSeedPhase(ring.seed);

  if (out.length >= AIRGLOW_LIMB_UNIFORM_FLOATS) {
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
    // camUp: xyz, maxHdr (0.16)
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = AIRGLOW_LIMB_MAX_HDR;
    // params0: strength, animTimeS (0 when reducedMotion), seedPhase, reducedMotionFlag
    out[12] = strength;
    out[13] = animTimeS;
    out[14] = seedPhase;
    out[15] = reducedMotion ? 1 : 0;
    // greenCol: 557.7 nm O(1S) emerald-green RGB, greenCenterDeg (3.4)
    out[16] = 0.055;
    out[17] = 0.215;
    out[18] = 0.105;
    out[19] = 3.4;
    // amberCol: 589.3 nm Na/OH amber-gold upper fringe RGB, amberCenterDeg (6.6)
    out[20] = 0.22;
    out[21] = 0.145;
    out[22] = 0.042;
    out[23] = 6.6;
  }

  return writeResult(dst, true, 'active', sunElevRad, strength);
}
