// Pure types, constants, Option B glass-strip exclusion & vacuum-honesty helpers for
// M5 Warm Shelter Hearth Embers, Rising Smoke Plumes & Night-Shelter Beacon Glow
// (`?flags=shelter-hearth`, verified-unused order 311 = PASS_ORDER.clouds + 1).
import { absS, floorMod, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating M5 shelter hearth embers, smoke & beacon glow (`?flags=shelter-hearth`). */
export const SHELTER_HEARTH_FLAG = 'shelter-hearth';

/**
 * Pass order: verified-unused slot `PASS_ORDER.clouds + 1 = 311`
 * (strictly before `PASS_ORDER.resolve` `800`).
 */
export const SHELTER_HEARTH_PASS_ORDER = PASS_ORDER.clouds + 1; // 311

/** Single instanced vertical cylindrical hearth/plume/beacon billboard quad (`draw(6, visible)`). */
export const SHELTER_HEARTH_VERTS_PER_INSTANCE = 6;
/** Maximum visible hearths packed per frame (`high: 48`, `low: 24`). */
export const SHELTER_HEARTH_MAX_INSTANCES = 48;
export const SHELTER_HEARTH_LOW_INSTANCES = 24;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const SHELTER_HEARTH_INSTANCE_FLOATS = 12;
export const SHELTER_HEARTH_INSTANCE_BYTES = SHELTER_HEARTH_INSTANCE_FLOATS * 4;
/** 6 x vec4<f32> = 96 bytes per uniform block. */
export const SHELTER_HEARTH_UNIFORM_FLOATS = 24;
export const SHELTER_HEARTH_UNIFORM_BYTES = SHELTER_HEARTH_UNIFORM_FLOATS * 4;

/** Maximum camera AGL (m) above which ground shelter hearths fast-skip cleanly with 0 draws. */
export const SHELTER_HEARTH_MAX_AGL_M = 1400;
/** Maximum horizontal distance (m) at which hearths/beacons remain visible. */
export const SHELTER_HEARTH_MAX_DIST_M = 1200;
/** Relative air density at or below which exterior combustion smoke & sparks are strictly 0. */
export const SHELTER_HEARTH_VACUUM_DENSITY = 0.02;
/** WCAG-calm hue-preserving HDR luminance ceiling (`<= 0.85`). */
export const SHELTER_HEARTH_HDR_CAP = 0.85;
/** Hue-preserving HDR ceiling for deferred firelight illuminated onto ground & rocks. */
export const SHELTER_HEARTH_FIRELIGHT_HDR_CAP = 0.72;
/** Deferred firelight reach multiplier from hearth `radiusM`, clamped to `[13, 28]` m. */
export const SHELTER_HEARTH_FIRELIGHT_RADIUS_SCALE = 8.5;
export const SHELTER_HEARTH_FIRELIGHT_MIN_RADIUS_M = 13.0;
export const SHELTER_HEARTH_FIRELIGHT_MAX_RADIUS_M = 28.0;
/** Target GPU budget (ms) for deferred firelight across 4 near signal fires on hero tier. */
export const SHELTER_HEARTH_FIRELIGHT_GPU_BUDGET_MS = 0.08;
/** Default hearth ember/dome horizontal half-width (m). */
export const SHELTER_HEARTH_DEFAULT_RADIUS_M = 5.5;
/** Default rising smoke plume column height (m). */
export const SHELTER_HEARTH_DEFAULT_PLUME_HEIGHT_M = 28.0;

const WINDOW_STRIP_MARGIN = 0.015;

export type ShelterHearthSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'high-altitude'
  | 'no-hearths'
  | 'frustum-culled'
  | 'zero-viewport';

export interface ShelterHearthSource {
  /** Absolute circumferential position around the ring (m). */
  readonly s: number;
  /** Cross-ring position (m). */
  readonly u: number;
  /** Surface elevation of the hearth base (m). */
  readonly h: number;
  /** Normalized hearth warmth / fire intensity `[0, 1]` (default `0.85`). */
  readonly warmth?: number;
  /** Whether the night-shelter beacon lantern / induction glow is lit (default `true`). */
  readonly beaconLit?: boolean;
  /** Normalized beacon glow intensity `[0, 1]` (default `0.9` when `beaconLit !== false`). */
  readonly beaconIntensity?: number;
  /** Normalized rising woodsmoke plume density `[0, 1]` (default `0.8`, forced `0` in vacuum). */
  readonly smokeDensity?: number;
  /** Horizontal half-span of the hearth glow & smoke column (m, default `5.5`). */
  readonly radiusM?: number;
  /** Vertical height of the rising smoke/ember column (m, default `28`). */
  readonly plumeHeightM?: number;
  /** Deterministic phase offset `[0, 1]` (derived from position if omitted). */
  readonly phase01?: number;
}

export interface ShelterHearthPackOptions {
  /** Maximum packed instances (`high: 48`, `low: 24`). */
  readonly maxInstances?: number;
  /** Maximum horizontal visibility distance (m, default `1200`). */
  readonly maxDistM?: number;
  /** Enable deterministic ring-seeded fallback hearth when `hearths === null` (default `true`). */
  readonly fallbackEnabled?: boolean;
  /** Optional exterior air-density override (`<= 0.02` forces vacuum honesty). */
  readonly airDensityOverride?: number | null;
}

export interface ShelterHearthScratch {
  /** Preallocated camera basis `(fx, fy, fz, rx, ry, rz, ux, uy, uz)` + fallback buffer. */
  readonly basis: Float64Array;
  /** Preallocated fallback hearth coordinates `[s, u, h, phase]` for up to 3 standalone hearths. */
  readonly fallbackBuf: Float64Array;
}

export interface ShelterHearthPackResult {
  skipReason: ShelterHearthSkipReason;
  visibleCount: number;
  vacuumMode: boolean;
  excludedOptionB: number;
  frustumCulled: number;
  usedFallback: boolean;
}

export interface ShelterHearthPassStats {
  drawCalls: number;
  firelightDrawCalls: number;
  visibleCount: number;
  vacuumMode: boolean;
  excludedOptionB: number;
  frustumCulled: number;
  usedFallback: boolean;
  lastCoalesced: boolean;
  lastSkipReason: ShelterHearthSkipReason;
  usingF16: boolean;
  lastUploadedBytes: number;
}

/** Resolves the deferred ground/rock firelight reach radius (m) matching `firelight.wgsl`. */
export function shelterHearthFirelightRadiusM(radiusM: number): number {
  const safe = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : SHELTER_HEARTH_DEFAULT_RADIUS_M;
  return Math.min(
    SHELTER_HEARTH_FIRELIGHT_MAX_RADIUS_M,
    Math.max(SHELTER_HEARTH_FIRELIGHT_MIN_RADIUS_M, safe * SHELTER_HEARTH_FIRELIGHT_RADIUS_SCALE),
  );
}

export type ShelterHearthHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

/** Allocates reusable zero-GC scratch state for `packShelterHearthsInto()`. */
export function createShelterHearthScratch(): ShelterHearthScratch {
  return {
    basis: new Float64Array(9),
    fallbackBuf: new Float64Array(12),
  };
}

/** Allocates reusable zero-GC pack result struct for `packShelterHearthsInto()`. */
export function createShelterHearthPackResult(): ShelterHearthPackResult {
  return {
    skipReason: 'no-hearths',
    visibleCount: 0,
    vacuumMode: false,
    excludedOptionB: 0,
    frustumCulled: 0,
    usedFallback: false,
  };
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[-C/2, +C/2)`. */
export function wrapShelterDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/**
 * Resolves exterior relative air density for vacuum honesty (`<= 0.02` suppresses all combustion
 * smoke & flying embers, leaving only the warm electric induction beacon glow).
 */
export function resolveShelterHearthAirDensity(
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

/** True when exterior air density is at or below vacuum threshold (`<= 0.02`). */
export function isShelterHearthVacuum(
  ring: RingSpec | null | undefined,
  airDensityOverride?: number | null,
): boolean {
  return resolveShelterHearthAirDensity(ring, airDensityOverride) <= SHELTER_HEARTH_VACUUM_DENSITY;
}

/**
 * Returns the Option B `(land + window)` strip-pair count for a closed O'Neill cylinder,
 * normalizing omitted/non-finite `bands` on `ends === 'caps' && generator === 'oneill-banded-v1'`
 * to `3` pairs (`0` for Option A `bands <= 1` or open rings).
 */
export function shelterHearthOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  if (
    (rawBands === undefined || (typeof rawBands === 'number' && !Number.isFinite(rawBands))) &&
    ring.generator === 'oneill-banded-v1'
  ) {
    return 3;
  }
  return 0;
}

function isOneillWindowNorm(sNorm: number, pairs: number): boolean {
  return floorMod(floorMod(sNorm, 1) * pairs, 1) >= 0.5;
}

/**
 * O'Neill Option B glass-strip exclusion (even `6`, odd `3`, and defaulted omitted/non-finite
 * `bands` on `oneill-banded-v1` normalized via `shelterHearthOneillBandPairCount` -> `3L+3W`,
 * `1.5% + radiusM / circ` margin).
 * Always `false` on open rings (`ends === 'rim'`) and Option A continuous-land cylinders.
 */
export function isShelterHearthInOneillWindow(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly generator?: unknown;
        readonly circumferenceM?: number;
      }
    | null
    | undefined,
  absSM: number,
  radiusM = SHELTER_HEARTH_DEFAULT_RADIUS_M,
): boolean {
  const pairs = shelterHearthOneillBandPairCount(ring);
  if (!ring || pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!(typeof circ === 'number' && Number.isFinite(circ) && circ > 0)) return false;
  const safeS = Number.isFinite(absSM) ? absSM : 0;
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 0;
  const sNorm = floorMod(safeS / circ, 1);
  const margin = WINDOW_STRIP_MARGIN + Math.min(0.08, safeR / circ);
  return (
    isOneillWindowNorm(sNorm, pairs) ||
    isOneillWindowNorm(sNorm - margin, pairs) ||
    isOneillWindowNorm(sNorm + margin, pairs)
  );
}

/** Multi-tile wrap-safe Option B glass skylight bay exclusion predicate (`absS(pos)` + radius margin). */
export function isShelterHearthPosInOneillWindow(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'>
    | {
        readonly ends?: unknown;
        readonly bands?: unknown;
        readonly generator?: unknown;
        readonly circumferenceM?: number;
      }
    | null
    | undefined,
  pos: Readonly<RingPos> | null | undefined,
  radiusM = SHELTER_HEARTH_DEFAULT_RADIUS_M,
): boolean {
  if (!ring || !pos) return false;
  const totalS = absS(pos);
  if (!Number.isFinite(totalS)) return false;
  return isShelterHearthInOneillWindow(ring, totalS, radiusM);
}
