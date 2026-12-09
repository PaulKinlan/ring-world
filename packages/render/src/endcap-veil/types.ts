// Types, constants, and uniform layout for `?flags=endcap-veil`
// (O'Neill Cylinder Long-Axis End-Cap Atmospheric Depth Veil & Axial-Hub Sunlight Halo).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag enabling the O'Neill end-cap atmospheric veil & axial-hub halo pass. */
export const ENDCAP_VEIL_FLAG = 'endcap-veil';

/** Pass execution order: unused slot `PASS_ORDER.clouds + 65` (375), strictly after `solar-corona` (374) and before `post` (400). */
export const ENDCAP_VEIL_PASS_ORDER = PASS_ORDER.clouds + 65;

/** Uniform buffer size: 32 floats = 8 x vec4<f32> = 128 bytes. */
export const ENDCAP_VEIL_UNIFORM_FLOATS = 32;
export const ENDCAP_VEIL_UNIFORM_BYTES = ENDCAP_VEIL_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which the cylinder is treated as airless vacuum (`0`-draw skip). */
export const ENDCAP_VEIL_VACUUM_DENSITY = 0.02;

/** Minimum daylight factor below which the sunlit end-cap veil skips cleanly at deep night. */
export const ENDCAP_VEIL_MIN_DAYLIGHT = 0.02;

/** WCAG-calm maximum additive HDR radiance per channel. */
export const ENDCAP_VEIL_MAX_HDR = 0.22;

export type EndcapVeilMode = 'option-a' | 'option-b';

export type EndcapVeilSkipReason =
  | 'active'
  | 'uninitialized'
  | 'open-ring'
  | 'vacuum'
  | 'wrecked'
  | 'invalid-view'
  | 'zero-viewport'
  | 'night'
  | 'away-from-endcap'
  | 'disabled';

export interface EndcapVeilDebugOverride {
  /** Override daylight factor in `[0, 1]` for deterministic visual tests. */
  readonly daylight?: number;
  /** Override overall strength multiplier in `[0, 1]` (`0` forces `'disabled'` skip). */
  readonly strength?: number;
  /** Override animation timestamp in seconds. */
  readonly timeS?: number;
  /** Override reduced-motion freeze state. */
  readonly reducedMotion?: boolean;
}

export interface EndcapVeilOptions {
  /** Freeze slow atmospheric mist & spoke shimmer when user prefers reduced motion. */
  readonly reducedMotion?: boolean;
}
