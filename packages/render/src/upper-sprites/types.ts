// Constants and types for the opt-in Nocturnal Mesospheric Red Sprites & Blue Jets render pass
// (`?flags=upper-sprites`, unused order 398 = PASS_ORDER.clouds + 88).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=upper-sprites`, default OFF). */
export const UPPER_SPRITES_FLAG = 'upper-sprites';

/** Unused pass order strictly between clouds (310) and post (400). */
export const UPPER_SPRITES_PASS_ORDER = PASS_ORDER.clouds + 88; // 398

/** Uniform buffer layout: 9 × vec4<f32> = 36 floats = 144 bytes (16-byte aligned). */
export const UPPER_SPRITES_UNIFORM_FLOATS = 36;
export const UPPER_SPRITES_UNIFORM_BYTES = UPPER_SPRITES_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density required for mesospheric ionized sprites & blue jets. */
export const UPPER_SPRITES_VACUUM_DENSITY = 0.02;

/** Maximum solar elevation (rad) for nocturnal visibility (`sunElevRad > -0.06` skips `0`-draw `'daylight'`). */
export const UPPER_SPRITES_MAX_SUN_ELEV_RAD = -0.06;

/** Open-ring upper-horizon sky elevation band (`ray.z`) where sprites & jets appear. */
export const UPPER_SPRITES_MIN_RAY_Z = 0.04;
export const UPPER_SPRITES_MAX_RAY_Z = 0.42;

/** WCAG 2.3.1 calm bloom-and-fade cycle ceiling (Hz) — serene, never strobing. */
export const UPPER_SPRITES_MAX_CYCLE_HZ = 0.22;

/** WCAG-calm additive HDR radiance cap. */
export const UPPER_SPRITES_MAX_HDR = 0.26;

export type UpperSpritesHabitatMode = 'open-ring' | 'oneill-option-b';

export type UpperSpritesSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'option-a'
  | 'wrecked'
  | 'vacuum'
  | 'daylight'
  | 'zero-viewport'
  | 'invalid-view';

export interface UpperSpritesDebugOverride {
  /** Override solar elevation in radians (`<= -0.06` for nocturnal active, `> -0.06` skips `'daylight'`). */
  readonly sunElevRad?: number;
  /** Override visibility multiplier (`0` forces `'disabled'` 0-draw skip; `0..1`). */
  readonly strength?: number;
  /** Override animation timestamp in seconds (decoupled from orbital light time for deterministic freeze tests). */
  readonly timeS?: number;
  /** Override `reducedMotion` (`true` freezes envelope to calm static silhouette with exact 0-byte stability). */
  readonly reducedMotion?: boolean;
  /** Override primary storm sector azimuth in radians (local `atan2(ray.y, ray.x)`). */
  readonly stormAzimuthRad?: number;
}

export interface UpperSpritesOptions {
  /** When `true`, freezes bloom-and-fade oscillation into a serene static crimson-violet & sapphire silhouette. */
  readonly reducedMotion?: boolean;
}
