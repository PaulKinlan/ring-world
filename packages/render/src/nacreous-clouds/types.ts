// Types & constants for Iridescent Stratospheric Mother-of-Pearl Wave Clouds (`?flags=nacreous-clouds`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=nacreous-clouds`). */
export const NACREOUS_CLOUDS_FLAG = 'nacreous-clouds';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `WingtipTrailsPass` (353) and before `StarwellBeamsPass` (356),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const NACREOUS_CLOUDS_PASS_ORDER = PASS_ORDER.clouds + 44; // 354

/** 6 × vec4<f32> = 24 floats = 96 bytes uniform buffer layout. */
export const NACREOUS_CLOUDS_UNIFORM_FLOATS = 24;
export const NACREOUS_CLOUDS_UNIFORM_BYTES = NACREOUS_CLOUDS_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum worlds fast-skip with 0 GPU draws. */
export const NACREOUS_CLOUDS_VACUUM_DENSITY = 0.02;
/** Minimum solar elevation (rad, ~-5.7°) below which deep night fast-skips with 0 GPU draws. */
export const NACREOUS_CLOUDS_MIN_SUN_ELEV_RAD = -0.1;
/** Maximum solar elevation (rad, ~13.8°) above which high sun fast-skips with 0 GPU draws. */
export const NACREOUS_CLOUDS_MAX_SUN_ELEV_RAD = 0.24;
/** WCAG-calm maximum additive HDR radiance cap. */
export const NACREOUS_CLOUDS_MAX_HDR = 0.22;

export type NacreousCloudsSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'cylinder'
  | 'vacuum'
  | 'wrecked'
  | 'deep-night'
  | 'high-sun'
  | 'away-from-sun'
  | 'disabled';

export interface NacreousCloudsOptions {
  /** Freezes stratospheric wave drift cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface NacreousCloudsDebugOverride {
  /** Overrides solar elevation in radians (`[-0.10, +0.24]` activates nacreous wave clouds). */
  readonly sunElevRad?: number;
  /** Overrides solar horizontal azimuth in radians. */
  readonly sunAzRad?: number;
  /** Overrides overall iridescence strength in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
