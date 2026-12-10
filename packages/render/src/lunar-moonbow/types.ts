// Archlight & Nocturnal Moonbow (`?flags=lunar-moonbow`, order 388 = PASS_ORDER.clouds + 78).
// Shared constants and strict types with zero GPU or DOM dependencies.
import { PASS_ORDER } from '@arcward/core';

/** Feature flag enabling the nocturnal archlight moonbow pass (`?flags=lunar-moonbow`). */
export const LUNAR_MOONBOW_FLAG = 'lunar-moonbow';

/** Unused post-cloud pass order (`388`, after `banner-clouds` `387` and well before `post` `400`). */
export const LUNAR_MOONBOW_PASS_ORDER = PASS_ORDER.clouds + 78;

/** Uniform buffer size: 9 x vec4<f32> = 36 floats = 144 bytes (16-byte aligned). */
export const LUNAR_MOONBOW_UNIFORM_FLOATS = 36;
export const LUNAR_MOONBOW_UNIFORM_BYTES = LUNAR_MOONBOW_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density required for nocturnal mist & water-droplet refraction. */
export const LUNAR_MOONBOW_MIN_AIR_DENSITY = 0.02;

/** Maximum solar elevation (rad) for nocturnal moonbow activation (~ -1.15 deg below horizon). */
export const LUNAR_MOONBOW_MAX_SUN_ELEV_RAD = -0.02;

/** Minimum mist/humidity factor [0, 1] required; drier air skips with 0 draws. */
export const LUNAR_MOONBOW_MIN_HUMIDITY = 0.12;

/** Maximum altitude (m) where nocturnal coastal/valley mist persists before dry upper air skips. */
export const LUNAR_MOONBOW_MAX_MIST_ALT_M = 2400;

/** Near foreground distance (m) below which crisp terrain strictly occludes the moonbow (exact 0 RGB). */
export const LUNAR_MOONBOW_MIN_FOREGROUND_DIST_M = 110;

/** Outer cone half-angle enclosing the 51.5 deg secondary moonbow + faint outer veil. */
export const LUNAR_MOONBOW_OUTER_ANGLE_RAD = (55.8 * Math.PI) / 180;

/** WCAG-calm maximum additive HDR emission cap for scotopic/nocturnal pearlescent archlight. */
export const LUNAR_MOONBOW_MAX_HDR_CAP = 0.22;

export type LunarMoonbowHabitatMode = 'open-ring' | 'oneill-option-b';

export type LunarMoonbowSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'vacuum'
  | 'option-a'
  | 'daylight'
  | 'dry-clear'
  | 'zero-viewport'
  | 'invalid-view'
  | 'away';

export interface LunarMoonbowViewInput {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface LunarMoonbowDebugOverride {
  /** Override solar elevation (rad); `< -0.02` simulates local night. */
  readonly sunElevRad?: number;
  /** Override unit sun direction `(sx, sy, sz)` for deriving nocturnal archlight orientation. */
  readonly sunDir?: readonly [number, number, number];
  /** Override explicit unit archlight illumination direction `(lx, ly, lz)` (antiLight = -lightDir). */
  readonly archLightDir?: readonly [number, number, number];
  /** Override nocturnal mist/cascade humidity in `[0, 1]` (`< 0.12` forces `dry-clear` skip). */
  readonly humidity?: number;
  /** Override overall moonbow strength in `[0, 1]`. */
  readonly strength?: number;
  /** Override silvery-pearlescent archlight tint RGB. */
  readonly archTint?: readonly [number, number, number];
}

export interface LunarMoonbowPassOptions {
  readonly reducedMotion?: boolean;
  readonly active?: boolean;
}

export interface LunarMoonbowPackResult {
  active: boolean;
  reason: LunarMoonbowSkipReason;
  habitatMode: LunarMoonbowHabitatMode;
  bandPairs: number;
  strength: number;
  humidity: number;
  sunElevRad: number;
  dotAntiLight: number;
}
