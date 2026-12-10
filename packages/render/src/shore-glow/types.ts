// Types & constants for Nocturnal Bioluminescent Shoreline Surf & Shallow-Lagoon Glow (`?flags=shore-glow`).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating this pass (`?flags=shore-glow`). */
export const SHORE_GLOW_FLAG = 'shore-glow';

/**
 * Local pass order: strictly after `WaterPass` (280) and before `AtmospherePass` (300)
 * so it coalesces into the shared post-opaque color pass and receives aerial fog naturally.
 */
export const SHORE_GLOW_PASS_ORDER = PASS_ORDER.water + 10; // 290

/** 5 x vec4<f32> = 20 floats = 80 bytes uniform buffer layout. */
export const SHORE_GLOW_UNIFORM_FLOATS = 20;
export const SHORE_GLOW_UNIFORM_BYTES = SHORE_GLOW_UNIFORM_FLOATS * 4;

/** Bright daylight cutoff above which the pass fast-skips with 0 GPU draws. */
export const SHORE_GLOW_MAX_SUN_VIS = 0.35;
/** Altitude ceiling (m) above which the pass fast-skips with 0 GPU draws. */
export const SHORE_GLOW_MAX_ALT_M = 2_500;
/** Maximum shoreline glow render distance (m). */
export const SHORE_GLOW_MAX_DIST_M = 700;
/** Coastal datum elevation band [minH, maxH] in metres. */
export const SHORE_GLOW_MIN_H_M = -0.5;
export const SHORE_GLOW_MAX_H_M = 0.9;
/** WCAG-calm maximum additive HDR luminance contribution (prevents strobe/glare). */
export const SHORE_GLOW_MAX_LUMA = 0.42;
/** Hue-preserving peak HDR cap applied in `sgClampHdr` so bright crests keep cyan-teal chroma. */
export const SHORE_GLOW_HDR_CAP = SHORE_GLOW_MAX_LUMA;

export interface ShoreGlowOptions {
  /** Freezes wave advection and tide sparkle to exact 0-byte frames. */
  readonly reducedMotion?: boolean;
}

export interface ShoreGlowDebugOverride {
  /** Overrides twilight/night strength in [0, 1] (values > 0 force draw even in daylight tests). */
  readonly nightStrength?: number;
  /** Optional deterministic hue shift in [0, 1). */
  readonly hueShift?: number;
  /** Optional explicit animation time in seconds. */
  readonly timeS?: number;
}
