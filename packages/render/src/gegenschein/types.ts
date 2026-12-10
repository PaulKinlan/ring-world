// Constants and types for the opt-in Nocturnal Deep-Sky Gegenschein Antisolar Counterglow render pass
// (`?flags=gegenschein`, unused order 323 = PASS_ORDER.clouds + 13).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=gegenschein`, default OFF). */
export const GEGENSCHEIN_FLAG = 'gegenschein';

/**
 * Unused pass order in the lower clouds band (`323`, strictly after `underground-caves` `322`
 * and before `caves-lighting` `324`).
 */
export const GEGENSCHEIN_PASS_ORDER = PASS_ORDER.clouds + 13; // 323

/** Uniform buffer layout: 9 × vec4<f32> = 36 floats = 144 bytes (16-byte aligned). */
export const GEGENSCHEIN_UNIFORM_FLOATS = 36;
export const GEGENSCHEIN_UNIFORM_BYTES = GEGENSCHEIN_UNIFORM_FLOATS * 4;

/** Maximum solar elevation (rad) for deep-night Gegenschein activation (`sunElevRad < -0.10`). */
export const GEGENSCHEIN_MAX_SUN_ELEV_RAD = -0.1;

/** Minimum cosine to antisolar point for fragment shader early-out (`acos(0.88) ~= 28.4°`). */
export const GEGENSCHEIN_MIN_COS_ANTI = 0.88;

/** Subtle deep-sky additive HDR radiance cap. */
export const GEGENSCHEIN_MAX_HDR = 0.16;

export type GegenscheinHabitatMode = 'open-ring' | 'oneill-option-b';

export type GegenscheinSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'option-a'
  | 'wrecked'
  | 'daylight'
  | 'away'
  | 'zero-viewport'
  | 'invalid-view';

export interface GegenscheinDebugOverride {
  /** Override solar elevation in radians (`< -0.10` for deep night). */
  readonly sunElevRad?: number;
  /** Override solar visibility (`0..1`, e.g. `0` for shadow-square eclipse). */
  readonly sunVisible?: number;
  /** Override ambient skylight (`0..1`, e.g. `0.02` during shadow-square eclipse). */
  readonly skyLight?: number;
  /** Override antisolar unit direction `[x, y, z]` in Arcward local frame (`x=s, y=u, z=up`). */
  readonly antiSunDir?: readonly [number, number, number];
  /** Override visibility multiplier (`0` forces `'disabled'` 0-draw skip; `0..1`). */
  readonly strength?: number;
  /** Override animation timestamp in seconds (decoupled from orbital light time for deterministic freeze tests). */
  readonly timeS?: number;
  /** Override `reducedMotion` (`true` freezes subtle shimmer with exact 0-byte stability). */
  readonly reducedMotion?: boolean;
}

export interface GegenscheinOptions {
  /** When `true`, freezes ultra-slow shimmer phase to `0` for exact 0-byte frame stability. */
  readonly reducedMotion?: boolean;
}
