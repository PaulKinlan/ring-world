// Pure CPU fast-skip gates, conservative solar-cone frustum check, dual-habitat Option B cylinder
// window mask, orthonormal solar tangent frame, left-handed Arcward camera basis, and uniform packing
// for `?flags=tangent-halo`.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { clampSkyBasinHeightM } from '../sky/geometry.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder } from '../sky/oneill.ts';
import {
  TANGENT_HALO_MAX_HDR,
  TANGENT_HALO_MIN_SUN_ELEV_RAD,
  TANGENT_HALO_MIN_SUN_VISIBLE,
  TANGENT_HALO_UNIFORM_FLOATS,
  TANGENT_HALO_VACUUM_DENSITY,
  type TangentHaloDebugOverride,
  type TangentHaloMode,
  type TangentHaloSkipReason,
} from './types.ts';

export interface TangentHaloPackResult {
  active: boolean;
  reason: TangentHaloSkipReason;
  mode: TangentHaloMode | null;
  bandPairs: number;
  sunElevRad: number;
  circumMorph: number;
  strength: number;
}

export interface TangentHaloScratch {
  readonly light: ReturnType<typeof createLightSample>;
  readonly result: TangentHaloPackResult;
}

export function createTangentHaloScratch(): TangentHaloScratch {
  return {
    light: createLightSample(),
    result: {
      active: false,
      reason: 'uninitialized',
      mode: null,
      bandPairs: 0,
      sunElevRad: 0,
      circumMorph: 0,
      strength: 0,
    },
  };
}

function writeTangentHaloResult(
  out: TangentHaloPackResult,
  active: boolean,
  reason: TangentHaloSkipReason,
  mode: TangentHaloMode | null,
  bandPairs: number,
  sunElevRad: number,
  circumMorph: number,
  strength: number,
): TangentHaloPackResult {
  out.active = active;
  out.reason = reason;
  out.mode = mode;
  out.bandPairs = bandPairs;
  out.sunElevRad = sunElevRad;
  out.circumMorph = circumMorph;
  out.strength = strength;
  return out;
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp01(v: number): number {
  return Math.max(0, Math.min(1, v));
}

function smoothstepTH(lo: number, hi: number, x: number): number {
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
  return (Number(mixed & 0xffffffn) / 0x1000000) * Math.PI * 2;
}

/**
 * Returns the Option B O'Neill window-band pair count for a capped cylinder, matching
 * `windowBandPairCount` for finite `bands >= 2` (capped at 12) while also honoring a
 * defaulted/non-finite `bands` on `'oneill-banded-v1'` (`3` pairs).
 */
export function tangentHaloOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || !isCappedCylinder(ring)) return 0;
  const bands = ring.bands;
  if (typeof bands === 'number' && Number.isFinite(bands)) {
    const n = Math.floor(bands);
    if (n < 2) return 0;
    return Math.min(12, n % 2 === 0 ? n / 2 : n);
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Overflow-safe circumferential `s` wrap (stays finite even when `ts0 = 1e305` would overflow
 * `ts0 * TILE_BASE_M`).
 */
export function wrapTangentHaloAbsS(
  pos: Readonly<{ ts0?: number; s?: number }>,
  circM: number,
): number {
  if (!Number.isFinite(circM) || !(circM > 0)) return 0;
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const direct = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(direct)) {
    const w = floorMod(direct, circM);
    return Number.isFinite(w) ? w || 0 : 0;
  }
  const tileStep = floorMod(TILE_BASE_M, circM);
  const tsMod = floorMod(ts0, circM);
  const sMod = floorMod(s, circM);
  const w = floorMod(tsMod * tileStep + sMod, circM);
  return Number.isFinite(w) ? w || 0 : 0;
}

/**
 * Pure Option B glass window-strip mask matching `tangent-halo.wgsl`'s `thWindowMask(sNorm, bandPairs)` verbatim:
 * - On Option B (`bandPairs >= 1`, normalizing even `6` & odd `3` bands -> `3L+3W`), returns `> 0`
 *   strictly on transparent glass window strips (`fract(sNorm * bandPairs) in (0.515..0.985)`)
 *   and exact `0.0` across all opaque land strips `[0.0, 0.5]`.
 */
export function tangentHaloWindowMask(sNorm: number, bandPairs: number): number {
  if (!(bandPairs >= 0.5) || !Number.isFinite(sNorm)) return 0;
  const ph = floorMod(sNorm * bandPairs, 1);
  return smoothstepTH(0.515, 0.565, ph) * (1 - smoothstepTH(0.935, 0.985, ph));
}

/**
 * Conservative frustum cone visibility check for the `<= 44°` (`0.77 rad`) solar tangent-arc / circumscribed-halo cone.
 * Returns `false` ONLY when mathematically guaranteed that no frustum ray can enter the active solar halo cone.
 */
export function isTangentHaloInFrustum(
  fx: number,
  fy: number,
  fz: number,
  tanHalfX: number,
  tanHalfY: number,
  sdx: number,
  sdy: number,
  sdz: number,
): boolean {
  if (
    !Number.isFinite(fx) ||
    !Number.isFinite(fy) ||
    !Number.isFinite(fz) ||
    !Number.isFinite(tanHalfX) ||
    !Number.isFinite(tanHalfY) ||
    !Number.isFinite(sdx) ||
    !Number.isFinite(sdy) ||
    !Number.isFinite(sdz)
  ) {
    return false;
  }
  const frustumHalfDiag = Math.atan(Math.hypot(tanHalfX, tanHalfY));
  // Active halo shader cone is `acos(0.72) = 0.767 rad (~44°)`; add `0.03 rad` safety margin.
  const haloConeRad = 0.8;
  const dot = Math.max(-1, Math.min(1, fx * sdx + fy * sdy + fz * sdz));
  return Math.acos(dot) <= frustumHalfDiag + haloConeRad;
}

/**
 * Pure fast-skip classifier + dual-habitat (Open Ring + O'Neill Option B Window Sky) uniform packer (`out.length >= 40`).
 * - Option A solid cylinders (`ends === 'caps' && bands <= 1`), `wrecked`, airless vacuum (`density <= 0.02`),
 *   night/below-horizon (`sunElevRad <= 0.03 || sunVisible <= 0.05`), cameras looking away from the solar cone (`away`),
 *   zero viewports, invalid views, and disabled overrides return `active: false` (`0` GPU draws).
 */
export function packTangentHaloInto(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState>,
  lightTimeS: number,
  widthPx: number,
  heightPx: number,
  reducedMotion: boolean,
  override: TangentHaloDebugOverride | null,
  scratch: TangentHaloScratch,
  out: Float32Array,
  cylinderSources: boolean,
): TangentHaloPackResult {
  if (!ring || typeof ring !== 'object') {
    return writeTangentHaloResult(scratch.result, false, 'uninitialized', null, 0, 0, 0, 0);
  }
  if (isWreckedRing(ring)) {
    return writeTangentHaloResult(scratch.result, false, 'wrecked', null, 0, 0, 0, 0);
  }

  const capped = isCappedCylinder(ring);
  const bandPairs = capped ? tangentHaloOneillBandPairCount(ring) : 0;
  if (capped && bandPairs < 1) {
    return writeTangentHaloResult(scratch.result, false, 'option-a', null, 0, 0, 0, 0);
  }
  const mode: TangentHaloMode = capped ? 'oneill-option-b' : 'open-ring';

  const density = finiteOr(ring.atmosphere?.density, 1);
  if (density <= TANGENT_HALO_VACUUM_DENSITY) {
    return writeTangentHaloResult(scratch.result, false, 'vacuum', mode, bandPairs, 0, 0, 0);
  }
  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return writeTangentHaloResult(scratch.result, false, 'zero-viewport', mode, bandPairs, 0, 0, 0);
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
    return writeTangentHaloResult(scratch.result, false, 'invalid-view', mode, bandPairs, 0, 0, 0);
  }

  const effectiveReducedMotion = override?.reducedMotion ?? reducedMotion;
  const camAbsS = wrapTangentHaloAbsS(view, ring.circumferenceM);
  const safeLightTimeS = effectiveReducedMotion || !Number.isFinite(lightTimeS) ? 0 : lightTimeS;
  frameLightAtInto(ring, camAbsS, view.u, safeLightTimeS, scratch.light, cylinderSources);

  const rawSunX = finiteOr(scratch.light.sunDirLocal[0], 1);
  const rawSunY = finiteOr(scratch.light.sunDirLocal[1], 0);
  const rawSunZ = Math.max(-1, Math.min(1, finiteOr(scratch.light.sunDirLocal[2], 0)));
  const computedElevRad = Math.asin(rawSunZ);
  const sunElevRad =
    override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
      ? Math.max(-Math.PI * 0.5, Math.min(Math.PI * 0.5, override.sunElevRad))
      : computedElevRad;
  const sunVisible =
    override?.sunVisible !== undefined && Number.isFinite(override.sunVisible)
      ? clamp01(override.sunVisible)
      : clamp01(finiteOr(scratch.light.sunVisible, 0));

  if (sunElevRad <= TANGENT_HALO_MIN_SUN_ELEV_RAD || sunVisible <= TANGENT_HALO_MIN_SUN_VISIBLE) {
    return writeTangentHaloResult(
      scratch.result,
      false,
      'night',
      mode,
      bandPairs,
      sunElevRad,
      0,
      0,
    );
  }

  // Build unit sunDir honoring optional `sunAzimuthRad` & `sunElevRad` overrides cleanly.
  let azX: number;
  let azY: number;
  if (override?.sunAzimuthRad !== undefined && Number.isFinite(override.sunAzimuthRad)) {
    azX = Math.cos(override.sunAzimuthRad);
    azY = Math.sin(override.sunAzimuthRad);
  } else {
    const hLen = Math.hypot(rawSunX, rawSunY);
    if (hLen > 1e-5) {
      azX = rawSunX / hLen;
      azY = rawSunY / hLen;
    } else {
      azX = 1;
      azY = 0;
    }
  }
  const cosElev = Math.cos(sunElevRad);
  const sinElev = Math.sin(sunElevRad);
  const sdx = azX * cosElev;
  const sdy = azY * cosElev;
  const sdz = sinElev;

  // Orthonormal solar tangent basis `(sunDir, sunRight, sunUp)`:
  // `sunRight` is horizontal perpendicular to solar azimuth; `sunUp` points zenithward perpendicular to `sunDir`.
  const srX = -azY;
  const srY = azX;
  const srZ = 0;
  const suX = -azX * sinElev;
  const suY = -azY * sinElev;
  const suZ = cosElev;

  const strengthScale =
    override?.strength !== undefined && Number.isFinite(override.strength)
      ? clamp01(override.strength)
      : 1;
  const airFactor = clamp01((density - TANGENT_HALO_VACUUM_DENSITY) / 0.98);
  const elevEnv =
    smoothstepTH(TANGENT_HALO_MIN_SUN_ELEV_RAD, 0.14, sunElevRad) *
    (1 - 0.35 * smoothstepTH(1.15, 1.48, sunElevRad));
  const visEnv = smoothstepTH(TANGENT_HALO_MIN_SUN_VISIBLE, 0.35, sunVisible);
  const strength = clamp01(elevEnv * visEnv * (0.48 + 0.52 * airFactor) * strengthScale);

  if (strength <= 1e-4) {
    return writeTangentHaloResult(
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

  if (!isTangentHaloInFrustum(fx, fy, fz, tanHalfX, tanHalfY, sdx, sdy, sdz)) {
    return writeTangentHaloResult(scratch.result, false, 'away', mode, bandPairs, sunElevRad, 0, 0);
  }

  // Smooth morph from low-sun gull-wing V-cusp (`sunElevRad < 0.50`) to high-sun circumscribed oval (`>= 0.55`).
  const circumMorph = smoothstepTH(0.42, 0.62, sunElevRad);

  const rawAnimTimeS =
    override?.timeS !== undefined && Number.isFinite(override.timeS) ? override.timeS : lightTimeS;
  const animPhase = effectiveReducedMotion ? 0 : floorMod(rawAnimTimeS, 3_600) * 0.6;
  const seedPhase = mixSeedPhase(ring.seed);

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

  if (out.length >= TANGENT_HALO_UNIFORM_FLOATS) {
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
    // sunDir: xyz, circumMorph (0 = gull-wing V-cusp, 1 = circumscribed oval)
    out[12] = sdx;
    out[13] = sdy;
    out[14] = sdz;
    out[15] = circumMorph;
    // sunRight: xyz, strength
    out[16] = srX;
    out[17] = srY;
    out[18] = srZ;
    out[19] = strength;
    // sunUp: xyz, bandPairs
    out[20] = suX;
    out[21] = suY;
    out[22] = suZ;
    out[23] = bandPairs;
    // cyl0: rc, cCyl, u0OverR, halfWOverR
    out[24] = rc;
    out[25] = cCyl;
    out[26] = u0OverR;
    out[27] = halfWOverR;
    // cyl1: camSNorm, animPhase, seedPhase, maxHdr
    out[28] = camSNorm;
    out[29] = animPhase;
    out[30] = seedPhase;
    out[31] = TANGENT_HALO_MAX_HDR;
    // extra: sunElevRad, invWidth, invHeight, reserved
    out[32] = sunElevRad;
    out[33] = 1 / widthPx;
    out[34] = 1 / heightPx;
    out[35] = 0;
    // pad
    out[36] = 0;
    out[37] = 0;
    out[38] = 0;
    out[39] = 0;
  }

  return writeTangentHaloResult(
    scratch.result,
    true,
    'active',
    mode,
    bandPairs,
    sunElevRad,
    circumMorph,
    strength,
  );
}
