// Pure types, constants, vacuum honesty & O'Neill Option B Land-Strip moisture helpers for
// M3 High-Altitude Ice-Cloud Subsun & Plate-Crystal Mirror Pillar
// (`?flags=subsun-glitter`, verified-unused order 315 = PASS_ORDER.clouds + 5).
import { floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating M3 high-altitude ice-cloud subsun & mirror pillar (`?flags=subsun-glitter`). */
export const SUBSUN_GLITTER_FLAG = 'subsun-glitter';

/**
 * Pass order: verified-unused slot `PASS_ORDER.clouds + 5 = 315`
 * (strictly before `PASS_ORDER.resolve` `800`).
 */
export const SUBSUN_GLITTER_PASS_ORDER = PASS_ORDER.clouds + 5; // 315

/** 8 x vec4<f32> = 32 floats = 128 bytes per uniform block. */
export const SUBSUN_GLITTER_UNIFORM_FLOATS = 32;
export const SUBSUN_GLITTER_UNIFORM_BYTES = SUBSUN_GLITTER_UNIFORM_FLOATS * 4;

/** Relative air density at or below which ice-cloud subsun skips with exact 0 draws (vacuum honesty). */
export const SUBSUN_GLITTER_VACUUM_DENSITY = 0.05;
/** Minimum solar elevation sine required for a below-horizon subsun reflection (`> 0.03`). */
export const SUBSUN_GLITTER_MIN_SUN_ELEV = 0.03;
/** Underground camera elevation threshold (m) below which subsun fast-skips with 0 draws. */
export const SUBSUN_GLITTER_MIN_CAM_H_M = -2.0;
/** Space camera elevation threshold (m) above which atmospheric subsun fast-skips with 0 draws. */
export const SUBSUN_GLITTER_MAX_CAM_H_M = 18_000.0;
/** WCAG-calm hue-preserving HDR luminance ceiling (`<= 0.65`). */
export const SUBSUN_GLITTER_HDR_CAP = 0.65;
/** Outer angular bound (rad) covering subsun core + vertical plate-crystal mirror pillar (~25 deg). */
export const SUBSUN_GLITTER_CONE_RAD = 0.44;

export type SubsunGlitterHabitatMode = 'open-ring' | 'oneill-option-a' | 'oneill-option-b';

export type SubsunGlitterSkipReason =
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

export interface SubsunGlitterDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
  readonly airDensity?: number | null;
  readonly strength?: number | null;
}

export interface SubsunGlitterScratch {
  /** Preallocated camera basis `(fx, fy, fz, rx, ry, rz, ux, uy, uz)`. */
  readonly basis: Float64Array;
}

export interface SubsunGlitterPackResult {
  active: boolean;
  skipReason: SubsunGlitterSkipReason;
  habitatMode: SubsunGlitterHabitatMode;
  bandPairs: number;
  strength: number;
  subsunDot: number;
}

export interface SubsunGlitterPassStats {
  drawCalls: number;
  habitatMode: SubsunGlitterHabitatMode;
  bandPairs: number;
  strength: number;
  subsunDot: number;
  lastCoalesced: boolean;
  lastSkipReason: SubsunGlitterSkipReason;
  usingF16: boolean;
  /** Bytes uploaded via `queue.writeBuffer` on the last frame (`0` when steady-state deduplicated). */
  lastUploadedBytes: number;
}

/** Allocates reusable zero-GC scratch state for `packSubsunGlitterInto()`. */
export function createSubsunGlitterScratch(): SubsunGlitterScratch {
  return {
    basis: new Float64Array(9),
  };
}

/** Allocates reusable zero-GC pack result struct for `packSubsunGlitterInto()`. */
export function createSubsunGlitterPackResult(): SubsunGlitterPackResult {
  return {
    active: false,
    skipReason: 'uninitialized',
    habitatMode: 'open-ring',
    bandPairs: 0,
    strength: 0,
    subsunDot: -1,
  };
}

/** Classifies habitat geometry (`open-ring`, `oneill-option-a`, or `oneill-option-b`). */
export function resolveSubsunGlitterHabitatMode(
  ring:
    | Pick<RingSpec, 'ends' | 'bands'>
    | { readonly ends?: unknown; readonly bands?: unknown }
    | null
    | undefined,
): SubsunGlitterHabitatMode {
  if (!isCappedCylinder(ring)) return 'open-ring';
  return windowBandPairCount(ring) > 0 ? 'oneill-option-b' : 'oneill-option-a';
}

/** Resolves exterior atmospheric density for vacuum honesty (`<= 0.05` -> 0-draw skip). */
export function resolveSubsunGlitterAirDensity(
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

/** True when exterior atmosphere is too tenuous for ice-crystal clouds (`<= 0.05`). */
export function isSubsunGlitterVacuum(
  ring: RingSpec | null | undefined,
  airDensityOverride?: number | null,
): boolean {
  return resolveSubsunGlitterAirDensity(ring, airDensityOverride) <= SUBSUN_GLITTER_VACUUM_DENSITY;
}

/**
 * Checks whether circumferential coordinate `absS` falls over an O'Neill Option B glass window
 * strip (normalizing even `6` & odd `3` bands -> `3L+3W` via `windowBandPairCount` / `isOneillWindowStrip`).
 */
export function isSubsunGlitterInOneillWindow(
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
