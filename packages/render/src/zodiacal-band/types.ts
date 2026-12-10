// Types & constants for Nocturnal Zodiacal Light Cone, Ecliptic Dust Band & Gegenschein (`?flags=zodiacal-band`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=zodiacal-band`). */
export const ZODIACAL_BAND_FLAG = 'zodiacal-band';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `VolcanicEmbersPass` (361) and before `PASS_ORDER.post` (400),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const ZODIACAL_BAND_PASS_ORDER = PASS_ORDER.clouds + 52; // 362

/** 7 × vec4<f32> = 28 floats = 112 bytes uniform buffer layout. */
export const ZODIACAL_BAND_UNIFORM_FLOATS = 28;
export const ZODIACAL_BAND_UNIFORM_BYTES = ZODIACAL_BAND_UNIFORM_FLOATS * 4;

/** Solar elevation (rad, ~2.3°) above which daylight fast-skips with 0 GPU draws. */
export const ZODIACAL_BAND_MAX_SUN_ELEV_RAD = 0.04;
/** WCAG-calm maximum additive HDR radiance cap. */
export const ZODIACAL_BAND_MAX_HDR = 0.18;

export type ZodiacalBandSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'cylinder'
  | 'wrecked'
  | 'daylight'
  | 'disabled';

export interface ZodiacalBandOptions {
  /** Freezes subtle interplanetary dust-shimmer phase cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface ZodiacalBandDebugOverride {
  /** Overrides solar elevation in radians (`<= 0.04` activates zodiacal light / ecliptic band / gegenschein). */
  readonly sunElevRad?: number;
  /** Overrides solar horizontal azimuth in radians. */
  readonly sunAzRad?: number;
  /** Overrides ecliptic roll tilt in radians (defaults to ~24° graceful slant). */
  readonly eclipticTiltRad?: number;
  /** Overrides overall intensity in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
