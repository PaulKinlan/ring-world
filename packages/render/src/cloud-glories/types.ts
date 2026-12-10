// Pure types, constants, vacuum honesty & O'Neill Option B Land-Strip moisture helpers for
// M3 High-Altitude Pilot's Glory & Anti-Solar Cloud-Top Fogbow
// (`?flags=cloud-glories`, verified-unused order 314 = PASS_ORDER.clouds + 4).
import { floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating M3 high-altitude Pilot's Glory & cloud-top fogbow (`?flags=cloud-glories`). */
export const CLOUD_GLORIES_FLAG = 'cloud-glories';

/**
 * Pass order: verified-unused slot `PASS_ORDER.clouds + 4 = 314`
 * (strictly before `PASS_ORDER.resolve` `800`).
 */
export const CLOUD_GLORIES_PASS_ORDER = PASS_ORDER.clouds + 4; // 314

/** 8 x vec4<f32> = 32 floats = 128 bytes per uniform block. */
export const CLOUD_GLORIES_UNIFORM_FLOATS = 32;
export const CLOUD_GLORIES_UNIFORM_BYTES = CLOUD_GLORIES_UNIFORM_FLOATS * 4;

/** Relative air density at or below which cloud-top glories skip with exact 0 draws (vacuum honesty). */
export const CLOUD_GLORIES_VACUUM_DENSITY = 0.05;
/** Underground camera elevation threshold (m) below which cloud glories fast-skip with 0 draws. */
export const CLOUD_GLORIES_MIN_CAM_H_M = -2.0;
/** Space camera elevation threshold (m) above which atmospheric cloud glories fast-skip with 0 draws. */
export const CLOUD_GLORIES_MAX_CAM_H_M = 18_000.0;
/** WCAG-calm hue-preserving HDR luminance ceiling (`<= 0.60`). */
export const CLOUD_GLORIES_HDR_CAP = 0.6;
/** Primary Pilot's Glory angular radius (~4.4 deg = 0.077 rad) and outer white Fogbow (~38.5 deg = 0.672 rad). */
export const CLOUD_GLORIES_PRIMARY_RAD = 0.077;
export const CLOUD_GLORIES_FOGBOW_RAD = 0.672;

export type CloudGloriesHabitatMode = 'open-ring' | 'oneill-option-a' | 'oneill-option-b';

export type CloudGloriesSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'night'
  | 'vacuum'
  | 'underground'
  | 'space'
  | 'looking-away'
  | 'zero-viewport';

export interface CloudGloriesDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
  readonly airDensity?: number | null;
  readonly strength?: number | null;
}

export interface CloudGloriesScratch {
  /** Preallocated camera basis `(fx, fy, fz, rx, ry, rz, ux, uy, uz)`. */
  readonly basis: Float64Array;
}

export interface CloudGloriesPackResult {
  active: boolean;
  skipReason: CloudGloriesSkipReason;
  habitatMode: CloudGloriesHabitatMode;
  bandPairs: number;
  strength: number;
  antiSolarDot: number;
}

export interface CloudGloriesPassStats {
  drawCalls: number;
  habitatMode: CloudGloriesHabitatMode;
  bandPairs: number;
  strength: number;
  antiSolarDot: number;
  lastCoalesced: boolean;
  lastSkipReason: CloudGloriesSkipReason;
  usingF16: boolean;
}

/** Allocates reusable zero-GC scratch state for `packCloudGloriesInto()`. */
export function createCloudGloriesScratch(): CloudGloriesScratch {
  return {
    basis: new Float64Array(9),
  };
}

/** Allocates reusable zero-GC pack result struct for `packCloudGloriesInto()`. */
export function createCloudGloriesPackResult(): CloudGloriesPackResult {
  return {
    active: false,
    skipReason: 'uninitialized',
    habitatMode: 'open-ring',
    bandPairs: 0,
    strength: 0,
    antiSolarDot: -1,
  };
}

/** Classifies habitat geometry (`open-ring`, `oneill-option-a`, or `oneill-option-b`). */
export function resolveCloudGloriesHabitatMode(
  ring:
    | Pick<RingSpec, 'ends' | 'bands'>
    | { readonly ends?: unknown; readonly bands?: unknown }
    | null
    | undefined,
): CloudGloriesHabitatMode {
  if (!isCappedCylinder(ring)) return 'open-ring';
  return windowBandPairCount(ring) > 0 ? 'oneill-option-b' : 'oneill-option-a';
}

/** Resolves exterior atmospheric density for vacuum honesty (`<= 0.05` -> 0-draw skip). */
export function resolveCloudGloriesAirDensity(
  ring: RingSpec | null | undefined,
  airDensityOverride?: number | null,
): number {
  if (
    airDensityOverride !== null &&
    airDensityOverride !== undefined &&
    Number.isFinite(airDensityOverride)
  ) {
    return Math.max(0, airDensityOverride);
  }
  const raw = ring?.atmosphere?.density;
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.max(0, raw) : 1;
}

/** True when exterior atmosphere is too tenuous for cloud-top droplets (`<= 0.05`). */
export function isCloudGloriesVacuum(
  ring: RingSpec | null | undefined,
  airDensityOverride?: number | null,
): boolean {
  return resolveCloudGloriesAirDensity(ring, airDensityOverride) <= CLOUD_GLORIES_VACUUM_DENSITY;
}

/**
 * Checks whether circumferential coordinate `absS` falls over an O'Neill Option B glass window
 * strip (normalizing even `6` & odd `3` bands -> `3L+3W` via `windowBandPairCount` / `isOneillWindowStrip`).
 */
export function isCloudGloryInOneillWindow(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly circumferenceM?: number }
    | null
    | undefined,
  absS: number,
): boolean {
  if (!ring || windowBandPairCount(ring) <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  const safeS = Number.isFinite(absS) ? absS : 0;
  return isOneillWindowStrip(ring, floorMod(safeS / circ, 1));
}
