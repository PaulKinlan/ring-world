// O'Neill Option B glass-strip exclusion & tailored per-generator canopy/flora profiles
// (`packages/worldgen/src/life/placement/profiles.ts`, M3 Living Ring).
// Pure @arcward/detmath + @arcward/core arithmetic, zero per-call heap allocations on hot paths,
// and 100% identity bypass for `'ring-v1'` so golden placement fingerprints stay bit-exact.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { lineageValues, resolveByLineage } from '../../generators/lineage.ts';

/** Classic Island Three Option B alternating land/window pair count (`6` strips -> `3` land + `3` glass). */
const DEFAULT_OPTION_B_BAND_PAIRS = 3;

/** Maximum alternating O'Neill Option B land/window pair count honored by plant placement profiles. */
export const MAX_PLANT_OPTION_B_PAIRS = 12;

/**
 * Phase half-width margin around Option B land/window boundaries (`2.5%` of each land+window pair),
 * matching `BAND_MULLION_HALF_PHASE` in `oneill-banded-v1.ts` so trees never spawn on recessed
 * glazing or overhang the structural mullion sill on any generator combined with `ends: 'caps'`.
 */
export const PLANT_ONEILL_SEAM_MARGIN_PHASE = 0.025;

/** Tailored non-`'ring-v1'` canopy density and biome-flora profile for a pluggable generator. */
export interface GeneratorCanopyProfile {
  /** Registered (or forward-compatible) pluggable generator id. */
  readonly id: string;
  /** Overall canopy cover multiplier applied to province base cover (clamped to `[0, 1]`). */
  readonly canopyCoverScale: number;
  /** Additive moisture proxy shift in `[-1, 1]` applied to elevation-derived wetness. */
  readonly moistureBias: number;
  /** Per-material cover multipliers relative to default material cover factors (clamped to `[0, 1]`). */
  readonly materialScale: {
    readonly grass: number;
    readonly sand: number;
    readonly rock: number;
    readonly snow: number;
  };
  /** Altitude (m) where general canopy cover starts tapering toward zero. */
  readonly altFadeStartM: number;
  /** Altitude (m) where general canopy cover reaches zero. */
  readonly altFadeEndM: number;
  /** Terrain slope (rise/run) where general canopy cover starts tapering toward zero. */
  readonly slopeFadeStart: number;
  /** Terrain slope (rise/run) where general canopy cover reaches zero. */
  readonly slopeFadeEnd: number;
  /** Littoral shoreline base cover multiplier at `h = 0 m` in `[0, 1]`. */
  readonly shoreMinFactor: number;
  /** Elevation (m) above sea level where shoreline taper reaches `1.0`. */
  readonly shoreBlendM: number;
  /** Per-species density multipliers keyed by `PlantSpecies.id` (omitted species default to `1.0`). */
  readonly speciesWeights: Readonly<Record<string, number>>;
}

/**
 * Resolves the active O'Neill Option B alternating land/window pair count for flora placement:
 * - Open rings (`ends !== 'caps'`): `0` (Option B exclusion inactive).
 * - Even `bands >= 2` (canonical `ring-spec.ts` contract, e.g. `6` -> `3` pairs of `3L+3W`).
 * - Odd `bands >= 3` (defensive pair-count compatibility, e.g. `3` -> `3` pairs of `3L+3W`).
 * - `bands <= 1` or omitted: `3` pairs when `generator === 'oneill-banded-v1'`, else `0` (Option A).
 */
export function resolvePlantOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(MAX_PLANT_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
}

/**
 * Overflow-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`, staying finite
 * at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapPlantAbsS(ts0: number, s: number, circumferenceM: number): number {
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  let wrapped: number;
  if (Math.abs(ts0) <= 1e13 && Math.abs(s) <= 1e15) {
    wrapped = floorMod(ts0 * TILE_BASE_M + s, circumferenceM);
  } else {
    const tilesPerRing = circumferenceM / TILE_BASE_M;
    const tsPart =
      Number.isInteger(tilesPerRing) && tilesPerRing > 0
        ? floorMod(ts0, tilesPerRing) * TILE_BASE_M
        : floorMod(floorMod(ts0, circumferenceM) * TILE_BASE_M, circumferenceM);
    const sPart = floorMod(s, circumferenceM);
    wrapped = floorMod(tsPart + sPart, circumferenceM);
  }
  if (!Number.isFinite(wrapped) || wrapped === 0) return 0;
  return wrapped;
}

/**
 * Allocation-free check whether normalized circumferential coordinate `sNorm` lies inside an
 * O'Neill Option B transparent glass strip (`phase >= 0.5`) or its structural mullion seam margin
 * (`phase < seamMargin` or `phase >= 0.5 - seamMargin`).
 */
export function isOptionBPhaseInWindow(
  sNorm: number,
  bandPairs: number,
  seamMarginPhase = PLANT_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  if (!Number.isFinite(bandPairs) || bandPairs <= 0) return false;
  if (!Number.isFinite(sNorm)) return true;
  const margin = Number.isFinite(seamMarginPhase) ? clamp(seamMarginPhase, 0, 0.2) : 0;
  const sFrac = floorMod(sNorm, 1);
  const phase = floorMod(sFrac * bandPairs, 1);
  return phase >= 0.5 - margin || phase < margin;
}

/**
 * True when normalized circumferential coordinate `sNorm` (`[0, 1)`) lies on an O'Neill Option B
 * glass window strip or mullion seam margin for `spec`. Returns `false` for open rings and Option A
 * continuous-land cylinders.
 */
export function isPlantInOneillOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  sNorm: number,
  seamMarginPhase = PLANT_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  const pairs = resolvePlantOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  return isOptionBPhaseInWindow(sNorm, pairs, seamMarginPhase);
}

/**
 * Multi-tile precision helper returning `true` when `RingPos` lies inside an O'Neill Option B
 * structural glass window strip or mullion seam margin using overflow-safe `wrapPlantAbsS`.
 */
export function isPlantPosInOneillOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  seamMarginPhase = PLANT_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return false;
  }
  const c = spec.circumferenceM;
  if (!Number.isFinite(c) || c <= 0) return false;
  const sNorm = wrapPlantAbsS(pos.ts0, pos.s, c) / c;
  if (!Number.isFinite(sNorm)) return false;
  return isPlantInOneillOptionBWindow(spec, sNorm, seamMarginPhase);
}

/**
 * Conservative O(1) tile-level check: true only when the entire circumferential span
 * `[sNormMin, sNormMin + tileSNormSpan]` of a 256 m plant tile lies strictly inside a single
 * Option B glass+mullion exclusion band (never straddling a land strip).
 */
export function isPlantTileEntirelyInOptionBWindow(
  sNormMin: number,
  tileSNormSpan: number,
  bandPairs: number,
  seamMarginPhase = PLANT_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  if (bandPairs <= 0) return false;
  if (!Number.isFinite(sNormMin) || !Number.isFinite(tileSNormSpan) || tileSNormSpan <= 0) {
    return false;
  }
  const margin = Number.isFinite(seamMarginPhase) ? clamp(seamMarginPhase, 0, 0.2) : 0;
  const phaseSpan = tileSNormSpan * bandPairs;
  // A land interior spans [margin, 0.5 - margin); if the tile spans >= half a cycle or exceeds
  // the glass+mullion width (0.5 + 2 * margin), it could cross into land.
  const exclWidth = 0.5 + 2 * margin;
  if (phaseSpan >= exclWidth) return false;
  const phaseStart = floorMod(floorMod(sNormMin, 1) * bandPairs, 1);
  // Shift phase so the contiguous exclusion interval [0.5 - margin, 1 + margin) starts at 0.
  const shifted = floorMod(phaseStart - (0.5 - margin), 1);
  return shifted + phaseSpan <= exclWidth;
}

/**
 * Tailored botanical canopy profiles for non-`'ring-v1'` pluggable generators.
 * `'ring-v1'` is intentionally omitted (returns `null`) so golden placement stays 100% bit-exact.
 * Includes forward-compatible entries for `'mangrove-deltas-v1'` and `'obsidian-steppes-v1'`.
 */
const GENERATOR_CANOPY_PROFILES: Readonly<Record<string, GeneratorCanopyProfile>> = {
  // --- Newest pluggable worlds (Wave 600–700 + upcoming #3358) ---
  'badlands-hoodoos-v1': {
    id: 'badlands-hoodoos-v1',
    canopyCoverScale: 0.36,
    moistureBias: -0.58,
    materialScale: { grass: 0.9, sand: 0.95, rock: 0.72, snow: 0.4 },
    altFadeStartM: 850,
    altFadeEndM: 1400,
    slopeFadeStart: 0.42,
    slopeFadeEnd: 1.05,
    shoreMinFactor: 0.72,
    shoreBlendM: 8,
    speciesWeights: {
      'ember-parasol': 1.65,
      'orchid-spire': 1.2,
      'turquoise-frond': 0.75,
      'sunburst-crown': 0.65,
      'crimson-dome': 0.4,
      'mirror-willow': 0.35,
      'frost-larch': 0.35,
      'glacier-cone': 0.3,
    },
  },
  'glacial-lagoons-v1': {
    id: 'glacial-lagoons-v1',
    canopyCoverScale: 0.56,
    moistureBias: 0.22,
    materialScale: { grass: 0.95, sand: 0.6, rock: 0.85, snow: 1.45 },
    altFadeStartM: 750,
    altFadeEndM: 1350,
    slopeFadeStart: 0.48,
    slopeFadeEnd: 1.2,
    shoreMinFactor: 0.6,
    shoreBlendM: 10,
    speciesWeights: {
      'frost-larch': 1.75,
      'glacier-cone': 1.65,
      'mirror-willow': 0.85,
      'orchid-spire': 0.75,
      'sunburst-crown': 0.4,
      'crimson-dome': 0.3,
      'turquoise-frond': 0.3,
      'ember-parasol': 0.25,
    },
  },
  'sea-stacks-v1': {
    id: 'sea-stacks-v1',
    canopyCoverScale: 0.72,
    moistureBias: 0.38,
    materialScale: { grass: 1.0, sand: 1.1, rock: 0.9, snow: 0.7 },
    altFadeStartM: 900,
    altFadeEndM: 1550,
    slopeFadeStart: 0.45,
    slopeFadeEnd: 1.15,
    shoreMinFactor: 0.78,
    shoreBlendM: 8,
    speciesWeights: {
      'turquoise-frond': 1.55,
      'glacier-cone': 1.25,
      'frost-larch': 1.15,
      'mirror-willow': 1.1,
      'sunburst-crown': 0.95,
      'crimson-dome': 0.85,
      'orchid-spire': 0.85,
      'ember-parasol': 0.75,
    },
  },
  'limestone-cenotes-v1': {
    id: 'limestone-cenotes-v1',
    canopyCoverScale: 1.18,
    moistureBias: 0.48,
    materialScale: { grass: 1.05, sand: 1.15, rock: 0.85, snow: 0.3 },
    altFadeStartM: 1150,
    altFadeEndM: 1750,
    slopeFadeStart: 0.48,
    slopeFadeEnd: 1.18,
    shoreMinFactor: 0.88,
    shoreBlendM: 5,
    speciesWeights: {
      'turquoise-frond': 1.6,
      'crimson-dome': 1.45,
      'sunburst-crown': 1.35,
      'mirror-willow': 1.3,
      'orchid-spire': 1.1,
      'ember-parasol': 0.8,
      'frost-larch': 0.35,
      'glacier-cone': 0.3,
    },
  },
  'mangrove-deltas-v1': {
    id: 'mangrove-deltas-v1',
    canopyCoverScale: 1.24,
    moistureBias: 0.72,
    materialScale: { grass: 1.05, sand: 1.45, rock: 0.55, snow: 0.2 },
    altFadeStartM: 850,
    altFadeEndM: 1400,
    slopeFadeStart: 0.42,
    slopeFadeEnd: 1.05,
    shoreMinFactor: 0.96,
    shoreBlendM: 3,
    speciesWeights: {
      'mirror-willow': 1.85,
      'turquoise-frond': 1.75,
      'crimson-dome': 1.2,
      'sunburst-crown': 1.1,
      'orchid-spire': 0.8,
      'ember-parasol': 0.45,
      'frost-larch': 0.35,
      'glacier-cone': 0.25,
    },
  },
  'obsidian-steppes-v1': {
    id: 'obsidian-steppes-v1',
    canopyCoverScale: 0.42,
    moistureBias: -0.45,
    materialScale: { grass: 0.9, sand: 0.7, rock: 1.05, snow: 0.85 },
    altFadeStartM: 1100,
    altFadeEndM: 1750,
    slopeFadeStart: 0.48,
    slopeFadeEnd: 1.18,
    shoreMinFactor: 0.6,
    shoreBlendM: 8,
    speciesWeights: {
      'ember-parasol': 1.75,
      'orchid-spire': 1.45,
      'glacier-cone': 0.95,
      'frost-larch': 0.85,
      'crimson-dome': 0.65,
      'sunburst-crown': 0.6,
      'turquoise-frond': 0.45,
      'mirror-willow': 0.3,
    },
  },

  // --- Distinctive extreme-biome pluggable worlds ---
  'cloud-forest-v1': {
    id: 'cloud-forest-v1',
    canopyCoverScale: 1.28,
    moistureBias: 0.55,
    materialScale: { grass: 1.05, sand: 1.1, rock: 0.95, snow: 0.45 },
    altFadeStartM: 1500,
    altFadeEndM: 2150,
    slopeFadeStart: 0.52,
    slopeFadeEnd: 1.25,
    shoreMinFactor: 0.82,
    shoreBlendM: 5,
    speciesWeights: {
      'crimson-dome': 1.5,
      'turquoise-frond': 1.5,
      'orchid-spire': 1.35,
      'sunburst-crown': 1.25,
      'mirror-willow': 1.2,
      'ember-parasol': 0.7,
    },
  },
  'salt-flats-v1': {
    id: 'salt-flats-v1',
    canopyCoverScale: 0.22,
    moistureBias: -0.7,
    materialScale: { grass: 0.75, sand: 0.55, rock: 0.65, snow: 0.2 },
    altFadeStartM: 900,
    altFadeEndM: 1450,
    slopeFadeStart: 0.42,
    slopeFadeEnd: 1.05,
    shoreMinFactor: 0.45,
    shoreBlendM: 12,
    speciesWeights: {
      'ember-parasol': 1.5,
      'orchid-spire': 1.1,
      'turquoise-frond': 0.65,
      'mirror-willow': 0.25,
      'crimson-dome': 0.3,
      'frost-larch': 0.3,
    },
  },
  'desert-dunes-v1': {
    id: 'desert-dunes-v1',
    canopyCoverScale: 0.28,
    moistureBias: -0.68,
    materialScale: { grass: 0.85, sand: 0.7, rock: 0.6, snow: 0.25 },
    altFadeStartM: 950,
    altFadeEndM: 1500,
    slopeFadeStart: 0.4,
    slopeFadeEnd: 1.0,
    shoreMinFactor: 0.75,
    shoreBlendM: 8,
    speciesWeights: {
      'ember-parasol': 1.7,
      'turquoise-frond': 1.2,
      'orchid-spire': 0.9,
      'crimson-dome': 0.35,
      'frost-larch': 0.25,
      'glacier-cone': 0.2,
    },
  },
  'glacial-icecap-v1': {
    id: 'glacial-icecap-v1',
    canopyCoverScale: 0.44,
    moistureBias: 0.1,
    materialScale: { grass: 0.9, sand: 0.55, rock: 0.85, snow: 1.55 },
    altFadeStartM: 700,
    altFadeEndM: 1250,
    slopeFadeStart: 0.48,
    slopeFadeEnd: 1.18,
    shoreMinFactor: 0.55,
    shoreBlendM: 10,
    speciesWeights: {
      'glacier-cone': 1.8,
      'frost-larch': 1.75,
      'orchid-spire': 0.65,
      'mirror-willow': 0.5,
      'sunburst-crown': 0.3,
      'crimson-dome': 0.25,
      'ember-parasol': 0.2,
      'turquoise-frond': 0.25,
    },
  },
  'coral-atoll-v1': {
    id: 'coral-atoll-v1',
    canopyCoverScale: 1.08,
    moistureBias: 0.6,
    materialScale: { grass: 1.0, sand: 1.4, rock: 0.7, snow: 0.15 },
    altFadeStartM: 700,
    altFadeEndM: 1200,
    slopeFadeStart: 0.45,
    slopeFadeEnd: 1.1,
    shoreMinFactor: 0.92,
    shoreBlendM: 4,
    speciesWeights: {
      'turquoise-frond': 1.85,
      'mirror-willow': 1.4,
      'sunburst-crown': 1.35,
      'crimson-dome': 1.15,
      'glacier-cone': 0.2,
      'frost-larch': 0.2,
    },
  },
  'braided-delta-v1': {
    id: 'braided-delta-v1',
    canopyCoverScale: 1.1,
    moistureBias: 0.55,
    materialScale: { grass: 1.0, sand: 1.25, rock: 0.65, snow: 0.3 },
    altFadeStartM: 1000,
    altFadeEndM: 1600,
    slopeFadeStart: 0.45,
    slopeFadeEnd: 1.12,
    shoreMinFactor: 0.9,
    shoreBlendM: 4,
    speciesWeights: {
      'mirror-willow': 1.7,
      'turquoise-frond': 1.45,
      'sunburst-crown': 1.2,
      'crimson-dome': 1.15,
      'ember-parasol': 0.6,
    },
  },
  'volcanic-caldera-v1': {
    id: 'volcanic-caldera-v1',
    canopyCoverScale: 0.58,
    moistureBias: -0.25,
    materialScale: { grass: 0.95, sand: 0.75, rock: 1.05, snow: 0.7 },
    altFadeStartM: 1100,
    altFadeEndM: 1750,
    slopeFadeStart: 0.48,
    slopeFadeEnd: 1.2,
    shoreMinFactor: 0.65,
    shoreBlendM: 8,
    speciesWeights: {
      'ember-parasol': 1.6,
      'orchid-spire': 1.35,
      'crimson-dome': 1.15,
      'glacier-cone': 0.9,
      'mirror-willow': 0.45,
    },
  },
  'oneill-banded-v1': {
    id: 'oneill-banded-v1',
    canopyCoverScale: 1.04,
    moistureBias: 0.14,
    materialScale: { grass: 1.0, sand: 1.0, rock: 0.9, snow: 0.85 },
    altFadeStartM: 1350,
    altFadeEndM: 2050,
    slopeFadeStart: 0.45,
    slopeFadeEnd: 1.15,
    shoreMinFactor: 0.65,
    shoreBlendM: 6,
    speciesWeights: {
      'sunburst-crown': 1.2,
      'crimson-dome': 1.15,
      'mirror-willow': 1.15,
      'orchid-spire': 1.1,
    },
  },
  'oneill-habitat-v1': {
    id: 'oneill-habitat-v1',
    canopyCoverScale: 1.08,
    moistureBias: 0.18,
    materialScale: { grass: 1.04, sand: 1.0, rock: 0.88, snow: 0.85 },
    altFadeStartM: 1400,
    altFadeEndM: 2100,
    slopeFadeStart: 0.46,
    slopeFadeEnd: 1.16,
    shoreMinFactor: 0.72,
    shoreBlendM: 5,
    speciesWeights: {
      'sunburst-crown': 1.25,
      'crimson-dome': 1.2,
      'mirror-willow': 1.18,
      'orchid-spire': 1.12,
    },
  },
  'topopolis-v1': {
    id: 'topopolis-v1',
    canopyCoverScale: 1.08,
    moistureBias: 0.18,
    materialScale: { grass: 1.04, sand: 1.0, rock: 0.88, snow: 0.85 },
    altFadeStartM: 1400,
    altFadeEndM: 2100,
    slopeFadeStart: 0.46,
    slopeFadeEnd: 1.16,
    shoreMinFactor: 0.72,
    shoreBlendM: 5,
    speciesWeights: {
      'sunburst-crown': 1.25,
      'crimson-dome': 1.2,
      'mirror-willow': 1.18,
      'orchid-spire': 1.12,
    },
  },
  'archipelago-v1': {
    id: 'archipelago-v1',
    canopyCoverScale: 1.06,
    moistureBias: 0.46,
    materialScale: { grass: 1.02, sand: 1.32, rock: 0.78, snow: 0.3 },
    altFadeStartM: 950,
    altFadeEndM: 1550,
    slopeFadeStart: 0.46,
    slopeFadeEnd: 1.14,
    shoreMinFactor: 0.88,
    shoreBlendM: 4,
    speciesWeights: {
      'turquoise-frond': 1.7,
      'mirror-willow': 1.35,
      'crimson-dome': 1.2,
      'sunburst-crown': 1.15,
      'frost-larch': 0.35,
    },
  },
  'canyon-rift-v1': {
    id: 'canyon-rift-v1',
    canopyCoverScale: 0.52,
    moistureBias: -0.36,
    materialScale: { grass: 0.9, sand: 0.95, rock: 0.9, snow: 0.45 },
    altFadeStartM: 1050,
    altFadeEndM: 1650,
    slopeFadeStart: 0.45,
    slopeFadeEnd: 1.12,
    shoreMinFactor: 0.78,
    shoreBlendM: 6,
    speciesWeights: {
      'ember-parasol': 1.55,
      'orchid-spire': 1.3,
      'mirror-willow': 1.1,
      'sunburst-crown': 0.85,
      'glacier-cone': 0.45,
    },
  },
  'alpine-fjord-v1': {
    id: 'alpine-fjord-v1',
    canopyCoverScale: 0.82,
    moistureBias: 0.28,
    materialScale: { grass: 0.98, sand: 0.7, rock: 0.9, snow: 1.35 },
    altFadeStartM: 900,
    altFadeEndM: 1550,
    slopeFadeStart: 0.5,
    slopeFadeEnd: 1.22,
    shoreMinFactor: 0.68,
    shoreBlendM: 7,
    speciesWeights: {
      'frost-larch': 1.75,
      'glacier-cone': 1.65,
      'mirror-willow': 1.1,
      'orchid-spire': 0.95,
      'ember-parasol': 0.3,
    },
  },
  'terraced-garden-v1': {
    id: 'terraced-garden-v1',
    canopyCoverScale: 1.24,
    moistureBias: 0.38,
    materialScale: { grass: 1.12, sand: 1.05, rock: 0.85, snow: 0.45 },
    altFadeStartM: 1300,
    altFadeEndM: 1950,
    slopeFadeStart: 0.48,
    slopeFadeEnd: 1.18,
    shoreMinFactor: 0.86,
    shoreBlendM: 4,
    speciesWeights: {
      'sunburst-crown': 1.6,
      'crimson-dome': 1.5,
      'orchid-spire': 1.4,
      'mirror-willow': 1.35,
      'turquoise-frond': 1.15,
    },
  },
  'fist-of-god-v1': {
    id: 'fist-of-god-v1',
    canopyCoverScale: 0.66,
    moistureBias: -0.1,
    materialScale: { grass: 0.95, sand: 0.85, rock: 1.0, snow: 1.2 },
    altFadeStartM: 1350,
    altFadeEndM: 2200,
    slopeFadeStart: 0.5,
    slopeFadeEnd: 1.24,
    shoreMinFactor: 0.65,
    shoreBlendM: 8,
    speciesWeights: {
      'glacier-cone': 1.55,
      'frost-larch': 1.45,
      'orchid-spire': 1.25,
      'ember-parasol': 1.05,
    },
  },
  'karst-towers-v1': {
    id: 'karst-towers-v1',
    canopyCoverScale: 1.14,
    moistureBias: 0.44,
    materialScale: { grass: 1.05, sand: 1.0, rock: 1.08, snow: 0.35 },
    altFadeStartM: 1200,
    altFadeEndM: 1850,
    slopeFadeStart: 0.54,
    slopeFadeEnd: 1.28,
    shoreMinFactor: 0.85,
    shoreBlendM: 5,
    speciesWeights: {
      'turquoise-frond': 1.55,
      'crimson-dome': 1.45,
      'orchid-spire': 1.35,
      'mirror-willow': 1.3,
    },
  },
  'mesa-buttes-v1': {
    id: 'mesa-buttes-v1',
    canopyCoverScale: 0.44,
    moistureBias: -0.48,
    materialScale: { grass: 0.88, sand: 0.9, rock: 0.82, snow: 0.35 },
    altFadeStartM: 1000,
    altFadeEndM: 1600,
    slopeFadeStart: 0.44,
    slopeFadeEnd: 1.08,
    shoreMinFactor: 0.65,
    shoreBlendM: 8,
    speciesWeights: {
      'ember-parasol': 1.65,
      'orchid-spire': 1.25,
      'sunburst-crown': 0.8,
      'turquoise-frond': 0.7,
    },
  },
  'basalt-columns-v1': {
    id: 'basalt-columns-v1',
    canopyCoverScale: 0.68,
    moistureBias: 0.14,
    materialScale: { grass: 0.98, sand: 0.85, rock: 1.02, snow: 0.85 },
    altFadeStartM: 950,
    altFadeEndM: 1600,
    slopeFadeStart: 0.48,
    slopeFadeEnd: 1.18,
    shoreMinFactor: 0.72,
    shoreBlendM: 7,
    speciesWeights: {
      'frost-larch': 1.4,
      'glacier-cone': 1.3,
      'orchid-spire': 1.2,
      'ember-parasol': 1.1,
    },
  },
  // --- Upcoming #3540 pluggable worlds (24 -> 26) ---
  'bioluminescent-fjords-v1': {
    id: 'bioluminescent-fjords-v1',
    canopyCoverScale: 0.92,
    moistureBias: 0.44,
    materialScale: { grass: 1.02, sand: 0.9, rock: 0.96, snow: 1.32 },
    altFadeStartM: 950,
    altFadeEndM: 1620,
    slopeFadeStart: 0.5,
    slopeFadeEnd: 1.22,
    shoreMinFactor: 0.82,
    shoreBlendM: 6,
    speciesWeights: {
      'frost-larch': 1.7,
      'glacier-cone': 1.55,
      'mirror-willow': 1.45,
      'turquoise-frond': 1.3,
      'orchid-spire': 1.15,
      'ember-parasol': 0.35,
    },
  },
  'redwood-calderas-v1': {
    id: 'redwood-calderas-v1',
    canopyCoverScale: 1.32,
    moistureBias: 0.58,
    materialScale: { grass: 1.1, sand: 1.05, rock: 0.95, snow: 0.65 },
    altFadeStartM: 1450,
    altFadeEndM: 2150,
    slopeFadeStart: 0.52,
    slopeFadeEnd: 1.24,
    shoreMinFactor: 0.88,
    shoreBlendM: 4,
    speciesWeights: {
      'crimson-dome': 1.85,
      'sunburst-crown': 1.65,
      'orchid-spire': 1.45,
      'mirror-willow': 1.35,
      'frost-larch': 1.15,
      'ember-parasol': 0.6,
    },
  },
};

const PROFILE_LIST: readonly GeneratorCanopyProfile[] = lineageValues(
  GENERATOR_CANOPY_PROFILES,
  'id',
).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/**
 * Returns the tailored `GeneratorCanopyProfile` for a non-`'ring-v1'` pluggable generator id,
 * or `null` for `'ring-v1'` (identity bypass preserving golden fingerprints bit-for-bit) and any
 * generator without a custom botanical override.
 */
export function getGeneratorCanopyProfile(
  generatorId: string | null | undefined,
): GeneratorCanopyProfile | null {
  if (typeof generatorId !== 'string') return null;
  const lower = generatorId.trim().toLowerCase();
  if (lower.length === 0 || lower === 'ring-v1') return null;
  return resolveByLineage(GENERATOR_CANOPY_PROFILES, lower, 'id') ?? null;
}

/**
 * Resolves the tailored `GeneratorCanopyProfile` for a `RingSpec`, inferring `'oneill-banded-v1'`
 * vs `'oneill-habitat-v1'` on closed cylinders with omitted `generator` while returning `null`
 * for canonical open `'ring-v1'` (100% golden-bit-exact).
 */
export function resolveGeneratorCanopyProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorCanopyProfile | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  if (typeof spec.generator === 'string' && spec.generator.trim().length > 0) {
    return getGeneratorCanopyProfile(spec.generator);
  }
  if (spec.ends === 'caps') {
    const pairs = resolvePlantOptionBBandPairs(spec);
    return getGeneratorCanopyProfile(pairs > 0 ? 'oneill-banded-v1' : 'oneill-habitat-v1');
  }
  return null;
}

/** Lists all registered tailored non-`'ring-v1'` generator canopy profiles in sorted id order. */
export function listGeneratorCanopyProfiles(): readonly GeneratorCanopyProfile[] {
  return PROFILE_LIST;
}
