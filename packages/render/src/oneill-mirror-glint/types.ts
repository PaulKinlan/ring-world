// Types & constants for O'Neill Cylinder 45° External Solar Mirror Specular Sky-Glint & Window-Mullion Light Bands (`?flags=oneill-mirror-glint`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=oneill-mirror-glint`). */
export const ONEILL_MIRROR_GLINT_FLAG = 'oneill-mirror-glint';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `DuneSaltationPass` (370) and well before `PASS_ORDER.post` (400),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const ONEILL_MIRROR_GLINT_PASS_ORDER = PASS_ORDER.clouds + 61; // 371

/** 8 × vec4<f32> = 32 floats = 128 bytes uniform buffer layout. */
export const ONEILL_MIRROR_GLINT_UNIFORM_FLOATS = 32;
export const ONEILL_MIRROR_GLINT_UNIFORM_BYTES = ONEILL_MIRROR_GLINT_UNIFORM_FLOATS * 4;

/** Minimum solar elevation (rad) below which night fast-skips with 0 GPU draws. */
export const ONEILL_MIRROR_GLINT_MIN_SUN_ELEV_RAD = 0.02;
/** WCAG-calm maximum additive HDR radiance cap. */
export const ONEILL_MIRROR_GLINT_MAX_HDR = 0.24;

export type OneillMirrorGlintSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'open-ring'
  | 'option-a'
  | 'wrecked'
  | 'night'
  | 'disabled';

export interface OneillMirrorGlintOptions {
  /** Freezes subtle mirror glint drift cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface OneillMirrorGlintDebugOverride {
  /** Overrides solar elevation in radians (`> 0.02` activates daytime mirror sky-glint). */
  readonly sunElevRad?: number;
  /** Overrides overall intensity in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
