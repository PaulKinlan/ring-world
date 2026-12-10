// Types & constants for Nocturnal Orbital Airglow Limb (`?flags=airglow-limb`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=airglow-limb`). */
export const AIRGLOW_LIMB_FLAG = 'airglow-limb';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `MeteorShowerPass` (350) and `SkyRainbowPass` (351), before `StarwellBeamsPass` (356),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const AIRGLOW_LIMB_PASS_ORDER = PASS_ORDER.clouds + 42; // 352

/** 6 × vec4<f32> = 24 floats = 96 bytes uniform buffer layout. */
export const AIRGLOW_LIMB_UNIFORM_FLOATS = 24;
export const AIRGLOW_LIMB_UNIFORM_BYTES = AIRGLOW_LIMB_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum worlds fast-skip with 0 GPU draws. */
export const AIRGLOW_LIMB_VACUUM_DENSITY = 0.02;
/** Solar elevation (rad, ~2.3°) above which daylight fast-skips with 0 GPU draws. */
export const AIRGLOW_LIMB_MAX_SUN_ELEV_RAD = 0.04;
/** WCAG-calm maximum additive HDR radiance cap. */
export const AIRGLOW_LIMB_MAX_HDR = 0.16;

export type AirglowLimbSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'cylinder'
  | 'vacuum'
  | 'wrecked'
  | 'daylight'
  | 'disabled';

export interface AirglowLimbOptions {
  /** Freezes atmospheric gravity-wave ripples cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface AirglowLimbDebugOverride {
  /** Overrides solar elevation in radians (`<= 0.04` activates night/twilight airglow). */
  readonly sunElevRad?: number;
  /** Overrides overall airglow strength in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
