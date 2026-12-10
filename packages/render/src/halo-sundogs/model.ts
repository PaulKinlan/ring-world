// Deterministic 22-degree solar ice halo, twin prismatic parhelia (sun dogs) & upper tangent arc
// optics model (`?flags=halo-sundogs`, unused order 360 = PASS_ORDER.clouds + 50).
// Exact left-handed Arcward camera basis matching `frame/camera.ts` (`camRight = (-sin(yaw), cos(yaw), 0)`),
// strict 0-draw fast-skips, O'Neill cylinder Option A/B awareness, and zero per-frame allocations.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
import { isCappedCylinder } from '../sky/oneill.ts';

/** Feature flag gating 22-degree solar ice halo & twin parhelia sun dogs (`?flags=halo-sundogs`). */
export const HALO_SUNDOGS_FLAG = 'halo-sundogs';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 50 = 360` (strictly after `anticrepuscular-rays`
 * `359` and strictly before `PASS_ORDER.resolve` `800`).
 */
export const HALO_SUNDOGS_PASS_ORDER = PASS_ORDER.clouds + 50; // 360

/** 48-segment angular halo annulus mesh (48 * 6 = 288 vertices, 1 draw call). */
export const HALO_SUNDOGS_ANNULUS_SEGMENTS = 48;
export const HALO_SUNDOGS_VERTEX_COUNT = HALO_SUNDOGS_ANNULUS_SEGMENTS * 6;
/** 7 x vec4<f32> = 112 bytes per uniform block. */
export const HALO_SUNDOGS_UNIFORM_FLOATS = 28;
export const HALO_SUNDOGS_UNIFORM_BYTES = HALO_SUNDOGS_UNIFORM_FLOATS * 4;
/** Minimum atmospheric density below which no high-altitude cirrus ice crystals exist. */
export const HALO_SUNDOGS_MIN_DENSITY = 0.02;
/** Storm overcast threshold above which thick low clouds hide high-altitude ice halos. */
export const HALO_SUNDOGS_MAX_OVERCAST = 0.85;
/** WCAG-calm additive HDR radiance cap. */
export const HALO_SUNDOGS_MAX_HDR = 0.35;
/** Minimum solar elevation (rad) above horizon for visible 22-deg halo & sun dogs. */
export const HALO_SUNDOGS_MIN_SUN_ELEV_RAD = 0.01;
/** Minimum solar visibility fraction for crisp prismatic refraction. */
export const HALO_SUNDOGS_MIN_SUN_VIS = 0.08;
/** 22-degree hexagonal ice-crystal minimum deviation angle in radians. */
export const HALO_22_DEG_RAD = (22.0 * Math.PI) / 180;

export type HaloSundogsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'cylinder-enclosed'
  | 'night'
  | 'overcast'
  | 'away-from-sun'
  | 'zero-viewport';

export interface HaloSundogsPassStats {
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: HaloSundogsSkipReason;
  lastStrength: number;
  usedF16: boolean;
  lastUploadedBytes: number;
}

export interface HaloSundogsPackInput {
  ring: RingSpec | null | undefined;
  view: Readonly<ViewState>;
  width: number;
  height: number;
  sunDir: readonly [number, number, number];
  sunVisible: number;
  overcast: number;
  timeS: number;
  active: boolean;
  reducedMotion: boolean;
}

export interface HaloSundogsPackResult {
  skipReason: HaloSundogsSkipReason;
  strength: number;
}

function writeResult(
  resultOut: HaloSundogsPackResult | undefined,
  skipReason: HaloSundogsSkipReason,
  strength: number,
): HaloSundogsPackResult {
  if (resultOut) {
    resultOut.skipReason = skipReason;
    resultOut.strength = strength;
    return resultOut;
  }
  return { skipReason, strength };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Returns the Option B O'Neill window-band pair count for a capped cylinder, matching
 * `windowBandPairCount` for finite `bands >= 2` (capped at 12) while also honoring a
 * defaulted/non-finite `bands` on `'oneill-banded-v1'` (`3` pairs).
 */
export function haloSundogsOneillBandPairCount(ring: RingSpec | null | undefined): number {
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
export function wrapHaloSundogsAbsS(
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
 * Evaluates fast-skip gates guaranteeing `0` GPU work when inactive, airless, wrecked,
 * enclosed inside a solid-hull O'Neill Option A cylinder (`ends === 'caps' && bands <= 1`),
 * night, heavy storm overcast, or zero viewport.
 */
export function haloSundogsSkipReason(
  ring: RingSpec | null | undefined,
  sunElevRad: number,
  sunVisible: number,
  overcast: number,
  active = true,
): HaloSundogsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= HALO_SUNDOGS_MIN_DENSITY) return 'vacuum';
  // Solid-hull Option A O'Neill cylinders have no open cirrus sky; Option B (bands >= 2) has open glass strips.
  if (isCappedCylinder(ring) && haloSundogsOneillBandPairCount(ring) <= 0) {
    return 'cylinder-enclosed';
  }
  const safeOvercast = Number.isFinite(overcast) ? clamp(overcast, 0, 1) : 0;
  if (safeOvercast >= HALO_SUNDOGS_MAX_OVERCAST) return 'overcast';
  const safeVis = Number.isFinite(sunVisible) ? clamp(sunVisible, 0, 1) : 0;
  const safeElev = Number.isFinite(sunElevRad) ? sunElevRad : -1;
  if (safeVis <= HALO_SUNDOGS_MIN_SUN_VIS || safeElev <= HALO_SUNDOGS_MIN_SUN_ELEV_RAD) {
    return 'night';
  }
  return 'ok';
}

/**
 * Packs 112-byte uniform block for `HaloSundogsPass` using the exact left-handed Arcward
 * camera basis (`camRight = (-sin(yaw), cos(yaw), 0)`). Allocates zero objects when `resultOut`
 * is provided (or returns a tiny status value).
 */
export function packHaloSundogsInto(
  input: Readonly<HaloSundogsPackInput>,
  out: Float32Array,
  resultOut?: HaloSundogsPackResult,
): HaloSundogsPackResult {
  if (out.length < HALO_SUNDOGS_UNIFORM_FLOATS) {
    return writeResult(resultOut, 'uninitialized', 0);
  }
  if (!(input.width > 0) || !(input.height > 0)) {
    return writeResult(resultOut, 'zero-viewport', 0);
  }

  const rawSx = input.sunDir[0] ?? 1;
  const rawSy = input.sunDir[1] ?? 0;
  const rawSz = input.sunDir[2] ?? 0.3;
  const sLen = Math.hypot(rawSx, rawSy, rawSz);
  if (!Number.isFinite(sLen) || sLen <= 1e-5) {
    return writeResult(resultOut, 'night', 0);
  }
  const sx = rawSx / sLen;
  const sy = rawSy / sLen;
  const sz = clamp(rawSz / sLen, -1, 1);
  const sunElevRad = Math.asin(sz);

  const skip = haloSundogsSkipReason(
    input.ring,
    sunElevRad,
    input.sunVisible,
    input.overcast,
    input.active,
  );
  if (skip !== 'ok' || !input.ring) {
    return writeResult(resultOut, skip, 0);
  }

  const yaw = Number.isFinite(input.view.yaw) ? input.view.yaw : 0;
  const pitch = Number.isFinite(input.view.pitch) ? clamp(input.view.pitch, -1.55, 1.55) : 0;
  const fovRad = Number.isFinite(input.view.fovRad) ? clamp(input.view.fovRad, 0.25, 2.4) : 1.1;

  const cy = Math.cos(yaw);
  const syaw = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);

  // Exact left-handed Arcward camera basis matching `packages/render/src/frame/camera.ts`.
  const fx = cp * cy;
  const fy = cp * syaw;
  const fz = sp;
  const rx = -syaw;
  const ry = cy;
  const rz = 0;
  // camUp = cross(camFwd, camRight) = (-sp * cy, -sp * sy, cp) in Arcward's left-handed frame.
  const ux = -sp * cy;
  const uy = -sp * sy;
  const uz = cp;

  const aspect = input.width / input.height;
  const tanHalfFov = Math.tan(fovRad * 0.5);
  const halfDiagFov = Math.atan(tanHalfFov * Math.hypot(aspect, 1));

  // Conservative frustum cull: skip with 0 draws if the 22-deg halo + parhelia outer tail (~30 deg)
  // lies completely outside the camera frustum.
  const cosToSun = fx * sx + fy * sy + fz * sz;
  const minDot = Math.cos(Math.min(Math.PI, 0.54 + halfDiagFov));
  if (cosToSun < minDot) {
    return writeResult(resultOut, 'away-from-sun', 0);
  }

  // Climate, altitude & thin-cirrus prominence: peaks at high altitude & crisp cool skies.
  const elevFade = smoothstep(HALO_SUNDOGS_MIN_SUN_ELEV_RAD, 0.14, sunElevRad);
  const visFade = smoothstep(HALO_SUNDOGS_MIN_SUN_VIS, 0.45, clamp(input.sunVisible, 0, 1));
  const overcastFade = 1 - smoothstep(0.18, HALO_SUNDOGS_MAX_OVERCAST, clamp(input.overcast, 0, 1));
  const camH = Number.isFinite(input.view.h) ? Math.max(0, input.view.h) : 0;
  const altBoost = 0.68 + 0.32 * smoothstep(80, 900, camH);
  const lum = input.ring.star?.luminositySun ?? 1;
  const coolBoost = 0.85 + 0.15 * (1 - smoothstep(0.6, 1.5, Number.isFinite(lum) ? lum : 1));
  const densityGain = smoothstep(
    HALO_SUNDOGS_MIN_DENSITY,
    0.4,
    input.ring.atmosphere?.density ?? 1,
  );
  const strength = clamp(
    elevFade * visFade * overcastFade * altBoost * coolBoost * densityGain,
    0,
    1,
  );
  if (strength <= 0.005) {
    return writeResult(resultOut, 'overcast', 0);
  }

  // Real hexagonal plate crystal parhelia spread slightly wider than 22 deg as solar elevation increases.
  const parheliaAzRad = HALO_22_DEG_RAD + 0.14 * sunElevRad * sunElevRad;
  // Parhelia are brightest at low-to-mid sun (< 45 deg), fading gently near zenith.
  const parheliaGain = 1 - smoothstep(0.52, 1.05, sunElevRad);
  // Upper tangent arc peaks at low-to-moderate sun (0.04..0.65 rad).
  const upperArcGain =
    smoothstep(0.02, 0.14, sunElevRad) * (1 - smoothstep(0.55, 0.95, sunElevRad));

  const starRgb = input.ring.star?.colorRGB;
  const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.6, 1.4) : 1;
  const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.6, 1.4) : 1;
  const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.6, 1.4) : 1;

  // Horizontal unit axis perpendicular to sun azimuth for locating twin parhelia on the parhelic circle.
  const horizSunLen = Math.hypot(sx, sy);
  const sunRightX = horizSunLen > 1e-4 ? -sy / horizSunLen : rx;
  const sunRightY = horizSunLen > 1e-4 ? sx / horizSunLen : ry;

  const animTimeS =
    input.reducedMotion || !Number.isFinite(input.timeS) ? 0 : floorMod(input.timeS, 3600);

  const invTanHalfFov = 1 / tanHalfFov;
  const invTanHalfFovAspect = invTanHalfFov / aspect;

  // vec4[0]: camFwd.xyz, invTanHalfFov
  out[0] = fx;
  out[1] = fy;
  out[2] = fz;
  out[3] = invTanHalfFov;
  // vec4[1]: unit camRight.xyz, invTanHalfFovAspect
  out[4] = rx;
  out[5] = ry;
  out[6] = rz;
  out[7] = invTanHalfFovAspect;
  // vec4[2]: unit camUp.xyz, aspect
  out[8] = ux;
  out[9] = uy;
  out[10] = uz;
  out[11] = aspect;
  // vec4[3]: sunDir.xyz, sunElevRad
  out[12] = sx;
  out[13] = sy;
  out[14] = sz;
  out[15] = sunElevRad;
  // vec4[4]: params (strength, animTimeS, maxHdr, parheliaAzRad)
  out[16] = strength;
  out[17] = animTimeS;
  out[18] = HALO_SUNDOGS_MAX_HDR;
  out[19] = parheliaAzRad;
  // vec4[5]: starColor.rgb, parheliaGain
  out[20] = starR;
  out[21] = starG;
  out[22] = starB;
  out[23] = parheliaGain;
  // vec4[6]: sunRight.xy, upperArcGain, reserved
  out[24] = sunRightX;
  out[25] = sunRightY;
  out[26] = upperArcGain;
  out[27] = 0;

  return writeResult(resultOut, 'ok', strength);
}
