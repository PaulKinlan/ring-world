// Types, constants, and uniform layout for `?flags=galactic-rift`
// (Nocturnal Galactic Plane Star-Cloud Band & Dark Interstellar Dust Rift — Open Ring + O'Neill Option B Window Sky).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag enabling the nocturnal galactic plane star-cloud band & dark dust rift pass. */
export const GALACTIC_RIFT_FLAG = 'galactic-rift';

/** Pass execution order: unused slot `PASS_ORDER.clouds + 72` (382), strictly after `salt-mirage` (381) and before `post` (400). */
export const GALACTIC_RIFT_PASS_ORDER = PASS_ORDER.clouds + 72;

/** Uniform buffer size: 40 floats = 10 x vec4<f32> = 160 bytes. */
export const GALACTIC_RIFT_UNIFORM_FLOATS = 40;
export const GALACTIC_RIFT_UNIFORM_BYTES = GALACTIC_RIFT_UNIFORM_FLOATS * 4;

/** Maximum daylight factor above which bright sky washes out the galactic plane (`0`-draw skip). */
export const GALACTIC_RIFT_MAX_DAYLIGHT = 0.35;

/** Maximum solar visibility for shadow-square eclipse activation during geometric daytime. */
export const GALACTIC_RIFT_ECLIPSE_SUN_VIS = 0.05;

/** Solar elevation below which nocturnal sky activates (`rad`). */
export const GALACTIC_RIFT_NIGHT_SUN_ELEV_RAD = -0.02;

/** WCAG-calm maximum additive HDR radiance per channel. */
export const GALACTIC_RIFT_MAX_HDR = 0.2;

export type GalacticRiftMode = 'open-ring' | 'oneill-option-b';

export type GalacticRiftSkipReason =
  | 'active'
  | 'uninitialized'
  | 'option-a'
  | 'wrecked'
  | 'zero-viewport'
  | 'invalid-view'
  | 'daylight'
  | 'disabled';

export interface GalacticRiftDebugOverride {
  /** Override daylight factor in `[0, 1]` (`0` = deep night, `1` = bright noon). */
  readonly daylight?: number;
  /** Override solar elevation in radians. */
  readonly sunElevRad?: number;
  /** Override solar visibility fraction in `[0, 1]`. */
  readonly sunVisible?: number;
  /** Override galactic ascending-node azimuth in radians for deterministic tests. */
  readonly nodeAzimuthRad?: number;
  /** Override galactic plane inclination tilt in radians (default `~1.15 rad`). */
  readonly planeTiltRad?: number;
  /** Override overall strength multiplier in `[0, 1]` (`0` forces `'disabled'` skip). */
  readonly strength?: number;
  /** Override animation timestamp in seconds. */
  readonly timeS?: number;
  /** Override reduced-motion freeze state. */
  readonly reducedMotion?: boolean;
}

export interface GalacticRiftOptions {
  /** Freeze subtle celestial drift when user prefers reduced motion. */
  readonly reducedMotion?: boolean;
}
