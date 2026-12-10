// Types & constants for Ice-Crystal Vertical Sun Pillars, Circumzenithal Arc & Aviation Subsun (`?flags=sun-pillars`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=sun-pillars`). */
export const SUN_PILLARS_FLAG = 'sun-pillars';

/**
 * Pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `CraftSonicConePass` (347), `SkyTrailsPass`/`ChordArcPass` (348),
 * and `ExplorerAvatarsPass` (349), coalescing cleanly into `ctx.sharedColorPass`
 * (both depthless and read-only-depth).
 */
export const SUN_PILLARS_PASS_ORDER = PASS_ORDER.clouds + 53; // 363

/** 7 × vec4<f32> = 28 floats = 112 bytes uniform buffer layout. */
export const SUN_PILLARS_UNIFORM_FLOATS = 28;
export const SUN_PILLARS_UNIFORM_BYTES = SUN_PILLARS_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum worlds fast-skip with 0 GPU draws. */
export const SUN_PILLARS_VACUUM_DENSITY = 0.02;
/** Solar elevation lower bound (rad, ~-3.4°) below which deep night fast-skips with 0 draws. */
export const SUN_PILLARS_MIN_SUN_ELEV_RAD = -0.06;
/** Solar elevation upper bound (rad, ~32.1°) above which high noon fast-skips with 0 draws. */
export const SUN_PILLARS_MAX_SUN_ELEV_RAD = 0.56;
/** Minimum altitude AGL (m) above which the downward Aviation Subsun glint activates. */
export const SUN_PILLARS_SUBSUN_MIN_AGL_M = 180;
/** WCAG-calm maximum additive HDR radiance cap. */
export const SUN_PILLARS_MAX_HDR = 0.28;

export type SunPillarsSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'cylinder-enclosed'
  | 'night'
  | 'high-noon'
  | 'disabled';

export interface SunPillarsOptions {
  /** Freezes subtle crystal shimmer cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface SunPillarsDebugOverride {
  /** Overrides solar elevation in radians. */
  readonly sunElevRad?: number;
  /** Overrides solar horizontal azimuth in radians. */
  readonly sunAzimuthRad?: number;
  /** Overrides camera altitude AGL in metres (for testing Aviation Subsun). */
  readonly aglM?: number;
  /** Overrides overall effect strength in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
