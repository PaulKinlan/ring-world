// Types & constants for High-Altitude Pearlescent Cloudbow / White Fogbow (`?flags=fog-bow`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=fog-bow`). */
export const FOG_BOW_FLAG = 'fog-bow';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `StarwellBeamsPass` (356) and before `PASS_ORDER.post` (400),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const FOG_BOW_PASS_ORDER = PASS_ORDER.clouds + 47; // 357

/** 6 × vec4<f32> = 24 floats = 96 bytes uniform buffer layout. */
export const FOG_BOW_UNIFORM_FLOATS = 24;
export const FOG_BOW_UNIFORM_BYTES = FOG_BOW_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum worlds fast-skip with 0 GPU draws. */
export const FOG_BOW_VACUUM_DENSITY = 0.02;
/** Minimum solar elevation (rad) below which night fast-skips with 0 GPU draws. */
export const FOG_BOW_MIN_SUN_ELEV_RAD = 0.02;
/** Minimum altitude AGL (m) required for elevated aviation cloudbow projection. */
export const FOG_BOW_MIN_ALTITUDE_M = 120;
/** Minimum linear scene distance (m) onto which the fogbow projects (0 bleed on near foreground & empty sky). */
export const FOG_BOW_MIN_DISTANCE_M = 80;
/** WCAG-calm maximum additive HDR radiance cap. */
export const FOG_BOW_MAX_HDR = 0.24;

export type FogBowSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'night'
  | 'low-altitude'
  | 'away-from-antisolar'
  | 'disabled';

export interface FogBowOptions {
  /** Freezes subtle cloud-veil modulation cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface FogBowDebugOverride {
  /** Overrides solar elevation in radians (`> 0.02` activates daytime fogbow). */
  readonly sunElevRad?: number;
  /** Overrides solar horizontal azimuth in radians. */
  readonly sunAzRad?: number;
  /** Overrides overall cloudbow strength in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
