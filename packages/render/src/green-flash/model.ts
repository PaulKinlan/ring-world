// Pure CPU fast-skip gates, conservative horizon-sun frustum check, left-handed Arcward camera basis,
// and uniform packing for `?flags=green-flash`.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  GREEN_FLASH_MAX_HDR,
  GREEN_FLASH_MAX_SUN_ELEV_RAD,
  GREEN_FLASH_MIN_SUN_ELEV_RAD,
  GREEN_FLASH_MIN_SUN_VISIBLE,
  GREEN_FLASH_UNIFORM_FLOATS,
  GREEN_FLASH_VACUUM_DENSITY,
  type GreenFlashDebugOverride,
  type GreenFlashSkipReason,
} from './types.ts';

export interface GreenFlashPackResult {
  active: boolean;
  reason: GreenFlashSkipReason;
  sunElevRad: number;
  sunVisible: number;
  strength: number;
}

export interface GreenFlashScratch {
  readonly light: ReturnType<typeof createLightSample>;
  /** Preallocated result slot mutated cleanly per call (0 per-frame heap allocations). */
  readonly result: GreenFlashPackResult;
}

export function createGreenFlashScratch(): GreenFlashScratch {
  return {
    light: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      sunElevRad: 0,
      sunVisible: 0,
      strength: 0,
    },
  };
}

function setGreenFlashResult(
  scratch: GreenFlashScratch,
  active: boolean,
  reason: GreenFlashSkipReason,
  sunElevRad: number,
  sunVisible: number,
  strength: number,
): GreenFlashPackResult {
  scratch.result.active = active;
  scratch.result.reason = reason;
  scratch.result.sunElevRad = sunElevRad;
  scratch.result.sunVisible = sunVisible;
  scratch.result.strength = strength;
  return scratch.result;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepGF(lo: number, hi: number, x: number): number {
  if (lo === hi) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

/**
 * Overflow-safe wrapped circumferential position `floorMod(ts0 * TILE_BASE_M + s, circM)`.
 * Keeps extreme tile indices (e.g. `ts0 = 1e305`) finite and wrapped in `[0, circM)` with `-0 -> 0`.
 */
export function wrapGreenFlashAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (!Number.isFinite(circM) || !(circM > 0)) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tileRem = floorMod(TILE_BASE_M, circM);
  const ts0Rem = floorMod(ts0, circM);
  const sRem = floorMod(s, circM);
  const wrapped = floorMod(ts0Rem * tileRem + sRem, circM);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
}

function isWreckedRing(ring: RingSpec): boolean {
  const rec = ring as RingSpec & { condition?: unknown; wrecked?: unknown };
  return (
    (typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked') ||
    rec.wrecked === true
  );
}

function mixSeedPhase(seed: unknown): number {
  const s =
    typeof seed === 'bigint'
      ? seed
      : typeof seed === 'number' && Number.isFinite(seed)
        ? BigInt(Math.trunc(seed))
        : 0n;
  const mixed = BigInt.asUintN(64, (s ^ 0x9e3779b97f4a7c15n) * 0xbf58476d1ce4e5b9n);
  return (Number(mixed & 0xffffffn) / 0x1000000) * Math.PI * 2;
}

/**
 * Conservative angular frustum visibility check for the horizon Green Flash region
 * (`±15.2°` azimuth cone around `sunHoriz` and `|z| <= 0.09`).
 * Returns `false` ONLY when mathematically guaranteed that no frustum ray can enter the flash cone.
 */
export function isGreenFlashInFrustum(
  fx: number,
  fy: number,
  fz: number,
  tanHalfX: number,
  tanHalfY: number,
  sunHorizX: number,
  sunHorizY: number,
  limbZ: number,
): boolean {
  if (
    !Number.isFinite(fx) ||
    !Number.isFinite(fy) ||
    !Number.isFinite(fz) ||
    !Number.isFinite(tanHalfX) ||
    !Number.isFinite(tanHalfY) ||
    !Number.isFinite(sunHorizX) ||
    !Number.isFinite(sunHorizY) ||
    !Number.isFinite(limbZ)
  ) {
    return false;
  }
  const frustumHalfDiag = Math.atan(Math.hypot(tanHalfX, tanHalfY));
  // Flash active cone is <= 0.27 rad (~15.5°) around the horizon solar target; add 0.03 rad safety margin.
  const flashConeRad = 0.3;
  const tLen = Math.hypot(sunHorizX, sunHorizY, limbZ);
  if (!(tLen > 1e-6)) return false;
  const tx = sunHorizX / tLen;
  const ty = sunHorizY / tLen;
  const tz = limbZ / tLen;
  const dot = Math.max(-1, Math.min(1, fx * tx + fy * ty + fz * tz));
  return Math.acos(dot) <= frustumHalfDiag + flashConeRad;
}

/**
 * Pure fast-skip classifier + left-handed Arcward camera basis & uniform packer (`out.length >= 24`).
 * - Closed O'Neill cylinders (`ends === 'caps'`), `wrecked`, airless vacuum (`density <= 0.02`),
 *   outside the horizon grazing window (`sunElevRad not in [-0.018, +0.028]` or `sunVisible <= 0.05`),
 *   cameras looking away from the solar horizon (`away-from-sun`), zero viewports, invalid views,
 *   and disabled overrides return `active: false` (`0` GPU draws).
 */
export function packGreenFlashInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  timeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: GreenFlashDebugOverride | null,
  scratch: GreenFlashScratch,
  out: Float32Array,
  cylinderSources: boolean,
): GreenFlashPackResult {
  if (!ring || typeof ring !== 'object') {
    return setGreenFlashResult(scratch, false, 'uninitialized', 0, 0, 0);
  }
  if (isCappedCylinder(ring)) {
    return setGreenFlashResult(scratch, false, 'cylinder', 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return setGreenFlashResult(scratch, false, 'wrecked', 0, 0, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 1);
  if (density <= GREEN_FLASH_VACUUM_DENSITY) {
    return setGreenFlashResult(scratch, false, 'vacuum', 0, 0, 0);
  }
  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return setGreenFlashResult(scratch, false, 'zero-viewport', 0, 0, 0);
  }
  if (
    !Number.isFinite(view.ts0) ||
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch) ||
    !Number.isFinite(view.fovRad) ||
    !(ring.circumferenceM > 0)
  ) {
    return setGreenFlashResult(scratch, false, 'invalid-view', 0, 0, 0);
  }

  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const camAbsS = wrapGreenFlashAbsS(view, ring.circumferenceM);
  frameLightAtInto(ring, camAbsS, view.u, safeTimeS, scratch.light, cylinderSources);

  const rawSunX = finiteOr(scratch.light.sunDirLocal[0], 1);
  const rawSunY = finiteOr(scratch.light.sunDirLocal[1], 0);
  const rawSunZ = Math.max(-1, Math.min(1, finiteOr(scratch.light.sunDirLocal[2], 0)));
  const computedElevRad = Math.asin(rawSunZ);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? override.sunElevRad
      : computedElevRad;
  const sunVisible =
    override?.sunVisible !== undefined && Number.isFinite(override.sunVisible)
      ? clamp01(override.sunVisible)
      : clamp01(finiteOr(scratch.light.sunVisible, 0));

  if (
    sunElevRad < GREEN_FLASH_MIN_SUN_ELEV_RAD ||
    sunElevRad > GREEN_FLASH_MAX_SUN_ELEV_RAD ||
    sunVisible <= GREEN_FLASH_MIN_SUN_VISIBLE
  ) {
    return setGreenFlashResult(scratch, false, 'out-of-window', sunElevRad, sunVisible, 0);
  }

  // Smooth rise & fall across the narrow grazing-horizon window `[-0.018, +0.028]`, peaking near `+0.004 rad`.
  const riseEnv = smoothstepGF(GREEN_FLASH_MIN_SUN_ELEV_RAD, -0.003, sunElevRad);
  const fallEnv = 1 - smoothstepGF(0.012, GREEN_FLASH_MAX_SUN_ELEV_RAD, sunElevRad);
  const visEnv = smoothstepGF(GREEN_FLASH_MIN_SUN_VISIBLE, 0.25, sunVisible);
  const airFactor = clamp01((density - GREEN_FLASH_VACUUM_DENSITY) / 0.98);
  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const strength = clamp01(riseEnv * fallEnv * visEnv * (0.55 + 0.45 * airFactor) * strengthScale);

  if (strength <= 1e-4) {
    return setGreenFlashResult(scratch, false, 'disabled', sunElevRad, sunVisible, 0);
  }

  let sunHorizX: number;
  let sunHorizY: number;
  if (override?.sunAzimuthRad !== undefined && Number.isFinite(override.sunAzimuthRad)) {
    sunHorizX = Math.cos(override.sunAzimuthRad);
    sunHorizY = Math.sin(override.sunAzimuthRad);
  } else {
    const hLen = Math.hypot(rawSunX, rawSunY);
    if (hLen > 1e-5) {
      sunHorizX = rawSunX / hLen;
      sunHorizY = rawSunY / hLen;
    } else {
      sunHorizX = 1;
      sunHorizY = 0;
    }
  }
  const sunTangX = -sunHorizY;
  const sunTangY = sunHorizX;
  // Upper solar limb sits slightly above geometric solar center (`~+0.0085 rad` semi-diameter + refraction lift).
  const limbZ = Math.max(0.002, Math.min(0.036, sunElevRad + 0.0085));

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

  if (!isGreenFlashInFrustum(fx, fy, fz, tanHalfX, tanHalfY, sunHorizX, sunHorizY, limbZ)) {
    return setGreenFlashResult(scratch, false, 'away-from-sun', sunElevRad, sunVisible, 0);
  }

  const effectiveReducedMotion = override?.reducedMotion ?? reducedMotion;
  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : safeTimeS;
  const wrappedAnimT = floorMod(rawAnimTimeS, 3_600);
  const animPhase = effectiveReducedMotion ? 0 : (wrappedAnimT === 0 ? 0 : wrappedAnimT) * 1.4;
  const seedPhase = mixSeedPhase(ring.seed);
  // Higher blue-cyan dispersion purity at denser atmospheres / crisp horizon grazing.
  const cyanPurity = clamp01(0.55 + 0.45 * airFactor);

  if (out.length >= GREEN_FLASH_UNIFORM_FLOATS) {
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
    // camUp: xyz, limbZ
    out[8] = ux;
    out[9] = uy;
    out[10] = uz;
    out[11] = limbZ;
    // sunBasis: sunHorizX, sunHorizY, sunTangX, sunTangY
    out[12] = sunHorizX;
    out[13] = sunHorizY;
    out[14] = sunTangX;
    out[15] = sunTangY;
    // params: strength, animPhase, seedPhase, maxHdr
    out[16] = strength;
    out[17] = animPhase;
    out[18] = seedPhase;
    out[19] = GREEN_FLASH_MAX_HDR;
    // extra: cyanPurity, sunElevRad, invWidth, invHeight
    out[20] = cyanPurity;
    out[21] = sunElevRad;
    out[22] = 1 / widthPx;
    out[23] = 1 / heightPx;
  }

  return setGreenFlashResult(scratch, true, 'active', sunElevRad, sunVisible, strength);
}
