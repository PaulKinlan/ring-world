// Pure CPU fast-skip gates, opposite-arch sunlit coupling, left-handed Arcward camera basis, and uniform packing.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  ARCH_EARTHSHINE_MAX_HDR,
  ARCH_EARTHSHINE_MAX_SUN_ELEV_RAD,
  ARCH_EARTHSHINE_UNIFORM_FLOATS,
  ARCH_EARTHSHINE_VACUUM_DENSITY,
  type ArchEarthshineDebugOverride,
  type ArchEarthshineSkipReason,
} from './types.ts';

export interface ArchEarthshineScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly oppLight: ReturnType<typeof createLightSample>;
  readonly result: ArchEarthshinePackResult;
}

export interface ArchEarthshinePackResult {
  active: boolean;
  reason: ArchEarthshineSkipReason;
  sunElevRad: number;
  oppArchIllum: number;
  strength: number;
}

export function createArchEarthshineScratch(): ArchEarthshineScratch {
  return {
    light: createLightSample(),
    oppLight: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      sunElevRad: 0,
      oppArchIllum: 0,
      strength: 0,
    },
  };
}

function writeArchEarthshineOut(
  target: ArchEarthshinePackResult | undefined,
  active: boolean,
  reason: ArchEarthshineSkipReason,
  sunElevRad: number,
  oppArchIllum: number,
  strength: number,
): ArchEarthshinePackResult {
  if (!target) {
    return { active, reason, sunElevRad, oppArchIllum, strength };
  }
  target.active = active;
  target.reason = reason;
  target.sunElevRad = sunElevRad;
  target.oppArchIllum = oppArchIllum;
  target.strength = strength;
  return target;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepAE(lo: number, hi: number, x: number): number {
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
export function wrapArchEarthshineAbsS(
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
 * Pure fast-skip classifier + opposite-arch illumination & left-handed Arcward camera basis packer (`out.length >= 24`).
 * - Closed O'Neill cylinders (`ends === 'caps'`), airless (`density <= 0.02`), `wrecked`,
 *   un-eclipsed daylight (`sunElev > 0.05 rad` and `sunVis > 0.05`), and disabled overrides return
 *   `active: false` (`0` GPU draws).
 * - Scales smoothly with atmospheric Rayleigh scatter (`density`) and opposite-arch sunlit illumination
 *   sampled across the ring (`camAbsS + C/2`).
 * - Matches `packages/render/src/frame/camera.ts` left-handed basis (`camRight = (-sin(yaw), cos(yaw), 0)`).
 */
export function packArchEarthshineInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: ArchEarthshineDebugOverride | null,
  scratch: ArchEarthshineScratch,
  out: Float32Array,
  cylinderSources: boolean,
  resultOut?: ArchEarthshinePackResult,
): ArchEarthshinePackResult {
  if (!ring || typeof ring !== 'object') {
    return writeArchEarthshineOut(resultOut, false, 'uninitialized', 0, 0, 0);
  }
  if (isCappedCylinder(ring)) {
    return writeArchEarthshineOut(resultOut, false, 'cylinder', 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeArchEarthshineOut(resultOut, false, 'wrecked', 0, 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 0);
  if (density <= ARCH_EARTHSHINE_VACUUM_DENSITY) {
    return writeArchEarthshineOut(resultOut, false, 'vacuum', 0, 0, 0);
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
    return writeArchEarthshineOut(resultOut, false, 'invalid-view', 0, 0, 0);
  }
  if (!Number.isFinite(widthPx) || widthPx < 1 || !Number.isFinite(heightPx) || heightPx < 1) {
    return writeArchEarthshineOut(resultOut, false, 'zero-viewport', 0, 0, 0);
  }

  const camAbsS = wrapArchEarthshineAbsS(view, ring.circumferenceM);
  const lightTimeS = reducedMotion ? 0 : timeS;
  frameLightAtInto(ring, camAbsS, view.u, lightTimeS, scratch.light, cylinderSources);
  const sdx = finiteOr(scratch.light.sunDirLocal[0], 0);
  const sdy = finiteOr(scratch.light.sunDirLocal[1], 0);
  const sdz = finiteOr(scratch.light.sunDirLocal[2], 1);
  const sLen = Math.hypot(sdx, sdy, sdz);
  const nsdz = sLen > 1e-6 ? Math.max(-1, Math.min(1, sdz / sLen)) : 1;
  const rawSunElev = Math.asin(nsdz);
  const sunVis =
    override?.sunVisible !== undefined && Number.isFinite(override.sunVisible)
      ? clamp01(override.sunVisible)
      : clamp01(finiteOr(scratch.light.sunVisible, 1));

  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, override.sunElevRad))
      : rawSunElev;

  const isEclipsed = sunVis <= 0.05;
  if (sunElevRad > ARCH_EARTHSHINE_MAX_SUN_ELEV_RAD && !isEclipsed) {
    return writeArchEarthshineOut(resultOut, false, 'daylight', sunElevRad, 0, 0);
  }

  // Sample sunlit illumination on the opposite Ringworld arch soaring overhead (`camAbsS + C/2`).
  const oppAbsS = floorMod(camAbsS + ring.circumferenceM * 0.5, ring.circumferenceM);
  frameLightAtInto(ring, oppAbsS, 0, lightTimeS, scratch.oppLight, cylinderSources);
  const oppSunVis = clamp01(finiteOr(scratch.oppLight.sunVisible, 1));
  const oppSkyLight = clamp01(finiteOr(scratch.oppLight.skyLight, 0.85));
  const computedOppIllum = clamp01(0.45 + 0.55 * Math.max(oppSunVis, oppSkyLight));
  const oppArchIllum =
    override?.oppArchIllum !== undefined && Number.isFinite(override.oppArchIllum)
      ? clamp01(override.oppArchIllum)
      : computedOppIllum;

  // Atmospheric Rayleigh scatter gain: softer on thin air, richer on dense atmosphere.
  const airFactor = clamp01((density - ARCH_EARTHSHINE_VACUUM_DENSITY) / 1.1);
  const rayleighGain = 0.35 + 0.65 * airFactor;
  const darkGate = isEclipsed
    ? 1
    : 1 - smoothstepAE(-0.12, ARCH_EARTHSHINE_MAX_SUN_ELEV_RAD, sunElevRad);
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(darkGate * rayleighGain * oppArchIllum * strengthScale);

  if (strength <= 1e-4) {
    return writeArchEarthshineOut(resultOut, false, 'disabled', sunElevRad, oppArchIllum, 0);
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

  // Blend subtle atmosphere tint into opposite-arch cerulean-emerald bounce palette.
  const tint = ring.atmosphere.tintRGB;
  const tr = clamp01(finiteOr(tint?.[0], 0.35));
  const tg = clamp01(finiteOr(tint?.[1], 0.65));
  const tb = clamp01(finiteOr(tint?.[2], 0.92));

  if (out.length >= ARCH_EARTHSHINE_UNIFORM_FLOATS) {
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
    out[11] = ARCH_EARTHSHINE_MAX_HDR;
    // params0: strength, animTimeS (0 when reducedMotion), seedPhase, reducedMotionFlag
    out[12] = strength;
    out[13] = animTimeS;
    out[14] = seedPhase;
    out[15] = reducedMotion ? 1 : 0;
    // ceruleanCol: opposite-ocean cerulean sky bounce RGB, rayleighGain
    out[16] = 0.14 * 0.75 + tr * 0.25;
    out[17] = 0.56 * 0.75 + tg * 0.25;
    out[18] = 0.94 * 0.75 + tb * 0.25;
    out[19] = rayleighGain;
    // emeraldCol: opposite-continent emerald-teal sky bounce RGB, oppArchIllum
    out[20] = 0.16;
    out[21] = 0.82;
    out[22] = 0.64;
    out[23] = oppArchIllum;
  }

  return writeArchEarthshineOut(resultOut, true, 'active', sunElevRad, oppArchIllum, strength);
}
