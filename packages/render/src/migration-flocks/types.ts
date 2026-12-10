// Pure types, constants, vacuum honesty & O'Neill cylinder containment helpers for
// M3 Seasonal Sky-Migration V-Formations & High-Altitude Thermal Flocks
// (`?flags=migration-flocks`, verified-unused order 312 = PASS_ORDER.clouds + 2).
import { floorMod, PASS_ORDER, type RingSpec } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating M3 seasonal sky-migration V-formations & thermal flocks (`?flags=migration-flocks`). */
export const MIGRATION_FLOCKS_FLAG = 'migration-flocks';

/**
 * Pass order: verified-unused slot `PASS_ORDER.clouds + 2 = 312`
 * (strictly before `PASS_ORDER.resolve` `800`).
 */
export const MIGRATION_FLOCKS_PASS_ORDER = PASS_ORDER.clouds + 2; // 312

/** Articulated 4-triangle soaring bird silhouette (`draw(12, visible)`): left wing, right wing, body, tail. */
export const MIGRATION_FLOCKS_VERTS_PER_INSTANCE = 12;
/** Maximum individual migratory birds packed per frame (`high: 320`, `low: 144`). */
export const MIGRATION_FLOCKS_MAX_INSTANCES = 320;
export const MIGRATION_FLOCKS_LOW_INSTANCES = 144;
/** 3 x vec4<f32> = 48 bytes per GPU bird instance. */
export const MIGRATION_FLOCKS_INSTANCE_FLOATS = 12;
export const MIGRATION_FLOCKS_INSTANCE_BYTES = MIGRATION_FLOCKS_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per uniform block. */
export const MIGRATION_FLOCKS_UNIFORM_FLOATS = 20;
export const MIGRATION_FLOCKS_UNIFORM_BYTES = MIGRATION_FLOCKS_UNIFORM_FLOATS * 4;

/** Relative air density at or below which airborne flocks strictly skip with 0 draws (vacuum honesty). */
export const MIGRATION_FLOCKS_VACUUM_DENSITY = 0.05;
/** Underground camera elevation threshold (m) below which sky flocks fast-skip with 0 draws. */
export const MIGRATION_FLOCKS_MIN_CAM_H_M = -2.0;
/** Space/exosphere camera elevation threshold (m) above which atmospheric flocks fast-skip with 0 draws. */
export const MIGRATION_FLOCKS_MAX_CAM_H_M = 6000.0;
/** Nominal high-altitude migration band (`80 m -> 2,400 m` AGL). */
export const MIGRATION_FLOCKS_MIN_ALT_M = 80.0;
export const MIGRATION_FLOCKS_MAX_ALT_M = 2400.0;
/** O'Neill cylinder radial containment ceiling (`<= 0.85 * R`). */
export const MIGRATION_FLOCKS_ONEILL_CEIL_FRAC = 0.85;
/** Maximum horizontal visibility range (m) for distant V-formations & thermal kettles. */
export const MIGRATION_FLOCKS_MAX_DIST_M = 2800.0;
/** WCAG-calm hue-preserving HDR luminance ceiling (`<= 0.70`). */
export const MIGRATION_FLOCKS_HDR_CAP = 0.7;

const WINDOW_STRIP_MARGIN = 0.015;

export type MigrationSeasonQuarter = 0 | 1 | 2 | 3;

export type MigrationFlocksSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'vacuum'
  | 'underground'
  | 'space'
  | 'zero-intensity'
  | 'frustum-culled'
  | 'zero-viewport';

export interface MigrationFlocksState {
  /** Seasonal corridor heading in local `(s, u)` plane (radians, `0` = `+s` spinward). */
  readonly headingRad?: number;
  /** Normalized seasonal migration intensity `[0, 1]` (`<= 0.02` skips cleanly). */
  readonly intensity?: number;
  /** Seasonal quarter `0..3` (spring, summer, autumn, winter) shaping plumage warmth & flock cadence. */
  readonly seasonQuarter?: number;
}

export interface MigrationFlocksPackOptions {
  /** Maximum packed bird instances (`high: 320`, `low: 144`). */
  readonly maxInstances?: number;
  /** Maximum horizontal visibility range (m, default `2800`). */
  readonly maxDistM?: number;
  /** Optional exterior air-density override (`<= 0.05` triggers vacuum fast-skip). */
  readonly airDensityOverride?: number | null;
}

export interface MigrationFlocksScratch {
  /** Preallocated camera basis `(fx, fy, fz, rx, ry, rz, ux, uy, uz)`. */
  readonly basis: Float64Array;
}

export interface MigrationFlocksPackResult {
  skipReason: MigrationFlocksSkipReason;
  visibleCount: number;
  skeinCount: number;
  thermalCount: number;
  frustumCulledClusters: number;
  excludedOptionBThermals: number;
  altitudeCeilingM: number;
}

export interface MigrationFlocksPassStats {
  drawCalls: number;
  visibleCount: number;
  skeinCount: number;
  thermalCount: number;
  frustumCulledClusters: number;
  excludedOptionBThermals: number;
  altitudeCeilingM: number;
  lastCoalesced: boolean;
  lastSkipReason: MigrationFlocksSkipReason;
  usingF16: boolean;
}

/** Allocates reusable zero-GC scratch state for `packMigrationFlocksInto()`. */
export function createMigrationFlocksScratch(): MigrationFlocksScratch {
  return {
    basis: new Float64Array(9),
  };
}

/** Allocates reusable zero-GC pack result struct for `packMigrationFlocksInto()`. */
export function createMigrationFlocksPackResult(): MigrationFlocksPackResult {
  return {
    skipReason: 'zero-intensity',
    visibleCount: 0,
    skeinCount: 0,
    thermalCount: 0,
    frustumCulledClusters: 0,
    excludedOptionBThermals: 0,
    altitudeCeilingM: MIGRATION_FLOCKS_MAX_ALT_M,
  };
}

/** Resolves exterior atmospheric density for vacuum honesty (`<= 0.05` -> 0-draw skip). */
export function resolveMigrationFlocksAirDensity(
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

/** True when exterior atmosphere is too tenuous for winged flight (`<= 0.05`). */
export function isMigrationFlocksVacuum(
  ring: RingSpec | null | undefined,
  airDensityOverride?: number | null,
): boolean {
  return (
    resolveMigrationFlocksAirDensity(ring, airDensityOverride) <= MIGRATION_FLOCKS_VACUUM_DENSITY
  );
}

/**
 * Computes maximum safe flock altitude (m), enforcing `<= 0.85 * R` cylinder containment
 * on capped O'Neill habitats (Option A & Option B even `6` / odd `3` bands).
 */
export function resolveMigrationFlocksAltitudeCeiling(ring: RingSpec | null | undefined): number {
  if (!ring || !isCappedCylinder(ring)) {
    return MIGRATION_FLOCKS_MAX_ALT_M;
  }
  const radiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 3200;
  const oneillCeil = radiusM * MIGRATION_FLOCKS_ONEILL_CEIL_FRAC;
  return Math.max(MIGRATION_FLOCKS_MIN_ALT_M, Math.min(MIGRATION_FLOCKS_MAX_ALT_M, oneillCeil));
}

/**
 * Checks whether circumferential coordinate `absS` lies over an O'Neill Option B glass window strip
 * (normalizing even `6` & odd `3` bands -> `3L+3W` via `windowBandPairCount` / `isOneillWindowStrip`).
 * Used so warm thermal updraft columns form strictly over Land Strips rather than glass bays.
 */
export function isMigrationFlockInOneillWindow(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly circumferenceM?: number }
    | null
    | undefined,
  absS: number,
  radiusM = 80,
): boolean {
  if (!ring || windowBandPairCount(ring) <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  const safeS = Number.isFinite(absS) ? absS : 0;
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 0;
  const sNorm = floorMod(safeS / circ, 1);
  const margin = WINDOW_STRIP_MARGIN + Math.min(0.06, safeR / circ);
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, floorMod(sNorm - margin, 1)) ||
    isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))
  );
}
