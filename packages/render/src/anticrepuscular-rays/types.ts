// Types & constants for Converging Anti-Crepuscular Twilight Sky Rays (`?flags=anticrepuscular-rays`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=anticrepuscular-rays`). */
export const ANTICREPUSCULAR_RAYS_FLAG = 'anticrepuscular-rays';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `DiamondDustPass` (358) and before `PASS_ORDER.post` (400),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const ANTICREPUSCULAR_RAYS_PASS_ORDER = PASS_ORDER.clouds + 49; // 359

/** 7 × vec4<f32> = 28 floats = 112 bytes uniform buffer layout. */
export const ANTICREPUSCULAR_RAYS_UNIFORM_FLOATS = 28;
export const ANTICREPUSCULAR_RAYS_UNIFORM_BYTES = ANTICREPUSCULAR_RAYS_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum worlds fast-skip with 0 GPU draws. */
export const ANTICREPUSCULAR_RAYS_VACUUM_DENSITY = 0.02;
/** Minimum solar elevation (rad, ~-3.4°) below which deep night fast-skips with 0 GPU draws. */
export const ANTICREPUSCULAR_RAYS_MIN_SUN_ELEV_RAD = -0.06;
/** Maximum solar elevation (rad, ~11.5°) above which high sun fast-skips with 0 GPU draws. */
export const ANTICREPUSCULAR_RAYS_MAX_SUN_ELEV_RAD = 0.2;
/** WCAG-calm maximum additive HDR radiance cap. */
export const ANTICREPUSCULAR_RAYS_MAX_HDR = 0.2;

export type AnticrepuscularRaysSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'cylinder'
  | 'vacuum'
  | 'wrecked'
  | 'deep-night'
  | 'high-sun'
  | 'away-from-antisolar'
  | 'disabled';

export interface AnticrepuscularRaysOptions {
  /** Freezes subtle cloud-gap drift cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface AnticrepuscularRaysDebugOverride {
  /** Overrides solar elevation in radians (`[-0.06, +0.20]` activates twilight anti-crepuscular rays). */
  readonly sunElevRad?: number;
  /** Overrides solar horizontal azimuth in radians. */
  readonly sunAzRad?: number;
  /** Overrides overall ray intensity in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
