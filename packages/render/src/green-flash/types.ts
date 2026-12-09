// Types, constants, and uniform layout for `?flags=green-flash`
// (Sunset & Sunrise Atmospheric Dispersion Emerald Green Flash).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag enabling the sunset & sunrise atmospheric dispersion emerald Green Flash pass. */
export const GREEN_FLASH_FLAG = 'green-flash';

/** Pass execution order: unused slot `PASS_ORDER.clouds + 69` (379), strictly after `valley-inversion` (378) and before `post` (400). */
export const GREEN_FLASH_PASS_ORDER = PASS_ORDER.clouds + 69;

/** Uniform buffer size: 24 floats = 6 x vec4<f32> = 96 bytes. */
export const GREEN_FLASH_UNIFORM_FLOATS = 24;
export const GREEN_FLASH_UNIFORM_BYTES = GREEN_FLASH_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which the ring is treated as airless vacuum (`0`-draw skip). */
export const GREEN_FLASH_VACUUM_DENSITY = 0.02;

/** Minimum and maximum solar elevation (rad) for the horizon dispersion Green Flash window. */
export const GREEN_FLASH_MIN_SUN_ELEV_RAD = -0.018;
export const GREEN_FLASH_MAX_SUN_ELEV_RAD = 0.028;

/** Minimum solar visibility fraction required for the Green Flash to ignite. */
export const GREEN_FLASH_MIN_SUN_VISIBLE = 0.05;

/** WCAG-calm maximum additive HDR radiance per channel. */
export const GREEN_FLASH_MAX_HDR = 0.42;

export type GreenFlashSkipReason =
  | 'active'
  | 'uninitialized'
  | 'cylinder'
  | 'wrecked'
  | 'vacuum'
  | 'zero-viewport'
  | 'invalid-view'
  | 'out-of-window'
  | 'away-from-sun'
  | 'disabled';

export interface GreenFlashDebugOverride {
  /** Override solar elevation angle in radians (e.g. `0.005` for peak Green Flash). */
  readonly sunElevRad?: number;
  /** Override solar visibility fraction in `[0, 1]`. */
  readonly sunVisible?: number;
  /** Override solar horizontal azimuth angle in radians (`0` = `+s` spinward). */
  readonly sunAzimuthRad?: number;
  /** Override overall strength multiplier in `[0, 1]` (`0` forces `'disabled'` skip). */
  readonly strength?: number;
  /** Override animation timestamp in seconds. */
  readonly timeS?: number;
  /** Override reduced-motion freeze state. */
  readonly reducedMotion?: boolean;
}

export interface GreenFlashOptions {
  /** Freeze mirage shimmer when user prefers reduced motion. */
  readonly reducedMotion?: boolean;
}
