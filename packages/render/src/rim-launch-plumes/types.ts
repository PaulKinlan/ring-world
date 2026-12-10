// Public types and constants for the M6 Rim-Port Spinward Launch Plumes & Orbital Ascent
// Contrails render pass (`?flags=rim-launch-plumes`, unused order 339 = PASS_ORDER.clouds + 29,
// docs/design/29-leaving-the-ring.md, Refs #1394, Refs #2219).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating M6 Rim-Port Launch Plumes (`?flags=rim-launch-plumes`). */
export const RIM_LAUNCH_PLUMES_FLAG = 'rim-launch-plumes';

/**
 * Unused pass order in `[PASS_ORDER.clouds .. PASS_ORDER.post)`:
 * strictly after `BuildersGatePass` (`337`) and `SystemSpacePass` (`335`), before `PASS_ORDER.post` (`400`).
 */
export const RIM_LAUNCH_PLUMES_PASS_ORDER = PASS_ORDER.clouds + 29; // 339

/** Uniform buffer size in float32 elements (`8 x vec4<f32>`, strictly 16-byte aligned). */
export const RIM_LAUNCH_PLUMES_UNIFORM_FLOATS = 32;

/** Uniform buffer size in bytes (`128 B`). */
export const RIM_LAUNCH_PLUMES_UNIFORM_BYTES = RIM_LAUNCH_PLUMES_UNIFORM_FLOATS * 4;

/** Hue-preserving HDR ceiling (WCAG calm, prevents bloom whiteout). */
export const RIM_LAUNCH_PLUMES_MAX_HDR = 0.55;

/** Minimum sky elevation (`ray.z`) for launch arcs (fast early-out strictly before depthTex load). */
export const RIM_LAUNCH_PLUMES_MIN_RAY_Z = 0.04;

/** Maximum sky elevation (`ray.z`) for launch arcs (fast early-out strictly before depthTex load). */
export const RIM_LAUNCH_PLUMES_MAX_RAY_Z = 0.54;

/** Altitude (metres) below which the camera is treated as underground (`0`-draw skip). */
export const RIM_LAUNCH_PLUMES_UNDERGROUND_H_M = -2.0;

export type RimLaunchHabitatMode = 'open-ring' | 'oneill-option-a' | 'oneill-option-b';

export type RimLaunchSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'underground'
  | 'zero-viewport'
  | 'invalid-view';

export interface RimLaunchOverride {
  /** Enable/disable override (defaults to `true`). */
  readonly enabled?: boolean;
  /** Overall launch activity intensity in `[0, 1]` (default `1.0`). */
  readonly intensity?: number;
  /** Optional explicit launch corridor azimuth (radians) for visual tests. */
  readonly corridorAzimuthRad?: number;
  /** Optional deterministic time override (seconds) for visual tests. */
  readonly timeS?: number;
  /** Optional reduced-motion override for visual tests. */
  readonly reducedMotion?: boolean;
}

export interface RimLaunchOptions {
  /** Freeze ascending craft & plume drift for `prefers-reduced-motion: reduce`. */
  readonly reducedMotion?: boolean;
  /** Optional initial override state. */
  readonly initialOverride?: RimLaunchOverride | null;
}
