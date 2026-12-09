// Types & constants for High-Altitude Prismatic Circumzenithal Overhead Ice-Crystal Arc (`?flags=circumzenithal-arc`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=circumzenithal-arc`). */
export const CIRCUMZENITHAL_ARC_FLAG = 'circumzenithal-arc';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `CloudLightningPass` (363) and well before `PASS_ORDER.post` (400),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const CIRCUMZENITHAL_ARC_PASS_ORDER = PASS_ORDER.clouds + 54; // 364

/** 6 × vec4<f32> = 24 floats = 96 bytes uniform buffer layout. */
export const CIRCUMZENITHAL_ARC_UNIFORM_FLOATS = 24;
export const CIRCUMZENITHAL_ARC_UNIFORM_BYTES = CIRCUMZENITHAL_ARC_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum worlds fast-skip with 0 GPU draws. */
export const CIRCUMZENITHAL_ARC_VACUUM_DENSITY = 0.02;
/** Minimum solar elevation (rad, ~4.6°) of the Brewster plate-crystal refraction window. */
export const CIRCUMZENITHAL_ARC_MIN_SUN_ELEV_RAD = 0.08;
/** Maximum solar elevation (rad, ~32.1°) above which total internal reflection extinguishes the CZA. */
export const CIRCUMZENITHAL_ARC_MAX_SUN_ELEV_RAD = 0.56;
/** WCAG-calm maximum additive HDR radiance cap. */
export const CIRCUMZENITHAL_ARC_MAX_HDR = 0.28;

export type CircumzenithalArcSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'cylinder'
  | 'vacuum'
  | 'wrecked'
  | 'low-sun'
  | 'high-sun'
  | 'away-from-zenith'
  | 'disabled';

export interface CircumzenithalArcOptions {
  /** Freezes subtle cirrus ice-veil shimmer cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface CircumzenithalArcDebugOverride {
  /** Overrides solar elevation in radians (`[0.08, 0.56]` activates the circumzenithal arc). */
  readonly sunElevRad?: number;
  /** Overrides solar horizontal azimuth in radians. */
  readonly sunAzRad?: number;
  /** Overrides overall intensity in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
