// O'Neill Option B glass-strip exclusion & tailored per-generator landmark/POI profiles
// (`packages/worldgen/src/features/profiles.ts`, M3 Living Ring / Multi-Generator Depth).
// Pure @arcward/detmath + @arcward/core arithmetic, zero per-call heap allocations on hot paths,
// and 100% identity bypass for `'ring-v1'` so golden/WASM feature parity stays bit-exact.
import {
  type FeatureKind,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { lineageValues, resolveByLineage } from '../generators/lineage.ts';

/** Classic Island Three Option B alternating land/window pair count (`6` strips -> `3L+3W`). */
const DEFAULT_OPTION_B_BAND_PAIRS = 3;

/** Maximum alternating O'Neill Option B land/window pair count honored by feature profiles. */
export const MAX_FEATURE_OPTION_B_PAIRS = 12;

/**
 * Phase half-width margin around Option B land/window boundaries (`2.5%` of each land+window pair),
 * matching `BAND_MULLION_HALF_PHASE` in `oneill-banded-v1.ts` so zero landmarks/POIs ever spawn
 * on transparent glazing or straddle the structural mullion sill on any Option B cylinder.
 */
export const FEATURE_ONEILL_SEAM_MARGIN_PHASE = 0.025;

/** Tailored non-`'ring-v1'` landform notability profile for a pluggable world generator. */
export interface GeneratorFeatureProfile {
  /** Registered (or forward-compatible) pluggable generator id. */
  readonly id: string;
  /** Additive notability score adjustments per `FeatureKind` (clamped into valid score ranges). */
  readonly kindBias: Readonly<Partial<Record<FeatureKind, number>>>;
  /** Maximum shoreline prominence height above water for coastal headlands/rims, metres. */
  readonly shoreMaxHeightM: number;
}

/**
 * Resolves the active O'Neill Option B alternating land/window pair count for landmark placement:
 * - Open rings (`ends !== 'caps'`): `0` (Option B exclusion inactive).
 * - Even `bands >= 2` (canonical `ring-spec.ts` contract, e.g. `6` -> `3` pairs of `3L+3W`).
 * - Odd `bands >= 3` (defensive pair-count compatibility, e.g. `3` -> `3` pairs of `3L+3W`).
 * - `bands <= 1` or omitted: `3` pairs when `generator === 'oneill-banded-v1'`, else `0` (Option A).
 */
export function resolveFeatureOptionBBandPairs(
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
    return Math.min(MAX_FEATURE_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_OPTION_B_BAND_PAIRS : 0;
}

/**
 * Overflow- and precision-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`,
 * staying exact at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapFeatureAbsS(ts0: number, s: number, circumferenceM: number): number {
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
 * O'Neill Option B glass window strip (`phase >= 0.5`) or its structural mullion seam margin
 * (`phase < seamMargin` or `phase >= 0.5 - seamMargin`).
 */
export function isFeaturePhaseInOptionBWindow(
  sNorm: number,
  bandPairs: number,
  seamMarginPhase = FEATURE_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  if (!Number.isFinite(bandPairs) || bandPairs <= 0) return false;
  if (!Number.isFinite(sNorm)) return true;
  const margin = Number.isFinite(seamMarginPhase) ? clamp(seamMarginPhase, 0, 0.2) : 0;
  const sFrac = floorMod(sNorm, 1);
  const phase = floorMod(sFrac * bandPairs, 1);
  return phase >= 0.5 - margin || phase < margin;
}

/**
 * True when continuous circumferential position `absSM` lies on an O'Neill Option B transparent
 * glass window strip or structural mullion seam margin for `spec`.
 */
export function isFeatureInOneillOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  absSM: number,
  seamMarginPhase = FEATURE_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  const pairs = resolveFeatureOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  const C = spec?.circumferenceM ?? 0;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return true;
  const sNorm = floorMod(absSM, C) / C;
  return isFeaturePhaseInOptionBWindow(sNorm, pairs, seamMarginPhase);
}

/**
 * Multi-tile `RingPos` Option B window-bay exclusion check using precision-safe `wrapFeatureAbsS`.
 */
export function isFeaturePosInOneillOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  seamMarginPhase = FEATURE_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  const pairs = resolveFeatureOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  if (
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return true;
  }
  const C = spec?.circumferenceM ?? 0;
  if (!Number.isFinite(C) || C <= 0) return true;
  const wrappedS = wrapFeatureAbsS(pos.ts0, pos.s, C);
  return isFeaturePhaseInOptionBWindow(wrappedS / C, pairs, seamMarginPhase);
}

/**
 * Conservative O(1) cell/span check: true only when the entire circumferential interval
 * `[sStartM, sEndM]` lies strictly inside a single Option B glass+mullion exclusion band.
 */
export function isFeatureSpanEntirelyInOptionBWindow(
  sStartM: number,
  sEndM: number,
  circumferenceM: number,
  bandPairs: number,
  seamMarginPhase = FEATURE_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  if (!Number.isFinite(bandPairs) || bandPairs <= 0) return false;
  if (
    !Number.isFinite(sStartM) ||
    !Number.isFinite(sEndM) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    sEndM <= sStartM
  ) {
    return false;
  }
  const margin = Number.isFinite(seamMarginPhase) ? clamp(seamMarginPhase, 0, 0.2) : 0;
  const spanM = sEndM - sStartM;
  const phaseSpan = (spanM / circumferenceM) * bandPairs;
  const exclWidth = 0.5 + 2 * margin;
  if (phaseSpan >= exclWidth) return false;
  const phaseStart = floorMod((floorMod(sStartM, circumferenceM) / circumferenceM) * bandPairs, 1);
  const shifted = floorMod(phaseStart - (0.5 - margin), 1);
  return shifted + phaseSpan <= exclWidth;
}

/**
 * Tailored landmark notability profiles across all 25 non-`'ring-v1'` built-in pluggable
 * world generators (`26/26` full coverage including `'bioluminescent-fjords-v1'` and
 * `'redwood-calderas-v1'`). `'ring-v1'` is intentionally omitted (returns `null`) so
 * canonical golden/WASM parity stays 100% bit-exact.
 */
const GENERATOR_FEATURE_PROFILES: Readonly<Record<string, GeneratorFeatureProfile>> = {
  // --- Newest pluggable worlds (Wave 600–800, 26/26 full registry coverage) ---
  'bioluminescent-fjords-v1': {
    id: 'bioluminescent-fjords-v1',
    kindBias: { shore: 0.13, vista: 0.09, canyon: 0.08, peak: 0.06 },
    shoreMaxHeightM: 270,
  },
  'redwood-calderas-v1': {
    id: 'redwood-calderas-v1',
    kindBias: { basin: 0.12, ridge: 0.1, vista: 0.09, shore: 0.07 },
    shoreMaxHeightM: 260,
  },
  'sea-stacks-v1': {
    id: 'sea-stacks-v1',
    kindBias: { shore: 0.12, vista: 0.08, peak: 0.04, ridge: 0.02 },
    shoreMaxHeightM: 280,
  },
  'limestone-cenotes-v1': {
    id: 'limestone-cenotes-v1',
    kindBias: { basin: 0.11, shore: 0.1, vista: 0.05, canyon: 0.03 },
    shoreMaxHeightM: 220,
  },
  'badlands-hoodoos-v1': {
    id: 'badlands-hoodoos-v1',
    kindBias: { canyon: 0.12, peak: 0.09, ridge: 0.07, vista: 0.04 },
    shoreMaxHeightM: 200,
  },
  'glacial-lagoons-v1': {
    id: 'glacial-lagoons-v1',
    kindBias: { shore: 0.1, vista: 0.08, peak: 0.07, ridge: 0.05 },
    shoreMaxHeightM: 260,
  },
  'mangrove-deltas-v1': {
    id: 'mangrove-deltas-v1',
    kindBias: { shore: 0.13, basin: 0.09, vista: 0.04 },
    shoreMaxHeightM: 180,
  },
  'obsidian-steppes-v1': {
    id: 'obsidian-steppes-v1',
    kindBias: { ridge: 0.11, canyon: 0.1, vista: 0.07, peak: 0.05 },
    shoreMaxHeightM: 240,
  },

  // --- Distinctive extreme-biome & architectural pluggable worlds ---
  'alpine-fjord-v1': {
    id: 'alpine-fjord-v1',
    kindBias: { peak: 0.12, ridge: 0.1, shore: 0.08, vista: 0.07 },
    shoreMaxHeightM: 280,
  },
  'archipelago-v1': {
    id: 'archipelago-v1',
    kindBias: { shore: 0.12, vista: 0.08, peak: 0.06, basin: 0.04 },
    shoreMaxHeightM: 220,
  },
  'basalt-columns-v1': {
    id: 'basalt-columns-v1',
    kindBias: { shore: 0.11, ridge: 0.09, vista: 0.08, canyon: 0.05 },
    shoreMaxHeightM: 270,
  },
  'canyon-rift-v1': {
    id: 'canyon-rift-v1',
    kindBias: { canyon: 0.14, ridge: 0.09, vista: 0.07, basin: 0.04 },
    shoreMaxHeightM: 220,
  },
  'cloud-forest-v1': {
    id: 'cloud-forest-v1',
    kindBias: { peak: 0.09, ridge: 0.08, vista: 0.07, canyon: 0.04 },
    shoreMaxHeightM: 240,
  },
  'fist-of-god-v1': {
    id: 'fist-of-god-v1',
    kindBias: { peak: 0.14, ridge: 0.11, vista: 0.09, canyon: 0.05 },
    shoreMaxHeightM: 300,
  },
  'karst-towers-v1': {
    id: 'karst-towers-v1',
    kindBias: { peak: 0.12, canyon: 0.09, basin: 0.08, vista: 0.07 },
    shoreMaxHeightM: 250,
  },
  'mesa-buttes-v1': {
    id: 'mesa-buttes-v1',
    kindBias: { peak: 0.1, ridge: 0.1, canyon: 0.09, vista: 0.08 },
    shoreMaxHeightM: 240,
  },
  'salt-flats-v1': {
    id: 'salt-flats-v1',
    kindBias: { basin: 0.12, vista: 0.09, shore: 0.06 },
    shoreMaxHeightM: 180,
  },
  'desert-dunes-v1': {
    id: 'desert-dunes-v1',
    kindBias: { ridge: 0.11, vista: 0.08, basin: 0.06 },
    shoreMaxHeightM: 200,
  },
  'glacial-icecap-v1': {
    id: 'glacial-icecap-v1',
    kindBias: { peak: 0.1, ridge: 0.09, vista: 0.07, canyon: 0.04 },
    shoreMaxHeightM: 260,
  },
  'coral-atoll-v1': {
    id: 'coral-atoll-v1',
    kindBias: { shore: 0.13, vista: 0.07, basin: 0.05 },
    shoreMaxHeightM: 180,
  },
  'braided-delta-v1': {
    id: 'braided-delta-v1',
    kindBias: { shore: 0.11, basin: 0.09, vista: 0.05 },
    shoreMaxHeightM: 200,
  },
  'terraced-garden-v1': {
    id: 'terraced-garden-v1',
    kindBias: { vista: 0.1, basin: 0.08, ridge: 0.07, shore: 0.05 },
    shoreMaxHeightM: 210,
  },
  'volcanic-caldera-v1': {
    id: 'volcanic-caldera-v1',
    kindBias: { peak: 0.11, basin: 0.1, ridge: 0.08, canyon: 0.05 },
    shoreMaxHeightM: 260,
  },
  'oneill-banded-v1': {
    id: 'oneill-banded-v1',
    kindBias: { vista: 0.08, ridge: 0.06, shore: 0.05, basin: 0.04 },
    shoreMaxHeightM: 220,
  },
  'oneill-habitat-v1': {
    id: 'oneill-habitat-v1',
    kindBias: { vista: 0.09, ridge: 0.06, basin: 0.06, shore: 0.05 },
    shoreMaxHeightM: 220,
  },
  'topopolis-v1': {
    id: 'topopolis-v1',
    kindBias: { vista: 0.09, ridge: 0.06, basin: 0.06, shore: 0.05 },
    shoreMaxHeightM: 220,
  },
};

const FEATURE_PROFILE_LIST: readonly GeneratorFeatureProfile[] = lineageValues(
  GENERATOR_FEATURE_PROFILES,
  'id',
).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

/**
 * Returns the tailored `GeneratorFeatureProfile` for a non-`'ring-v1'` pluggable generator id,
 * or `null` for `'ring-v1'` (identity bypass preserving golden/WASM parity bit-for-bit).
 */
export function getGeneratorFeatureProfile(
  generatorId: string | null | undefined,
): GeneratorFeatureProfile | null {
  if (typeof generatorId !== 'string') return null;
  const lower = generatorId.trim().toLowerCase();
  if (lower.length === 0 || lower === 'ring-v1') return null;
  return resolveByLineage(GENERATOR_FEATURE_PROFILES, lower, 'id') ?? null;
}

/** Lists all registered tailored non-`'ring-v1'` generator feature profiles in sorted id order. */
export function listGeneratorFeatureProfiles(): readonly GeneratorFeatureProfile[] {
  return FEATURE_PROFILE_LIST;
}

/**
 * Resolves the tailored feature profile for a `RingSpec`, inferring `'oneill-banded-v1'` or
 * `'oneill-habitat-v1'` on closed cylinders with omitted `generator`, while returning `null`
 * for canonical open `'ring-v1'` and future unknown slugs so golden/WASM parity stays bit-exact.
 */
export function resolveFeatureProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorFeatureProfile | null {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit.length > 0) return getGeneratorFeatureProfile(explicit);
  if (spec.ends !== 'caps') return null;
  if (resolveFeatureOptionBBandPairs(spec) > 0) {
    return getGeneratorFeatureProfile('oneill-banded-v1');
  }
  return getGeneratorFeatureProfile('oneill-habitat-v1');
}
