// Types & constants for O'Neill Interior Nocturnal Opposite-Strip City Glow & Axial-Hub Beacons (`?flags=cylinder-cityglow`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=cylinder-cityglow`). */
export const CYLINDER_CITYGLOW_FLAG = 'cylinder-cityglow';

/**
 * Unused pass order in `[PASS_ORDER.water .. PASS_ORDER.resolve)`:
 * strictly after `NacreousCloudsPass` (354) and before `StarwellBeamsPass` (356),
 * coalescing cleanly into `ctx.sharedColorPass` (both depthless and read-only-depth).
 */
export const CYLINDER_CITYGLOW_PASS_ORDER = PASS_ORDER.clouds + 45; // 355

/** 8 × vec4<f32> = 32 floats = 128 bytes uniform buffer layout. */
export const CYLINDER_CITYGLOW_UNIFORM_FLOATS = 32;
export const CYLINDER_CITYGLOW_UNIFORM_BYTES = CYLINDER_CITYGLOW_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density below which vacuum cylinders fast-skip with 0 GPU draws. */
export const CYLINDER_CITYGLOW_VACUUM_DENSITY = 0.02;
/** Maximum daylight fraction at/above which bright daytime fast-skips with 0 GPU draws. */
export const CYLINDER_CITYGLOW_MAX_DAYLIGHT = 0.45;
/** WCAG-calm maximum additive HDR radiance cap. */
export const CYLINDER_CITYGLOW_MAX_HDR = 0.24;

export type CylinderCityglowMode = 'option-a' | 'option-b';

export type CylinderCityglowSkipReason =
  | 'active'
  | 'uninitialized'
  | 'invalid-view'
  | 'zero-viewport'
  | 'open-ring'
  | 'vacuum'
  | 'wrecked'
  | 'daytime'
  | 'disabled';

export interface CylinderCityglowOptions {
  /** Freezes beacon pulse phase cleanly to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface CylinderCityglowDebugOverride {
  /** Overrides daylight fraction in `[0, 1]` (`< 0.45` activates twilight/night city glow & beacons). */
  readonly daylight?: number;
  /** Overrides overall intensity multiplier in `[0, 1]` (`<= 0` forces 0-draw skip). */
  readonly strength?: number;
  /** Explicit animation time in seconds. */
  readonly timeS?: number;
}
