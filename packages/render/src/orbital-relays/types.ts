// Public types and constants for the M6 Orbital Relay Constellation, High-Orbit Traffic Lanes
// & Solar-Mirror Glints render pass (`?flags=orbital-relays`, unused order 333 = PASS_ORDER.clouds + 23,
// docs/design/29-leaving-the-ring.md, Refs #1394, Refs #2219).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating M6 Orbital Relay Constellation (`?flags=orbital-relays`). */
export const ORBITAL_RELAYS_FLAG = 'orbital-relays';

/**
 * Unused pass order in `[PASS_ORDER.clouds .. PASS_ORDER.post)`:
 * strictly after `EclipseCoronaPass` (`331`) and before `SystemSpacePass` (`335`),
 * cleanly disjoint from all existing sky/orbital/weather passes.
 */
export const ORBITAL_RELAYS_PASS_ORDER = PASS_ORDER.clouds + 23; // 333

/** Uniform buffer size in float32 elements (`8 x vec4<f32>`, strictly 16-byte aligned). */
export const ORBITAL_RELAYS_UNIFORM_FLOATS = 32;

/** Uniform buffer size in bytes (`128 B`). */
export const ORBITAL_RELAYS_UNIFORM_BYTES = ORBITAL_RELAYS_UNIFORM_FLOATS * 4;

/** Hue-preserving HDR ceiling (WCAG calm, prevents bloom whiteout). */
export const ORBITAL_RELAYS_MAX_HDR = 0.5;

/** Minimum sky elevation (`ray.z`) for high-orbit relay lanes (early-out before depthTex load). */
export const ORBITAL_RELAYS_MIN_RAY_Z = 0.1;

/** Maximum sky elevation (`ray.z`) for high-orbit relay lanes (early-out before depthTex load). */
export const ORBITAL_RELAYS_MAX_RAY_Z = 0.92;

/** Altitude (metres) below which the camera is treated as underground (`0`-draw skip). */
export const ORBITAL_RELAYS_UNDERGROUND_H_M = -2.0;

export type OrbitalRelaysHabitatMode = 'open-ring' | 'oneill-option-a' | 'oneill-option-b';

export type OrbitalRelaysSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'underground'
  | 'zero-viewport'
  | 'invalid-view';

export interface OrbitalRelaysOverride {
  /** Enable/disable override (defaults to `true`). */
  readonly enabled?: boolean;
  /** Constellation brightness/density scale in `[0, 1]` (default `1.0`). */
  readonly intensity?: number;
  /** Optional explicit orbital lane azimuth (radians) for visual tests. */
  readonly laneAzimuthRad?: number;
  /** Optional deterministic time override (seconds) for visual tests. */
  readonly timeS?: number;
  /** Optional reduced-motion override for visual tests. */
  readonly reducedMotion?: boolean;
}

export interface OrbitalRelaysOptions {
  /** Freeze satellite/drone orbital motion & glint pulses for `prefers-reduced-motion: reduce`. */
  readonly reducedMotion?: boolean;
  /** Optional initial override state. */
  readonly initialOverride?: OrbitalRelaysOverride | null;
}
