// Types, constants, and uniform layout for `?flags=cirrus-wisps`
// (High-Altitude Cirrus Mare's-Tail Ice-Crystal Wisps — Open Ring + O'Neill Option B Window Sky).
import { PASS_ORDER } from '@arcward/core';

/** Feature flag enabling high-altitude cirrus mare's-tail ice-crystal wisps (`?flags=cirrus-wisps`). */
export const CIRRUS_WISPS_FLAG = 'cirrus-wisps';

/** Pass execution order: unused slot `PASS_ORDER.clouds + 80` (390), strictly before `post` (400). */
export const CIRRUS_WISPS_PASS_ORDER = PASS_ORDER.clouds + 80;

/** Uniform buffer size: 36 floats = 9 x vec4<f32> = 144 bytes. */
export const CIRRUS_WISPS_UNIFORM_FLOATS = 36;
export const CIRRUS_WISPS_UNIFORM_BYTES = CIRRUS_WISPS_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which high-altitude cirrus ice crystals cannot form (`0`-draw skip). */
export const CIRRUS_WISPS_VACUUM_DENSITY = 0.02;

/** Minimum solar elevation (rad) below which high-altitude cirrus falls into deep shadow (`0`-draw skip). */
export const CIRRUS_WISPS_MIN_SUN_ELEV_RAD = -0.14;

/** WCAG-calm maximum additive HDR radiance per channel. */
export const CIRRUS_WISPS_MAX_HDR = 0.28;

export type CirrusWispsMode = 'open-ring' | 'oneill-option-b';

export type CirrusWispsSkipReason =
  | 'active'
  | 'uninitialized'
  | 'option-a'
  | 'wrecked'
  | 'vacuum'
  | 'deep-night'
  | 'zero-viewport'
  | 'invalid-view'
  | 'disabled';

export interface CirrusWispsDebugOverride {
  /** Override solar elevation in radians (`> 0.25` midday silver-white, `-0.12..0.15` gold-apricot-rose twilight). */
  readonly sunElevRad?: number;
  /** Override daylight/sun visibility factor in `[0, 1]`. */
  readonly daylight?: number;
  /** Override jet-stream heading azimuth in radians. */
  readonly jetAzimuthRad?: number;
  /** Override overall strength multiplier in `[0, 1]` (`0` forces `'disabled'` skip). */
  readonly strength?: number;
  /** Override animation timestamp in seconds. */
  readonly timeS?: number;
  /** Override reduced-motion freeze state. */
  readonly reducedMotion?: boolean;
}

export interface CirrusWispsOptions {
  /** Freeze high-altitude jet-stream drift when user prefers reduced motion. */
  readonly reducedMotion?: boolean;
}
