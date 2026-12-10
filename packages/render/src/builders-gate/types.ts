// Public types and constants for the M6 Builders' Inter-Ring Jump Gate & Wormhole Portal
// render pass (`?flags=builders-gate`, unused order 337 = PASS_ORDER.clouds + 27,
// docs/design/29-leaving-the-ring.md, Refs #1394, Refs #2219).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating the M6 Builders' Jump Gate portal pass (`?flags=builders-gate`). */
export const BUILDERS_GATE_FLAG = 'builders-gate';

/**
 * Unused pass order in `[PASS_ORDER.clouds .. PASS_ORDER.post)`:
 * strictly after `SystemSpacePass` (`335 = PASS_ORDER.clouds + 25`) and before `PASS_ORDER.post` (`400`),
 * cleanly disjoint from all existing sky/orbital/weather passes.
 */
export const BUILDERS_GATE_PASS_ORDER = PASS_ORDER.clouds + 27; // 337

/** Uniform buffer size in float32 elements (`9 x vec4<f32>`, strictly 16-byte aligned). */
export const BUILDERS_GATE_UNIFORM_FLOATS = 36;

/** Uniform buffer size in bytes (`144 B`). */
export const BUILDERS_GATE_UNIFORM_BYTES = BUILDERS_GATE_UNIFORM_FLOATS * 4;

/** Hue-preserving HDR luminance ceiling (WCAG calm, prevents bloom whiteout). */
export const BUILDERS_GATE_MAX_HDR = 0.85;

/** Default angular radius (radians) of the megalithic Builders' Gate ring (~4.3 deg). */
export const BUILDERS_GATE_DEFAULT_RADIUS_RAD = 0.075;

/** Outer lensing aureole multiplier in multiples of `angularRadiusRad`. */
export const BUILDERS_GATE_OUTER_MULT = 2.4;

/** Altitude (metres) below which the camera is treated as underground (`0`-draw skip). */
export const BUILDERS_GATE_UNDERGROUND_H_M = -2.0;

export type BuildersGateHabitatMode = 'open-ring' | 'oneill-option-a' | 'oneill-option-b';

export type BuildersGateSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'underground'
  | 'zero-viewport'
  | 'behind-camera'
  | 'invalid-view';

export interface BuildersGateState {
  /** Enable/disable override (defaults to `true`). */
  readonly enabled?: boolean;
  /** Relativistic containment charge in `[0, 1]` (default `0.48`, `1.0` = fully spooled). */
  readonly charge?: number;
  /** Inter-ring jump dilation progress in `[0, 1]` (default `0.0`). */
  readonly jumpProgress?: number;
  /** Destination `RingSpec.star.colorRGB` tinting the wormhole horizon mirage. */
  readonly targetStarRgb?: readonly [number, number, number];
  /** Optional explicit unit direction `(dx, dy, dz)` in local camera basis (for M6 System Space). */
  readonly gateDir?: readonly [number, number, number];
  /** Optional angular radius in radians `[0.02, 0.35]` (default `0.075`). */
  readonly angularRadiusRad?: number;
  /** Optional deterministic time override (seconds) for visual tests. */
  readonly timeS?: number;
  /** Optional reduced-motion override for visual tests. */
  readonly reducedMotion?: boolean;
}

export interface BuildersGateOptions {
  /** Freeze chevron drift & portal plasma ripples for `prefers-reduced-motion: reduce`. */
  readonly reducedMotion?: boolean;
  /** Optional initial gate state override. */
  readonly initialState?: BuildersGateState | null;
}
