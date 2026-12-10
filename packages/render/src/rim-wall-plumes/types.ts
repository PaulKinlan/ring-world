// Pure types, constants, vacuum honesty & O'Neill Option B Land-Strip condensation helpers
// for M4/M6 Rim-Wall Orographic Condensation Plumes & End-Cap Vapor Cascades
// (`?flags=rim-wall-plumes`, verified-unused order 313 = PASS_ORDER.clouds + 3).
import { floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating M4/M6 rim-wall orographic plumes & end-cap vapor cascades (`?flags=rim-wall-plumes`). */
export const RIM_WALL_PLUMES_FLAG = 'rim-wall-plumes';

/**
 * Pass order: verified-unused slot `PASS_ORDER.clouds + 3 = 313`
 * (strictly before `PASS_ORDER.resolve` `800`).
 */
export const RIM_WALL_PLUMES_PASS_ORDER = PASS_ORDER.clouds + 3; // 313

/** Single instanced rim-wall-clinging orographic condensation curtain quad (`draw(6, visible)`). */
export const RIM_WALL_PLUMES_VERTS_PER_INSTANCE = 6;
/** Maximum visible rim-wall plume curtains per frame (`high: 96`, `low: 48`). */
export const RIM_WALL_PLUMES_MAX_INSTANCES = 96;
export const RIM_WALL_PLUMES_LOW_INSTANCES = 48;
/** 3 x vec4<f32> = 48 bytes per GPU plume instance. */
export const RIM_WALL_PLUMES_INSTANCE_FLOATS = 12;
export const RIM_WALL_PLUMES_INSTANCE_BYTES = RIM_WALL_PLUMES_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per uniform block. */
export const RIM_WALL_PLUMES_UNIFORM_FLOATS = 20;
export const RIM_WALL_PLUMES_UNIFORM_BYTES = RIM_WALL_PLUMES_UNIFORM_FLOATS * 4;

/** Relative air density at or below which condensation plumes skip with exact 0 draws (vacuum honesty). */
export const RIM_WALL_PLUMES_VACUUM_DENSITY = 0.05;
/** Underground camera elevation threshold (m) below which rim plumes fast-skip with 0 draws. */
export const RIM_WALL_PLUMES_MIN_CAM_H_M = -2.0;
/** Space camera elevation threshold (m) above which atmospheric rim plumes fast-skip with 0 draws. */
export const RIM_WALL_PLUMES_MAX_CAM_H_M = 12000.0;
/** O'Neill cylinder radial containment ceiling (`<= 0.85 * R`). */
export const RIM_WALL_PLUMES_ONEILL_CEIL_FRAC = 0.85;
/** WCAG-calm hue-preserving HDR luminance ceiling (`<= 0.75`). */
export const RIM_WALL_PLUMES_HDR_CAP = 0.75;

const WINDOW_STRIP_MARGIN = 0.015;

export type RimWallPlumesHabitatMode = 'open-ring' | 'oneill-option-a' | 'oneill-option-b';

export type RimWallPlumesSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'vacuum'
  | 'underground'
  | 'space'
  | 'far-from-rim'
  | 'frustum-culled'
  | 'zero-viewport';

export interface RimWallPlumesPackOptions {
  /** Maximum packed curtain instances (`high: 96`, `low: 48`). */
  readonly maxInstances?: number;
  /** Maximum cross-ring distance from wall (m) at which curtains render. */
  readonly maxWallDistM?: number;
  /** Optional exterior air-density override (`<= 0.05` triggers vacuum 0-draw skip). */
  readonly airDensityOverride?: number | null;
}

export interface RimWallPlumesScratch {
  /** Preallocated camera basis `(fx, fy, fz, rx, ry, rz, ux, uy, uz)`. */
  readonly basis: Float64Array;
}

export interface RimWallPlumesPackResult {
  skipReason: RimWallPlumesSkipReason;
  habitatMode: RimWallPlumesHabitatMode;
  visibleCount: number;
  excludedOptionB: number;
  frustumCulled: number;
  maxPlumeTopM: number;
}

export interface RimWallPlumesPassStats {
  drawCalls: number;
  habitatMode: RimWallPlumesHabitatMode;
  visibleCount: number;
  excludedOptionB: number;
  frustumCulled: number;
  maxPlumeTopM: number;
  lastCoalesced: boolean;
  lastSkipReason: RimWallPlumesSkipReason;
  usingF16: boolean;
}

/** Allocates reusable zero-GC scratch state for `packRimWallPlumesInto()`. */
export function createRimWallPlumesScratch(): RimWallPlumesScratch {
  return {
    basis: new Float64Array(9),
  };
}

/** Allocates reusable zero-GC pack result struct for `packRimWallPlumesInto()`. */
export function createRimWallPlumesPackResult(): RimWallPlumesPackResult {
  return {
    skipReason: 'far-from-rim',
    habitatMode: 'open-ring',
    visibleCount: 0,
    excludedOptionB: 0,
    frustumCulled: 0,
    maxPlumeTopM: 0,
  };
}

/** Classifies habitat geometry (`open-ring`, `oneill-option-a`, or `oneill-option-b`). */
export function resolveRimWallPlumesHabitatMode(
  ring:
    | Pick<RingSpec, 'ends' | 'bands'>
    | { readonly ends?: unknown; readonly bands?: unknown }
    | null
    | undefined,
): RimWallPlumesHabitatMode {
  if (!isCappedCylinder(ring)) return 'open-ring';
  return windowBandPairCount(ring) > 0 ? 'oneill-option-b' : 'oneill-option-a';
}

/** Resolves exterior atmospheric density for vacuum honesty (`<= 0.05` -> 0-draw skip). */
export function resolveRimWallPlumesAirDensity(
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

/** True when exterior atmosphere is too tenuous for orographic condensation (`<= 0.05`). */
export function isRimWallPlumesVacuum(
  ring: RingSpec | null | undefined,
  airDensityOverride?: number | null,
): boolean {
  return resolveRimWallPlumesAirDensity(ring, airDensityOverride) <= RIM_WALL_PLUMES_VACUUM_DENSITY;
}

/**
 * Checks whether circumferential coordinate `absS` (plus `halfSpanM` margin) falls on an
 * O'Neill Option B glass window strip (normalizing even `6` & odd `3` bands -> `3L+3W`).
 * Ensures end-cap vapor cascades condense strictly over humid Land Strips, never on glass bays.
 */
export function isRimWallPlumeInOneillWindow(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly circumferenceM?: number }
    | null
    | undefined,
  absS: number,
  halfSpanM = 350,
): boolean {
  if (!ring || windowBandPairCount(ring) <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  const safeS = Number.isFinite(absS) ? absS : 0;
  const safeSpan = Number.isFinite(halfSpanM) && halfSpanM > 0 ? halfSpanM : 0;
  const sNorm = floorMod(safeS / circ, 1);
  const margin = WINDOW_STRIP_MARGIN + Math.min(0.06, safeSpan / circ);
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, floorMod(sNorm - margin, 1)) ||
    isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))
  );
}
