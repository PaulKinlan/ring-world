// Limits and inputs for the signal fires pass (docs/tasks/render-signal-fires.md, design 52).
import { PASS_ORDER, type RingPos } from '@arcward/core';
import { SHELTER_HEARTH_MAX_DIST_M } from '../shelter-hearth/types.ts';

/** Feature flag (`?flags=signal-fires`). */
export const SIGNAL_FIRES_FLAG = 'signal-fires';
/** After the atmosphere and clouds, before the resolve; an order no other pass uses. */
export const SIGNAL_FIRES_PASS_ORDER = PASS_ORDER.clouds + 90;

/** Fires drawn as real fires (flame, glow, smoke) at once. */
export const SIGNAL_FIRES_MAX_NEAR = 4;
/** How far away a fire is still drawn as a fire: the reach of the hearth effect. */
export const SIGNAL_FIRES_NEAR_MAX_DISTANCE_M = SHELTER_HEARTH_MAX_DIST_M;
/** Points on the arch after clustering. */
export const SIGNAL_FIRES_MAX_FAR = 2048;
/** Floats per far point: along-ring metres from the anchor, across metres from it, height, brightness. */
export const SIGNAL_FIRES_FAR_FLOATS = 4;
/** The camera may move this far before the far points are packed again, metres. */
export const SIGNAL_FIRES_REANCHOR_M = 250;

/**
 * Brightest a point on the arch gets, as exposed luminance where 1.0 is scene white.
 * The HDR highlight gain (design 42) starts one stop over white (2.0), so a fire stays just
 * under it and is never boosted.
 */
export const SIGNAL_FIRES_PEAK_EXPOSED_LUMINANCE = 1.8;
/** How much of that is left in daylight: faint, but there. */
export const SIGNAL_FIRES_DAY_FAINT = 0.12;
/** Point radius in pixels at 1080 lines; scales with the picture height. */
export const SIGNAL_FIRES_POINT_RADIUS_PX = 1.6;

export interface SignalFireRenderInput {
  readonly pos: RingPos;
  /** 0 (embers) to 1 (full). Default 1. */
  readonly strength?: number;
}
