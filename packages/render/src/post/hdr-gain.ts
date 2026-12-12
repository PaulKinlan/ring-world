// The HDR highlight gain (docs/design/42-hdr-sky.md): the formula the tone map shader
// uses, and the CPU side of its two comfort limits. Pure: no GPU, no clock.
//
//   t    = smoothstep(1, 4, log2(L))          L: exposed scene luminance, 1 is scene white
//   gain = 1 + (H - 1) * t * limit            H: the hdrHeadroom dial, 1..4
//
// `limit` is what this file computes each frame: areaLimit * flashLimit, rate limited.
import { clampHdrHeadroom } from '@arcward/core';

/** Stops over scene white where the gain starts (below it the gain is exactly 1). */
export const HDR_GAIN_STOPS_START = 1;
/** Stops over scene white where the gain reaches the full headroom. */
export const HDR_GAIN_STOPS_FULL = 4;
/** Share of the frame that may be boosted with no reduction: headroom is for small things. */
export const HDR_AREA_FREE = 0.05;
/** Share of the frame boosted at which the gain is fully eased back to 1. */
export const HDR_AREA_FULL = 0.1;
/** The limit falls at most this much per second (so 1 to 0 takes half a second). */
export const HDR_LIMIT_FALL_PER_S = 2;
/** The limit rises at most this much per second, so headroom never pulses. */
export const HDR_LIMIT_RISE_PER_S = 1;
/** With "soften flashes" on, seconds after a flash during which the gain stays 1. */
export const HDR_FLASH_HOLD_S = 2;
/** Longest frame time taken at face value; a hitch must not jump the limit. */
const MAX_DT_S = 0.1;

function smoothstep(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/**
 * The gain for one pixel, as the shader computes it. `luminance` is the exposed scene
 * luminance that goes into the filmic curve. Exactly 1 when the headroom is off, the
 * limit is 0, or the pixel is not more than one stop over white.
 */
export function hdrGain(luminance: number, headroom: number, limit: number): number {
  const h = clampHdrHeadroom(headroom);
  const l = Number.isFinite(limit) ? Math.min(1, Math.max(0, limit)) : 0;
  if (h <= 1 || l <= 0 || !(luminance > 0)) return 1;
  const t = smoothstep(HDR_GAIN_STOPS_START, HDR_GAIN_STOPS_FULL, Math.log2(luminance));
  return 1 + (h - 1) * t * l;
}

/** The exposure histogram, as read back from the GPU, and how to place it. */
export interface HdrHistogram {
  /** Pixel counts per bin, bins evenly spaced in log2 scene luminance. */
  readonly bins: ArrayLike<number>;
  readonly minLog2Lum: number;
  readonly maxLog2Lum: number;
  /** Scene luminance times this is the exposed luminance the tone map sees. */
  readonly exposure: number;
}

/** Share of the metered pixels that the gain would touch (more than one stop over white). */
export function boostedFraction(h: HdrHistogram | null): number {
  if (!h) return 0;
  const n = h.bins.length;
  const range = h.maxLog2Lum - h.minLog2Lum;
  if (n === 0 || !(range > 0) || !(h.exposure > 0) || !Number.isFinite(h.exposure)) return 0;
  // Exposed log2 luminance above HDR_GAIN_STOPS_START, in bin units.
  const edge = ((HDR_GAIN_STOPS_START - Math.log2(h.exposure) - h.minLog2Lum) / range) * n;
  let total = 0;
  let above = 0;
  for (let i = 0; i < n; i++) {
    const c = h.bins[i] ?? 0;
    if (!(c > 0)) continue;
    total += c;
    if (i >= edge) above += c;
    else if (i + 1 > edge) above += c * (i + 1 - edge);
  }
  return total > 0 ? above / total : 0;
}

/** 1 while highlights are small, easing to 0 when a tenth of the frame would be boosted. */
export function areaLimitFor(fraction: number): number {
  if (!Number.isFinite(fraction)) return 0;
  return 1 - smoothstep(HDR_AREA_FREE, HDR_AREA_FULL, fraction);
}

export interface HdrGainState {
  /** areaLimit * flashLimit after rate limiting, 0..1: what the shader multiplies by. */
  limit: number;
  /** The last area limit target, kept while no new histogram has arrived. */
  areaTarget: number;
  /** Seconds left of the "soften flashes" hold. */
  flashHoldS: number;
}

/** Starts at 0, so the gain fades in when HDR is switched on. */
export function createHdrGainState(): HdrGainState {
  return { limit: 0, areaTarget: 1, flashHoldS: 0 };
}

export interface HdrGainOptions {
  /** The player's "soften flashes" setting (design 30). */
  readonly softenFlashes?: boolean;
}

/**
 * Advances the limit by one frame, in place, and returns `state`.
 * - `histogram`: the latest exposure histogram, or null if none has been read back yet
 *   (the area limit then holds its last value).
 * - `flashActive`: the flash limiter is holding a frame back right now. The gain is forced
 *   to 1 at once: a flash is never brighter in HDR than it is today.
 * - `dtS`: seconds since the last frame.
 */
export function hdrGainState(
  state: HdrGainState,
  histogram: HdrHistogram | null,
  flashActive: boolean,
  dtS: number,
  options?: HdrGainOptions,
): HdrGainState {
  const dt = Number.isFinite(dtS) && dtS > 0 ? Math.min(dtS, MAX_DT_S) : 0;
  if (histogram) state.areaTarget = areaLimitFor(boostedFraction(histogram));

  if (flashActive) {
    // Safety before smoothness: no rate limit on the way down for a flash.
    state.limit = 0;
    state.flashHoldS = options?.softenFlashes ? HDR_FLASH_HOLD_S : 0;
    return state;
  }
  if (state.flashHoldS > 0) {
    state.flashHoldS = Math.max(0, state.flashHoldS - dt);
    state.limit = 0;
    return state;
  }

  const target = state.areaTarget;
  const current = Number.isFinite(state.limit) ? state.limit : 0;
  const next =
    target > current
      ? Math.min(target, current + HDR_LIMIT_RISE_PER_S * dt)
      : Math.max(target, current - HDR_LIMIT_FALL_PER_S * dt);
  state.limit = Math.min(1, Math.max(0, next));
  return state;
}
