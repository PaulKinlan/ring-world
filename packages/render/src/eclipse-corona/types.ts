// Constants and types for the opt-in Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim pass
// (`?flags=eclipse-corona`, unused order 331 = PASS_ORDER.clouds + 21).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=eclipse-corona`, default OFF). */
export const ECLIPSE_CORONA_FLAG = 'eclipse-corona';

/**
 * Unused pass order in the lower clouds band (`331`, strictly after `craft`/`weather` `330`
 * and before `craft-boost-gates` `332`).
 */
export const ECLIPSE_CORONA_PASS_ORDER = PASS_ORDER.clouds + 21; // 331

/** Uniform buffer layout: 9 × vec4<f32> = 36 floats = 144 bytes (16-byte aligned). */
export const ECLIPSE_CORONA_UNIFORM_FLOATS = 36;
export const ECLIPSE_CORONA_UNIFORM_BYTES = ECLIPSE_CORONA_UNIFORM_FLOATS * 4;

/** Partial/near-total occultation window (`sunVisible in [0.01, 0.45]`). */
export const ECLIPSE_CORONA_MIN_SUN_VISIBLE = 0.01;
export const ECLIPSE_CORONA_MAX_SUN_VISIBLE = 0.45;

/** Minimum solar elevation (rad) above the horizon (`sunElevRad > 0.02`). */
export const ECLIPSE_CORONA_MIN_SUN_ELEV_RAD = 0.02;

/** Fast solar-cone cosine early-out threshold strictly before `textureLoad(depthTex)`. */
export const ECLIPSE_CORONA_MIN_COS_SUN = 0.94;

/** WCAG-calm additive HDR radiance cap. */
export const ECLIPSE_CORONA_MAX_HDR = 0.36;

export type EclipseCoronaHabitatMode = 'open-ring' | 'oneill-option-b';

export type EclipseCoronaSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'option-a'
  | 'wrecked'
  | 'full-sun'
  | 'total-night'
  | 'away'
  | 'zero-viewport'
  | 'invalid-view';

export interface EclipseCoronaDebugOverride {
  /** Override solar elevation in radians (`> 0.02` active; `<= 0.02` skips `'total-night'`). */
  readonly sunElevRad?: number;
  /** Override solar visibility (`0.01..0.45` active; `> 0.45` skips `'full-sun'`; `< 0.01` skips `'total-night'`). */
  readonly sunVisible?: number;
  /** Override solar unit direction `[x, y, z]` in Arcward local frame (`x=s, y=u, z=up`). */
  readonly sunDir?: readonly [number, number, number];
  /** Override emerging Diamond-Ring bead limb angle (rad). */
  readonly beadAngleRad?: number;
  /** Override visibility multiplier (`0` forces `'disabled'` 0-draw skip; `0..1`). */
  readonly strength?: number;
  /** Override animation timestamp in seconds (decoupled from orbital light time for deterministic freeze tests). */
  readonly timeS?: number;
  /** Override `reducedMotion` (`true` freezes streamer undulation with exact 0-byte stability). */
  readonly reducedMotion?: boolean;
}

export interface EclipseCoronaOptions {
  /** When `true`, freezes coronal streamer shimmer phase to `0` for exact 0-byte frame stability. */
  readonly reducedMotion?: boolean;
}
