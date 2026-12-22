// Limits and inputs for the ring pulse pass (docs/tasks/render-ring-pulse.md, design 82).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag (`?flags=ring-pulse`). */
export const RING_PULSE_FLAG = 'ring-pulse';
/** After the atmosphere, clouds and signal fires, before the resolve; an order no other pass uses. */
export const RING_PULSE_PASS_ORDER = PASS_ORDER.clouds + 92;
/** Quads along each half of the ring. */
export const RING_PULSE_SEGMENTS = 256;
/**
 * Brightest the front gets, as exposed luminance where 1.0 is scene white. Just under the 2.0
 * where the HDR highlight gain (design 42) starts, as signal fires are.
 */
export const RING_PULSE_PEAK_EXPOSED_LUMINANCE = 1.8;
/** How much of that is left in full daylight. */
export const RING_PULSE_DAY_GAIN = 0.6;
/** How much of the daylight behind it a pulse takes away, so that its colour shows. */
export const RING_PULSE_DAY_COVER = 0.75;
/** Seconds the glow is still drawn after the front has come home. */
export const RING_PULSE_AFTERGLOW_S = 7;

export interface RingPulseInput {
  /** Absolute distance along the ring of the place the light left from, metres. */
  readonly originS: number;
  /** Seconds the trip takes on screen, from leaving to coming home. */
  readonly playS: number;
  /** Seconds since the light left, when it is handed over late. 0 when absent. */
  readonly ageS?: number;
}
