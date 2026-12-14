// M3 Hydrology: O'Neill Option B (`3L+3W`) multi-tile window-bay exclusion helpers and
// curated per-generator hydrology profiles across all 26 built-in pluggable world generators.
// Pure deterministic arithmetic via @arcward/core & @arcward/detmath — zero banned `Math.*`,
// zero changes to canonical `'ring-v1'` river network, carving, or golden hashes.
import { floorMod, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { hasByLineage, lineageValues, resolveByLineage } from '../generators/lineage.ts';

/** Default normalized circumferential safety margin around Option B mullion seams (`2.5%`). */
export const WATER_ONEILL_SEAM_MARGIN_PHASE = 0.025;

/** Maximum Option B land/window band pairs allowed before capping (`24` strips). */
export const MAX_WATER_OPTION_B_PAIRS = 12;

/** Hydrological regime characterizing a world generator's surface water systems. */
export type HydrologyRegime =
  | 'continental-watershed'
  | 'fjord-estuary'
  | 'thermal-caldera'
  | 'karst-aquifer'
  | 'tidal-delta'
  | 'oceanic-lagoon'
  | 'glacio-fluvial'
  | 'arid-oasis'
  | 'engineered-canal';

/** Curated hydrological profile for a pluggable world generator. */
export interface GeneratorHydrologyProfile {
  readonly generatorId: string;
  readonly regime: HydrologyRegime;
  /** Relative surface freshwater abundance (`1.0` = canonical `'ring-v1'`, `0.1..2.0`). */
  readonly freshwaterScale: number;
  /** Relative waterfall / cascade frequency (`1.0` = canonical `'ring-v1'`, `0..2.0`). */
  readonly cascadeScale: number;
  /** Relative coastal tidal/wave activity (`1.0` = canonical `'ring-v1'`, `0..2.0`). */
  readonly coastalExposure: number;
  /** Short hydrological summary for field guides, survey cards, and water audio coupling. */
  readonly summary: string;
}

const NEUTRAL_HYDROLOGY_PROFILE: GeneratorHydrologyProfile = Object.freeze({
  generatorId: 'ring-v1',
  regime: 'continental-watershed',
  freshwaterScale: 1.0,
  cascadeScale: 1.0,
  coastalExposure: 1.0,
  summary: 'Multi-province rivers, inland basins, waterfalls, and broad ringwide seas.',
});

const GENERATOR_HYDROLOGY_PROFILES: Readonly<Record<string, GeneratorHydrologyProfile>> =
  Object.freeze({
    'ring-v1': NEUTRAL_HYDROLOGY_PROFILE,
    'bioluminescent-fjords-v1': Object.freeze({
      generatorId: 'bioluminescent-fjords-v1',
      regime: 'fjord-estuary',
      freshwaterScale: 1.45,
      cascadeScale: 1.75,
      coastalExposure: 1.65,
      summary:
        'Deep glacial fjord inlets fed by hanging-bench cascades and glowing nocturnal tides.',
    }),
    'redwood-calderas-v1': Object.freeze({
      generatorId: 'redwood-calderas-v1',
      regime: 'thermal-caldera',
      freshwaterScale: 1.5,
      cascadeScale: 1.4,
      coastalExposure: 0.45,
      summary:
        'Warm thermal-spring crater lakes, radial rim-gully brooks, and mist-fed basin streams.',
    }),
    'alpine-fjord-v1': Object.freeze({
      generatorId: 'alpine-fjord-v1',
      regime: 'fjord-estuary',
      freshwaterScale: 1.35,
      cascadeScale: 1.8,
      coastalExposure: 1.4,
      summary:
        'Glacial meltwater torrents plunging off high granite cirques into narrow sea fjords.',
    }),
    'archipelago-v1': Object.freeze({
      generatorId: 'archipelago-v1',
      regime: 'oceanic-lagoon',
      freshwaterScale: 0.9,
      cascadeScale: 0.85,
      coastalExposure: 1.9,
      summary:
        'Volcanic island chains swept by open ocean swells, sheltered coves, and short island creeks.',
    }),
    'badlands-hoodoos-v1': Object.freeze({
      generatorId: 'badlands-hoodoos-v1',
      regime: 'arid-oasis',
      freshwaterScale: 0.28,
      cascadeScale: 0.25,
      coastalExposure: 0.2,
      summary:
        'Seasonal monsoon washes and rare spring-fed red-rock tinajas tucked beneath hoodoo walls.',
    }),
    'basalt-columns-v1': Object.freeze({
      generatorId: 'basalt-columns-v1',
      regime: 'fjord-estuary',
      freshwaterScale: 1.05,
      cascadeScale: 1.35,
      coastalExposure: 1.75,
      summary:
        'Storm-lashed basalt sea cliffs, tidal surge channels, and stepped colonnade waterfalls.',
    }),
    'braided-delta-v1': Object.freeze({
      generatorId: 'braided-delta-v1',
      regime: 'tidal-delta',
      freshwaterScale: 1.85,
      cascadeScale: 0.35,
      coastalExposure: 1.15,
      summary:
        'Wide anastomosing gravel-bar rivers, oxbow lagoons, and low-gradient alluvial channels.',
    }),
    'canyon-rift-v1': Object.freeze({
      generatorId: 'canyon-rift-v1',
      regime: 'arid-oasis',
      freshwaterScale: 0.48,
      cascadeScale: 0.9,
      coastalExposure: 0.15,
      summary:
        'Deep incised rift-floor rivers, slot-canyon plunge pools, and rimrock seep springs.',
    }),
    'cloud-forest-v1': Object.freeze({
      generatorId: 'cloud-forest-v1',
      regime: 'karst-aquifer',
      freshwaterScale: 1.8,
      cascadeScale: 1.95,
      coastalExposure: 0.5,
      summary:
        'Perpetual mist-fed summit streams spilling off sheer tepui walls in towering free-fall cascades.',
    }),
    'coral-atoll-v1': Object.freeze({
      generatorId: 'coral-atoll-v1',
      regime: 'oceanic-lagoon',
      freshwaterScale: 0.4,
      cascadeScale: 0.1,
      coastalExposure: 1.85,
      summary: 'Turquoise shallow-water coral lagoons, reef passes, and freshwater lens wells.',
    }),
    'desert-dunes-v1': Object.freeze({
      generatorId: 'desert-dunes-v1',
      regime: 'arid-oasis',
      freshwaterScale: 0.14,
      cascadeScale: 0.05,
      coastalExposure: 0.1,
      summary: 'Hyper-arid sand seas punctuated by rare groundwater-fed palm oasis basins.',
    }),
    'fist-of-god-v1': Object.freeze({
      generatorId: 'fist-of-god-v1',
      regime: 'glacio-fluvial',
      freshwaterScale: 0.85,
      cascadeScale: 1.6,
      coastalExposure: 0.65,
      summary: 'Radial impact-slope meltwater torrents draining a colossal high-altitude spire.',
    }),
    'glacial-icecap-v1': Object.freeze({
      generatorId: 'glacial-icecap-v1',
      regime: 'glacio-fluvial',
      freshwaterScale: 0.75,
      cascadeScale: 0.7,
      coastalExposure: 0.85,
      summary:
        'Sub-glacial meltwater channels, azure supraglacial streams, and frozen ice-sheet margins.',
    }),
    'glacial-lagoons-v1': Object.freeze({
      generatorId: 'glacial-lagoons-v1',
      regime: 'glacio-fluvial',
      freshwaterScale: 1.25,
      cascadeScale: 1.15,
      coastalExposure: 1.5,
      summary: 'Ice-calving proglacial bays, braided outwash deltas, and cold coastal lagoons.',
    }),
    'karst-towers-v1': Object.freeze({
      generatorId: 'karst-towers-v1',
      regime: 'karst-aquifer',
      freshwaterScale: 1.55,
      cascadeScale: 1.35,
      coastalExposure: 0.6,
      summary:
        'Meandering jade karst rivers, disappearing limestone streams, and resurgence springs.',
    }),
    'limestone-cenotes-v1': Object.freeze({
      generatorId: 'limestone-cenotes-v1',
      regime: 'karst-aquifer',
      freshwaterScale: 1.6,
      cascadeScale: 0.85,
      coastalExposure: 0.9,
      summary: 'Flooded sinkhole cenotes connected by crystal-clear phreatic limestone aquifers.',
    }),
    'mangrove-deltas-v1': Object.freeze({
      generatorId: 'mangrove-deltas-v1',
      regime: 'tidal-delta',
      freshwaterScale: 1.9,
      cascadeScale: 0.25,
      coastalExposure: 1.55,
      summary: 'Labyrinthine brackish mangrove estuaries, tidal creeks, and warm delta shallows.',
    }),
    'mesa-buttes-v1': Object.freeze({
      generatorId: 'mesa-buttes-v1',
      regime: 'arid-oasis',
      freshwaterScale: 0.36,
      cascadeScale: 0.55,
      coastalExposure: 0.2,
      summary: 'Ephemeral tableland arroyos, dry-wash canyons, and deep basin waterholes.',
    }),
    'obsidian-steppes-v1': Object.freeze({
      generatorId: 'obsidian-steppes-v1',
      regime: 'thermal-caldera',
      freshwaterScale: 0.72,
      cascadeScale: 0.85,
      coastalExposure: 0.55,
      summary:
        'Dark volcanic-glass rift lakes, cold basalt-steppe streams, and mineral hot springs.',
    }),
    'oneill-banded-v1': Object.freeze({
      generatorId: 'oneill-banded-v1',
      regime: 'engineered-canal',
      freshwaterScale: 1.15,
      cascadeScale: 0.75,
      coastalExposure: 0.6,
      summary:
        'Axial rivers and return-pumped ponds strictly confined to solid Option B Land Strips.',
    }),
    'oneill-habitat-v1': Object.freeze({
      generatorId: 'oneill-habitat-v1',
      regime: 'engineered-canal',
      freshwaterScale: 1.12,
      cascadeScale: 0.7,
      coastalExposure: 0.7,
      summary: 'Closed-cylinder axial streams, landscaped valley lakes, and end-cap return basins.',
    }),
    'topopolis-v1': Object.freeze({
      generatorId: 'topopolis-v1',
      regime: 'engineered-canal',
      freshwaterScale: 1.75,
      cascadeScale: 1.15,
      coastalExposure: 0.35,
      summary:
        'Four alternating counter-flowing axial freshwater rivers, gorge surges, and lateral transfer spillways.',
    }),
    'salt-flats-v1': Object.freeze({
      generatorId: 'salt-flats-v1',
      regime: 'arid-oasis',
      freshwaterScale: 0.18,
      cascadeScale: 0.05,
      coastalExposure: 0.15,
      summary:
        'Mirror-thin seasonal brine sheets and endorheic alkaline pools across blinding salar crusts.',
    }),
    'sea-stacks-v1': Object.freeze({
      generatorId: 'sea-stacks-v1',
      regime: 'oceanic-lagoon',
      freshwaterScale: 0.95,
      cascadeScale: 1.25,
      coastalExposure: 1.95,
      summary:
        'High-energy north-maritime surf, surge-carved sea arches, and cliffside tide pools.',
    }),
    'terraced-garden-v1': Object.freeze({
      generatorId: 'terraced-garden-v1',
      regime: 'engineered-canal',
      freshwaterScale: 1.38,
      cascadeScale: 1.15,
      coastalExposure: 0.55,
      summary:
        'Stepped irrigation rills, spring-fed terraced basins, and gentle hillside spillways.',
    }),
    'volcanic-caldera-v1': Object.freeze({
      generatorId: 'volcanic-caldera-v1',
      regime: 'thermal-caldera',
      freshwaterScale: 0.78,
      cascadeScale: 1.05,
      coastalExposure: 0.4,
      summary:
        'Acidic geothermal crater lakes, steaming fumarole creeks, and mineral-rich hot springs.',
    }),
  });

const HYDROLOGY_PROFILE_LIST: readonly GeneratorHydrologyProfile[] = Object.freeze(
  lineageValues(GENERATOR_HYDROLOGY_PROFILES, 'generatorId').sort((a, b) =>
    a.generatorId < b.generatorId ? -1 : a.generatorId > b.generatorId ? 1 : 0,
  ),
);

/**
 * Normalizes O'Neill Option B band pairs (`even 6 -> 3 pairs`, `odd 3 -> 3 pairs`,
 * defaulted `oneill-banded-v1` -> `3 pairs`; `0` for open rings and Option A cylinders).
 */
export function resolveWaterOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw < 2) return 0;
    const n = Math.floor(raw);
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(MAX_WATER_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'oneill-banded-v1') return 3;
  return 0;
}

/**
 * Wraps multi-tile `(ts0, s)` into `[0, circumferenceM)` safely even when `ts0 * TILE_BASE_M`
 * overflows float64 (`ts0 = 1e305`).
 */
export function wrapWaterAbsS(ts0: number, s: number, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  if (!Number.isFinite(ts0) || !Number.isFinite(s)) return 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circumferenceM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  const wrappedTs0 =
    Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(ts0, tilesAround) : 0;
  const wrappedS = floorMod(s, circumferenceM);
  const combined = wrappedTs0 * TILE_BASE_M + wrappedS;
  if (!Number.isFinite(combined)) return 0;
  const wrapped = floorMod(combined, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

/**
 * Allocation-free check whether normalized circumferential coordinate `sNorm` lies inside an
 * O'Neill Option B recessed `-8 m` glass window strip (`phase >= 0.5`) or mullion seam margin.
 */
export function isWaterPhaseInOptionBWindow(
  sNorm: number,
  bandPairs: number,
  seamMarginPhase = WATER_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  if (!Number.isFinite(bandPairs) || bandPairs <= 0) return false;
  if (!Number.isFinite(sNorm)) return true;
  const margin = Number.isFinite(seamMarginPhase) ? clamp(seamMarginPhase, 0, 0.2) : 0;
  const phase = floorMod(floorMod(sNorm, 1) * bandPairs, 1);
  return phase >= 0.5 - margin || phase < margin;
}

/**
 * Multi-tile `RingPos` (`ts0`, `s`) Option B glass-bay exclusion check,
 * using overflow-safe modular wrapping around `spec.circumferenceM`.
 */
export function isWaterPosInOneillOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  seamMarginPhase = WATER_ONEILL_SEAM_MARGIN_PHASE,
): boolean {
  const pairs = resolveWaterOptionBBandPairs(spec);
  if (pairs <= 0) return false;
  const C = spec?.circumferenceM ?? 0;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return true;
  }
  const absS = wrapWaterAbsS(pos.ts0, pos.s, C);
  return isWaterPhaseInOptionBWindow(absS / C, pairs, seamMarginPhase);
}

/**
 * Resolves the curated hydrology profile for any built-in or future world generator ID.
 * Returns strictly neutral `1.0` defaults for `'ring-v1'`, `undefined`, or future `27+` IDs.
 */
export function resolveGeneratorHydrologyProfile(generatorId?: string): GeneratorHydrologyProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_HYDROLOGY_PROFILE;
  const trimmed = generatorId.trim().toLowerCase();
  if (!trimmed || trimmed === 'ring-v1') return NEUTRAL_HYDROLOGY_PROFILE;
  const known = resolveByLineage(GENERATOR_HYDROLOGY_PROFILES, trimmed, 'generatorId');
  if (known) return known;
  return Object.freeze({
    ...NEUTRAL_HYDROLOGY_PROFILE,
    generatorId: trimmed,
  });
}

/**
 * Resolves the curated hydrology profile for a `RingSpec`, inferring `'oneill-banded-v1'` (Option B)
 * or `'oneill-habitat-v1'` (Option A) on omitted-`generator` closed cylinders while keeping open
 * `'ring-v1'` strictly neutral.
 */
export function resolveHydrologyProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorHydrologyProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_HYDROLOGY_PROFILE;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit.length > 0) return resolveGeneratorHydrologyProfile(explicit);
  if (spec.ends !== 'caps') return NEUTRAL_HYDROLOGY_PROFILE;
  if (resolveWaterOptionBBandPairs(spec) > 0) {
    return resolveGeneratorHydrologyProfile('oneill-banded-v1');
  }
  return resolveGeneratorHydrologyProfile('oneill-habitat-v1');
}

/** Returns `true` when `generatorId` has an explicit curated hydrology profile entry. */
export function hasCuratedHydrologyProfile(generatorId?: string): boolean {
  if (typeof generatorId !== 'string') return false;
  const clean = generatorId.trim().toLowerCase();
  if (!clean) return false;
  return hasByLineage(GENERATOR_HYDROLOGY_PROFILES, clean);
}

/** Lists all curated generator hydrology profiles in deterministic sorted ID order. */
export function listGeneratorHydrologyProfiles(): readonly GeneratorHydrologyProfile[] {
  return HYDROLOGY_PROFILE_LIST;
}
