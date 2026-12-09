// Types & constants for Ring-Arch Opposite-Wall Nocturnal Archlight Sky Bounce (`?flags=arch-earthshine`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=arch-earthshine`). */
export const ARCH_EARTHSHINE_FLAG = 'arch-earthshine';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `NoctilucentCloudsPass` (366) and well before `PASS_ORDER.post` (400),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const ARCH_EARTHSHINE_PASS_ORDER = PASS_ORDER.clouds + 57; // 367

/** 6 × vec4<f32> = 24 floats = 96 bytes uniform buffer layout. */
export const ARCH_EARTHSHINE_UNIFORM_FLOATS = 24;
export const ARCH_EARTHSHINE_UNIFORM_BYTES = ARCH_EARTHSHINE_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum worlds fast-skip with 0 GPU draws. */
export const ARCH_EARTHSHINE_VACUUM_DENSITY = 0.02;
/** Solar elevation (rad, ~2.9°) above which un-eclipsed daylight fast-skips with 0 GPU draws. */
export const ARCH_EARTHSHINE_MAX_SUN_ELEV_RAD = 0.05;
/** WCAG-calm maximum additive HDR radiance cap. */
export const ARCH_EARTHSHINE_MAX_HDR = 0.16;

export type ArchEarthshineSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'cylinder'
  | 'vacuum'
  | 'wrecked'
  | 'daylight'
  | 'disabled';

export interface ArchEarthshineOptions {
  /** Freezes subtle opposite-arch cloud/albedo drift cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface ArchEarthshineDebugOverride {
  /** Overrides local solar elevation in radians (`<= 0.05` activates nocturnal archlight bounce). */
  readonly sunElevRad?: number;
  /** Overrides local solar visibility in `[0, 1]` (`<= 0.05` simulates shadow-square eclipse totality). */
  readonly sunVisible?: number;
  /** Overrides opposite-arch sunlit illumination factor in `[0, 1]`. */
  readonly oppArchIllum?: number;
  /** Overrides overall intensity in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
