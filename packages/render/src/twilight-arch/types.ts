// Types & constants for Belt of Venus Antitwilight Arch & Zodiacal Light (`?flags=twilight-arch`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=twilight-arch`). */
export const TWILIGHT_ARCH_FLAG = 'twilight-arch';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `RimAuroraPass` (340) and before `ArchSunbeamsPass` (342),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const TWILIGHT_ARCH_PASS_ORDER = PASS_ORDER.clouds + 31; // 341

/** 7 × vec4<f32> = 28 floats = 112 bytes uniform buffer layout. */
export const TWILIGHT_ARCH_UNIFORM_FLOATS = 28;
export const TWILIGHT_ARCH_UNIFORM_BYTES = TWILIGHT_ARCH_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum worlds fast-skip with 0 GPU draws. */
export const TWILIGHT_ARCH_VACUUM_DENSITY = 0.02;
/** Solar elevation (rad) above which bright midday fast-skips with 0 GPU draws (~8.0°). */
export const TWILIGHT_ARCH_MAX_SUN_ELEV_RAD = 0.14;
/** WCAG-calm maximum additive HDR emission (zero harsh saturation or strobe). */
export const TWILIGHT_ARCH_MAX_HDR = 0.18;

export type TwilightArchRegime = 'twilight' | 'zodiacal' | 'blend';

export type TwilightArchSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'cylinder'
  | 'vacuum'
  | 'wrecked'
  | 'daylight'
  | 'disabled';

export interface TwilightArchOptions {
  /** Freezes subtle shimmer cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface TwilightArchDebugOverride {
  /** Overrides solar elevation in radians (`[-pi/2, +pi/2]`). */
  readonly sunElevRad?: number;
  /** Overrides overall effect strength in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Overrides explicit anti-solar horizontal azimuth in radians. */
  readonly antiAzimuthRad?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
