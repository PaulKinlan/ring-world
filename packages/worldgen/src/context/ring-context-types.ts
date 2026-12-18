// RingContext constants, shared interfaces, and lightweight scratch constructors.
import type { MaterialData, ProvinceStyleData } from '@arcward/content';
import { type MaterialId, type RingKey, type RingSpec, TILE_BASE_M } from '@arcward/core';
import type { Octaves } from '@arcward/noise';

/** Sea level in M1: h <= 0 is submerged seabed (water), h > 0 is dry land. */
export const SEA_LEVEL_M = 0;

/** Elevation range of the ring-wide builder ocean/continent layer, metres. */
export const BUILDER_HEIGHT_SCALE_M = 900;

/** First-octave cell size of local terrain noise, metres (2^12 m = 64 level-0 tiles). */
export const LOCAL_CELL0_M = 4096;

/** Level-0 tiles per first-octave local terrain cell (4096 / 64 = 64). */
export const LOCAL_TILES_PER_CELL0 = LOCAL_CELL0_M / TILE_BASE_M;

/** Number of local terrain octaves: octave 0 = 4,096 m down to octave 11 = 2 m. */
export const TERRAIN_OCTAVES = 12;

/** Amplitude ratio between consecutive local terrain octaves (slightly rugged for crisp slopes). */
export const LOCAL_GAIN = 0.54;

/** Province jittered-grid cells across the ring width (uNorm in [-1, 1] -> [-2, 2]). */
export const PROVINCE_U_CELLS = 4;

/**
 * Half-width of smooth border blending between neighbouring provinces, in province cells.
 * With site jitter in [0.25, 0.75], the nearest site is at most sqrt(0.75^2 + 0.75^2) = 1.06066
 * away while every site outside the 3x3 neighbourhood is at least 1.25 away, leaving a gap
 * of 0.18934 > 0.18. Therefore the 3x3 search is mathematically exact and C1 continuous.
 */
export const PROVINCE_BLEND_WIDTH = 0.18;

/** Terrace strength factor (< 1 so terraces stay monotone with clear benches). */
export const TERRACE_STRENGTH = 0.75;

export function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/** Numeric MaterialIds resolved once from @arcward/content. */
export interface MaterialIds {
  readonly water: MaterialId;
  readonly sand: MaterialId;
  readonly grass: MaterialId;
  readonly rock: MaterialId;
  readonly snow: MaterialId;
  readonly foundation: MaterialId;
}

/** Pre-packed province style entry for allocation-free per-sample evaluation. */
export interface ProvinceStyleEntry {
  readonly index: number;
  readonly data: ProvinceStyleData;
  readonly heightAmplitudeM: number;
  readonly ridgeWeight: number;
  readonly terraceStepM: number;
  /** Palette RGB offsets indexed directly by MaterialId. */
  readonly offsetR: Float64Array;
  readonly offsetG: Float64Array;
  readonly offsetB: Float64Array;
}

/**
 * Blended province properties at one point on the ring.
 * Used by terrain layers, sampleCoarse, and later tasks such as worldgen-plants.
 */
export interface ProvinceBlend {
  /** Index of the dominant (nearest) province style in `ctx.provinceStyles`. */
  dominantIndex: number;
  /** Cell coordinates of the dominant province (wrapped in s). */
  cellS: number;
  cellU: number;
  /** Blended local terrain amplitude, metres. */
  heightAmplitudeM: number;
  /** Blended ridged-noise weight in [0, 1]. */
  ridgeWeight: number;
  /** Number of active contributing cells in the blend (1..9). */
  count: number;
  /** Normalised weights for active contributing cells (length 9, valid entries 0..count-1). */
  readonly weights: Float64Array;
  /** Style indices for active contributing cells (length 9, valid entries 0..count-1). */
  readonly styleIndices: Int32Array;
}

/** Allocates a reusable ProvinceBlend scratch object. */
export function createProvinceBlend(): ProvinceBlend {
  return {
    dominantIndex: 0,
    cellS: 0,
    cellU: 0,
    heightAmplitudeM: 0,
    ridgeWeight: 0,
    count: 0,
    weights: new Float64Array(9),
    styleIndices: new Int32Array(9),
  };
}

/** Precomputed, immutable per-ring generation context. Built once per RingSpec. */
export interface RingContext {
  readonly spec: RingSpec;
  readonly ringKey: RingKey;
  readonly waterLevelM: number;
  readonly tilesAround0: number;
  readonly invTilesAround0: number;
  readonly halfWidthM: number;
  readonly invHalfWidthM: number;

  // Layer 1: Builder layout (ocean and land bands).
  readonly builderPeriodS: number;
  readonly builderSeed: number;
  readonly builderSkew: number;
  readonly builderBandPhase: number;
  readonly builderBandAmp: number;
  readonly builderSeaOffset: number;
  readonly builderOctaves: Octaves;

  // Layer 2: Provinces (ring-wide jittered grid partition).
  readonly provincePeriodS: number;
  readonly provinceSeed: number;
  readonly provinceStyles: readonly ProvinceStyleEntry[];
  readonly provinceCdf: Float64Array;
  readonly maxProvinceAmplitudeM: number;
  readonly maxTerraceDisplacementM: number;

  // Layer 4: Local terrain (fbm + ridged, octaves cut by tile level).
  readonly localPeriodS: number;
  readonly fbmSeed: number;
  readonly ridgedSeed: number;
  readonly localOctaves: Octaves;

  // Materials and global height bounds.
  readonly materialIds: MaterialIds;
  readonly materialsById: readonly (MaterialData | undefined)[];
  readonly maxMaterialId: number;
  readonly maxPossibleHeightM: number;
  readonly minPossibleHeightM: number;
  readonly foundationBandM: number;
}
