// Types & constants for Dawn/Dusk Low-Lying Valley & River-Basin Ground Mist (`?flags=valley-mist`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=valley-mist`). */
export const VALLEY_MIST_FLAG = 'valley-mist';

/**
 * Local pass order: strictly after `AtmospherePass` (300) and before `WaterfallsPass` (305)
 * and `CloudsPass` (310), coalescing cleanly into `ctx.sharedColorPass`.
 */
export const VALLEY_MIST_PASS_ORDER = PASS_ORDER.atmosphere + 2; // 302

/** 6 x vec4<f32> = 24 floats = 96 bytes uniform buffer layout. */
export const VALLEY_MIST_UNIFORM_FLOATS = 24;
export const VALLEY_MIST_UNIFORM_BYTES = VALLEY_MIST_UNIFORM_FLOATS * 4;

/** Minimum atmosphere density required for valley mist (strictly 0-draw below this). */
export const VALLEY_MIST_MIN_AIR_DENSITY = 0.02;
/** Minimum ocean/water fraction required for humid valley mist (strictly 0-draw on dry deserts). */
export const VALLEY_MIST_MIN_OCEAN_FRAC = 0.01;
/** High-noon sun elevation sine above which valley mist burns off completely (0-draw fast-skip). */
export const VALLEY_MIST_MAX_SUN_Z = 0.55;
/** Extreme orbit altitude ceiling (m) above which the pass fast-skips with 0 GPU draws. */
export const VALLEY_MIST_MAX_CAM_H_M = 4_000;
/** Characteristic valley-mist ceiling (m) above datum (peaks & ridges rise cleanly above it). */
export const VALLEY_MIST_CEILING_M = 140;
/** Exponential height scale (m) for analytical optical-depth integration. */
export const VALLEY_MIST_SCALE_H_M = 42;
/** WCAG-calm maximum atmospheric veil alpha. */
export const VALLEY_MIST_MAX_ALPHA = 0.68;
/** Hue-preserving HDR radiance ceiling for golden-dawn forward scatter & cool ambient fill. */
export const VALLEY_MIST_HDR_CAP = 0.92;

export interface ValleyMistOptions {
  /** Freezes wind-drifted wisp advection to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface ValleyMistDebugOverride {
  /** Overrides mist strength in [0, 1] (values > 0 force draw for deterministic tests). */
  readonly mistStrength?: number;
  /** Optional explicit sun direction Z override in [-1, 1]. */
  readonly sunDirZ?: number;
  /** Optional explicit animation time in seconds. */
  readonly timeS?: number;
}
