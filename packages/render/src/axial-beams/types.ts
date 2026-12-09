// Types & constants for O'Neill Cylinder Window-Strip Mirror Sunbeams & Axial Light Curtains (`?flags=axial-beams`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=axial-beams`). */
export const AXIAL_BEAMS_FLAG = 'axial-beams';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `SunShaftsPass` (343) and `CloudGloryPass` (344), before `CraftSlipstreamPass` (346),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const AXIAL_BEAMS_PASS_ORDER = PASS_ORDER.clouds + 35; // 345

/** 8 × vec4<f32> = 32 floats = 128 bytes uniform buffer layout. */
export const AXIAL_BEAMS_UNIFORM_FLOATS = 32;
export const AXIAL_BEAMS_UNIFORM_BYTES = AXIAL_BEAMS_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum cylinders fast-skip with 0 GPU draws. */
export const AXIAL_BEAMS_VACUUM_DENSITY = 0.02;
/** Minimum daylight factor below which night cylinders fast-skip with 0 GPU draws. */
export const AXIAL_BEAMS_MIN_DAYLIGHT = 0.05;
/** WCAG-calm additive HDR radiance cap (zero glare washout or strobe). */
export const AXIAL_BEAMS_MAX_HDR = 0.28;

export type AxialBeamsMode = 'option-a' | 'option-b';

export type AxialBeamsSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'open-ring'
  | 'vacuum'
  | 'wrecked'
  | 'night'
  | 'disabled';

export interface AxialBeamsOptions {
  /** Freezes subtle mist drift & temporal dither cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface AxialBeamsDebugOverride {
  /** Overrides overall beam strength in [0, 1] (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Overrides daylight intensity in [0, 1]. */
  readonly daylight?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
