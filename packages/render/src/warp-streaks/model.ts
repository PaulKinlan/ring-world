// Pure CPU state & uniform packer for `WarpStreaksPass` — pulse-drive boost overdrive
// peripheral speed-lines & relativistic star-streaks (`?flags=warp-streaks`, order 358, Refs #736).
// Zero per-frame heap allocations, strict NaN/Infinity guards, 0-draw fast-skip when walking,
// slow, underground, disabled, or `prefers-reduced-motion: reduce`.
import { PASS_ORDER, type RingSpec } from '@arcward/core';

/** Feature flag gating peripheral pulse-drive warp streaks (`?flags=warp-streaks`). */
export const WARP_STREAKS_FLAG = 'warp-streaks';
/** Render pass order: after all 3D atmosphere/craft passes (356), well before resolve (800). */
export const WARP_STREAKS_PASS_ORDER = PASS_ORDER.clouds + 48;
/** Hue-preserving linear HDR output ceiling matching `WS_MAX_HDR` in `warp-streaks.wgsl`. */
export const WARP_STREAKS_MAX_HDR = 2.6;

/** Uniform buffer size in float32 elements (`4 x vec4f`, strictly 16-byte aligned). */
export const WARP_STREAKS_UNIFORM_FLOATS = 16;
/** Uniform buffer size in bytes (`64 B`). */
export const WARP_STREAKS_UNIFORM_BYTES = WARP_STREAKS_UNIFORM_FLOATS * 4;

/** Speed onset threshold (m/s): speed-lines form strictly above 90 m/s. */
export const WARP_STREAKS_SPEED_THRESHOLD_MPS = 90;
/** Boost overdrive onset threshold: overdrive flares form strictly above 0.25. */
export const WARP_STREAKS_BOOST_THRESHOLD = 0.25;
/** Hard central viewport exclusion radius (NDC): `r < 0.42` is guaranteed strictly `0.0`. */
export const WARP_STREAKS_CENTER_EXCLUSION_RADIUS = 0.42;
/** Default inner fade start radius (`>= 0.42`, keeping central ~50% viewport radius clear). */
export const WARP_STREAKS_INNER_RADIUS = 0.46;
/** Outer peripheral full-flare radius (NDC). */
export const WARP_STREAKS_OUTER_RADIUS = 1.02;
/** Altitude below which the camera is treated as underground (`0`-draw skip). */
export const WARP_STREAKS_UNDERGROUND_H_M = -1.5;

export type WarpStreaksMoveMode = 'walk' | 'glide' | 'flycycle' | 'ship' | 'swim';

export interface WarpStreaksMotionState {
  /** Forward speed in m/s (`> 90` activates peripheral speed-lines). */
  readonly speedMps: number;
  /** Boost overdrive intensity in `[0, 1.5]` (`> 0.25` activates overdrive star-streaks). */
  readonly boost: number;
  /** Explicit underground / cave flag (`true` -> instant 0-draw fast-skip). */
  readonly underground?: boolean;
  /** Optional locomotion mode (`'walk'` / `'swim'` fast-skip cleanly). */
  readonly mode?: WarpStreaksMoveMode;
  /** Optional subtle turn vanishing-point parallax X offset in `[-0.12, 0.12]`. */
  readonly focusOffsetX?: number;
  /** Optional subtle turn vanishing-point parallax Y offset in `[-0.12, 0.12]`. */
  readonly focusOffsetY?: number;
}

export type WarpStreaksSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'reduced-motion'
  | 'underground'
  | 'walking'
  | 'slow'
  | 'zero-viewport'
  | 'invalid-input';

export interface WarpStreaksPackResult {
  readonly active: boolean;
  readonly reason: WarpStreaksSkipReason;
  readonly intensity: number;
  readonly overdriveMix: number;
}

function floorMod(value: number, period: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(period) || period <= 0) return 0;
  const r = ((value % period) + period) % period;
  return r === 0 ? 0 : r;
}

function cleanFinite(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const c = Math.min(Math.max(value, lo), hi);
  return c === 0 ? 0 : c;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x)) return 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Pure zero-allocation uniform packer for `WarpStreaksPass`.
 *
 * Writes `4 x vec4f` (`64 B`) into `out` when active:
 * - `[0..3] params0`: `(intensity, overdriveMix, animPhase, aspect)`
 * - `[4..7] params1`: `(innerRadius, outerRadius, streakDensity, streakSpeed)`
 * - `[8..11] focus`: `(focusOffsetX, focusOffsetY, starTintR, starTintG)`
 * - `[12..15] tint`: `(starTintB, boostRamp, speedRamp, 0)`
 */
export function packWarpStreaksUniformsInto(
  out: Float32Array,
  state: Readonly<WarpStreaksMotionState> | null | undefined,
  ring: Pick<RingSpec, 'star'> | null | undefined,
  viewH: number,
  timeS: number,
  aspect: number,
  reducedMotion: boolean,
  resultOut?: {
    active: boolean;
    reason: WarpStreaksSkipReason;
    intensity: number;
    overdriveMix: number;
  },
): WarpStreaksPackResult {
  const res = resultOut ?? {
    active: false,
    reason: 'slow' as WarpStreaksSkipReason,
    intensity: 0,
    overdriveMix: 0,
  };
  res.active = false;
  res.intensity = 0;
  res.overdriveMix = 0;

  if (out.length < WARP_STREAKS_UNIFORM_FLOATS) {
    res.reason = 'uninitialized';
    return res;
  }

  // Accessibility: prefers-reduced-motion: reduce emits strictly 0 draws (0-byte pixel diff).
  if (reducedMotion) {
    res.reason = 'reduced-motion';
    return res;
  }

  if (!state || typeof state !== 'object' || Array.isArray(state)) {
    res.reason = 'slow';
    return res;
  }

  if (state.mode === 'walk' || state.mode === 'swim') {
    res.reason = 'walking';
    return res;
  }

  if (
    !Number.isFinite(state.speedMps) ||
    !Number.isFinite(state.boost) ||
    !Number.isFinite(viewH) ||
    !Number.isFinite(timeS) ||
    !Number.isFinite(aspect) ||
    aspect <= 0
  ) {
    res.reason = 'invalid-input';
    return res;
  }

  if (state.underground === true || viewH < WARP_STREAKS_UNDERGROUND_H_M) {
    res.reason = 'underground';
    return res;
  }

  const speedMps = Math.max(0, state.speedMps);
  const boost = clamp(state.boost, 0, 1.5);
  if (speedMps <= WARP_STREAKS_SPEED_THRESHOLD_MPS && boost <= WARP_STREAKS_BOOST_THRESHOLD) {
    res.reason = 'slow';
    return res;
  }

  const speedRamp = smoothstep(WARP_STREAKS_SPEED_THRESHOLD_MPS, 460, speedMps);
  const boostRamp = smoothstep(WARP_STREAKS_BOOST_THRESHOLD, 1.0, boost);
  const intensity = clamp(speedRamp * 0.78 + boostRamp * 0.92, 0, 1.4);
  if (intensity <= 0.005) {
    res.reason = 'slow';
    return res;
  }

  const overdriveMix = clamp(boostRamp * 0.85 + smoothstep(320, 720, speedMps) * 0.35, 0, 1);
  const streakSpeed = 2.4 + 4.4 * speedRamp + 5.2 * boostRamp;
  // Wrap animation phase cleanly into [0, 256) so float32 fract() never loses precision.
  const wrappedTime = floorMod(timeS, 256);
  const animPhase = floorMod(wrappedTime * streakSpeed, 256);

  const safeAspect = clamp(aspect, 0.25, 4.0);
  const focusX = clamp(cleanFinite(state.focusOffsetX ?? 0, 0), -0.12, 0.12);
  const focusY = clamp(cleanFinite(state.focusOffsetY ?? 0, 0), -0.12, 0.12);

  const starRgb = ring?.star?.colorRGB;
  const tintR = clamp(starRgb?.[0] ?? 1.0, 0.3, 1.5);
  const tintG = clamp(starRgb?.[1] ?? 0.96, 0.3, 1.5);
  const tintB = clamp(starRgb?.[2] ?? 0.92, 0.3, 1.5);

  out[0] = intensity;
  out[1] = overdriveMix;
  out[2] = animPhase;
  out[3] = safeAspect;

  out[4] = WARP_STREAKS_INNER_RADIUS;
  out[5] = WARP_STREAKS_OUTER_RADIUS;
  out[6] = 64.0;
  out[7] = streakSpeed;

  out[8] = focusX;
  out[9] = focusY;
  out[10] = tintR;
  out[11] = tintG;

  out[12] = tintB;
  out[13] = boostRamp;
  out[14] = speedRamp;
  out[15] = 0;

  res.active = true;
  res.reason = 'ok';
  res.intensity = intensity;
  res.overdriveMix = overdriveMix;
  return res;
}
