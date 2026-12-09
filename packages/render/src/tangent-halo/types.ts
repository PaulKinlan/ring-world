// Types, constants, and uniform layout for `?flags=tangent-halo`
// (Solar Upper Tangent Arc & Circumscribed Ice Halo — Open Ring + O'Neill Option B Window Sky).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag enabling the solar upper tangent arc & circumscribed ice halo (`?flags=tangent-halo`). */
export const TANGENT_HALO_FLAG = 'tangent-halo';

/** Pass execution order: unused slot `PASS_ORDER.clouds + 84` (394), strictly before `post` (400). */
export const TANGENT_HALO_PASS_ORDER = PASS_ORDER.clouds + 84;

/** Uniform buffer size: 40 floats = 10 x vec4<f32> = 160 bytes. */
export const TANGENT_HALO_UNIFORM_FLOATS = 40;
export const TANGENT_HALO_UNIFORM_BYTES = TANGENT_HALO_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which atmospheric ice crystals cannot form (`0`-draw skip). */
export const TANGENT_HALO_VACUUM_DENSITY = 0.02;

/** Minimum solar elevation (rad) above horizon and visibility required for the tangent arc / halo. */
export const TANGENT_HALO_MIN_SUN_ELEV_RAD = 0.03;
export const TANGENT_HALO_MIN_SUN_VISIBLE = 0.05;

/** WCAG-calm maximum additive HDR radiance per channel. */
export const TANGENT_HALO_MAX_HDR = 0.28;

export type TangentHaloMode = 'open-ring' | 'oneill-option-b';

export type TangentHaloSkipReason =
  | 'active'
  | 'uninitialized'
  | 'option-a'
  | 'wrecked'
  | 'vacuum'
  | 'night'
  | 'away'
  | 'zero-viewport'
  | 'invalid-view'
  | 'disabled';

export interface TangentHaloDebugOverride {
  /** Override solar elevation in radians (`< 0.50` gull-wing V-cusp, `>= 0.55` circumscribed oval). */
  readonly sunElevRad?: number;
  /** Override solar horizontal azimuth in radians (`0` = `+s` spinward). */
  readonly sunAzimuthRad?: number;
  /** Override solar visibility fraction in `[0, 1]`. */
  readonly sunVisible?: number;
  /** Override overall strength multiplier in `[0, 1]` (`0` forces `'disabled'` skip). */
  readonly strength?: number;
  /** Override animation timestamp in seconds. */
  readonly timeS?: number;
  /** Override reduced-motion freeze state. */
  readonly reducedMotion?: boolean;
}

export interface TangentHaloOptions {
  /** Freeze subtle ice-crystal shimmer when user prefers reduced motion. */
  readonly reducedMotion?: boolean;
}
