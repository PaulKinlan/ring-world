// M3/M6 Lore & Discovery: curated per-generator Builder architectural lineages, signature
// concept triplets, and chronicle notes across all 26 built-in pluggable world generators.
// Pure deterministic TypeScript — zero banned `Math.*`, zero changes to canonical `'ring-v1'`
// golden history or inscription hashes.
import type { RingSpec } from '@arcward/core';
import { hasByLineage, lineageValues, resolveByLineage } from '../generators/lineage.ts';
import { resolveLoreOptionBBandPairs } from './option-b.ts';
import type { BuilderStyleFamily, LoreConceptId } from './types.ts';

/** Curated Builder cultural & architectural lore profile for a pluggable world generator. */
export interface GeneratorLoreProfile {
  readonly generatorId: string;
  /** Preferred visual calligraphic family (`null` preserves seed-picked canonical `'ring-v1'` style). */
  readonly preferredStyleFamily: BuilderStyleFamily | null;
  /** Three universal `LoreConceptId`s emblematic of monuments built in this biome. */
  readonly signatureConcepts: readonly [LoreConceptId, LoreConceptId, LoreConceptId];
  /** Short Builder architectural lineage label for field guides & monument dossiers. */
  readonly architecturalOrder: string;
  /** Concise single-sentence geological/cultural chronicle summary. */
  readonly chronicleNote: string;
}

const NEUTRAL_LORE_PROFILE: GeneratorLoreProfile = Object.freeze({
  generatorId: 'ring-v1',
  preferredStyleFamily: null,
  signatureConcepts: Object.freeze(['foundation', 'rim', 'plates'] as const),
  architecturalOrder: 'Canonical Multi-Province Builders',
  chronicleNote:
    'Continental arch-spans and return-works inscribed across diverse multi-province seas and highlands.',
});

const GENERATOR_LORE_PROFILES: Readonly<Record<string, GeneratorLoreProfile>> = Object.freeze({
  'ring-v1': NEUTRAL_LORE_PROFILE,
  'bioluminescent-fjords-v1': Object.freeze({
    generatorId: 'bioluminescent-fjords-v1',
    preferredStyleFamily: 'radial',
    signatureConcepts: Object.freeze(['sea', 'signal', 'depth'] as const),
    architecturalOrder: 'Phosphor-Fjord Signal Keepers',
    chronicleNote:
      'Tidal sea-beacons and hanging-bench waystones tuned to glacial inlets and glowing nocturnal currents.',
  }),
  'redwood-calderas-v1': Object.freeze({
    generatorId: 'redwood-calderas-v1',
    preferredStyleFamily: 'terraced',
    signatureConcepts: Object.freeze(['garden', 'water', 'quiet'] as const),
    architecturalOrder: 'Caldera Canopy Stewards',
    chronicleNote:
      'Amphitheater ring-terraces and thermal-spring shrines carved into ancient mist-filled crater rims.',
  }),
  'alpine-fjord-v1': Object.freeze({
    generatorId: 'alpine-fjord-v1',
    preferredStyleFamily: 'monolith',
    signatureConcepts: Object.freeze(['rim', 'water', 'north'] as const),
    architecturalOrder: 'Cirque-Wall Wayfinders',
    chronicleNote:
      'High-granite cairns and meltwater sluices cut along sheer fjord shoulders and snow-fed valleys.',
  }),
  'archipelago-v1': Object.freeze({
    generatorId: 'archipelago-v1',
    preferredStyleFamily: 'radial',
    signatureConcepts: Object.freeze(['sea', 'signal', 'spinward'] as const),
    architecturalOrder: 'Atoll-Chain Navigators',
    chronicleNote:
      'Volcanic-island relay obelisks linking scattered harbor calderas across open ringwide straits.',
  }),
  'badlands-hoodoos-v1': Object.freeze({
    generatorId: 'badlands-hoodoos-v1',
    preferredStyleFamily: 'terraced',
    signatureConcepts: Object.freeze(['sun', 'fall', 'depth'] as const),
    architecturalOrder: 'Red-Spire Strata Scribes',
    chronicleNote:
      'Wind-carved mesa tablets and gully cistern markers chronicling epochs of monsoon erosion.',
  }),
  'basalt-columns-v1': Object.freeze({
    generatorId: 'basalt-columns-v1',
    preferredStyleFamily: 'monolith',
    signatureConcepts: Object.freeze(['foundation', 'sea', 'vault'] as const),
    architecturalOrder: 'Hex-Pillar Masons',
    chronicleNote:
      'Interlocking hexagonal causeways and storm-cliff vaults hewn straight from cooling basalt colonnades.',
  }),
  'braided-delta-v1': Object.freeze({
    generatorId: 'braided-delta-v1',
    preferredStyleFamily: 'lattice',
    signatureConcepts: Object.freeze(['river', 'water', 'garden'] as const),
    architecturalOrder: 'Alluvial Weir Engineers',
    chronicleNote:
      'Floodplain gauge-stones and braided-channel locks regulating silt transport across low river plains.',
  }),
  'canyon-rift-v1': Object.freeze({
    generatorId: 'canyon-rift-v1',
    preferredStyleFamily: 'monolith',
    signatureConcepts: Object.freeze(['depth', 'breach', 'vault'] as const),
    architecturalOrder: 'Rift-Chasm Anchors',
    chronicleNote:
      'Suspended bridge abutments and deep-wall survey plaques spanning tectonic fault canyons.',
  }),
  'cloud-forest-v1': Object.freeze({
    generatorId: 'cloud-forest-v1',
    preferredStyleFamily: 'terraced',
    signatureConcepts: Object.freeze(['garden', 'rim', 'water'] as const),
    architecturalOrder: 'Tepui Mist-Harvesters',
    chronicleNote:
      'High-plateau condensation towers and moss-draped skybridge piers rising above perpetual cloud decks.',
  }),
  'coral-atoll-v1': Object.freeze({
    generatorId: 'coral-atoll-v1',
    preferredStyleFamily: 'radial',
    signatureConcepts: Object.freeze(['sea', 'sun', 'quiet'] as const),
    architecturalOrder: 'Lagoon-Ring Tenders',
    chronicleNote:
      'Tidal-gate markers and calcified reef shrines encircling turquoise shallow-water lagoons.',
  }),
  'desert-dunes-v1': Object.freeze({
    generatorId: 'desert-dunes-v1',
    preferredStyleFamily: 'monolith',
    signatureConcepts: Object.freeze(['sun', 'signal', 'water'] as const),
    architecturalOrder: 'Erg-Sea Meridian Keepers',
    chronicleNote:
      'Half-buried solar gnomons and deep oasis cistern seals guiding travelers between shifting dune crests.',
  }),
  'fist-of-god-v1': Object.freeze({
    generatorId: 'fist-of-god-v1',
    preferredStyleFamily: 'monolith',
    signatureConcepts: Object.freeze(['breach', 'foundation', 'danger'] as const),
    architecturalOrder: 'Impact-Scar Wardens',
    chronicleNote:
      'Reinforced hull-patch records and high-altitude breach monuments ringing a colossal meteoric spire.',
  }),
  'glacial-icecap-v1': Object.freeze({
    generatorId: 'glacial-icecap-v1',
    preferredStyleFamily: 'lattice',
    signatureConcepts: Object.freeze(['quiet', 'plates', 'north'] as const),
    architecturalOrder: 'Cryo-Sheet Archivists',
    chronicleNote:
      'Thermal-core survey pylons and ice-moulin beacons standing sentinel across katabatic snowfields.',
  }),
  'glacial-lagoons-v1': Object.freeze({
    generatorId: 'glacial-lagoons-v1',
    preferredStyleFamily: 'radial',
    signatureConcepts: Object.freeze(['water', 'sea', 'quiet'] as const),
    architecturalOrder: 'Meltwater Moraine Wardens',
    chronicleNote:
      'Shoreline tide-locks and ice-calving watchtowers framing frigid proglacial bays.',
  }),
  'karst-towers-v1': Object.freeze({
    generatorId: 'karst-towers-v1',
    preferredStyleFamily: 'terraced',
    signatureConcepts: Object.freeze(['vault', 'river', 'depth'] as const),
    architecturalOrder: 'Tower-Karst Anchorites',
    chronicleNote:
      'Limestone pinnacle lookouts and sinkhole stairways linking misty river valleys with undercroft halls.',
  }),
  'limestone-cenotes-v1': Object.freeze({
    generatorId: 'limestone-cenotes-v1',
    preferredStyleFamily: 'radial',
    signatureConcepts: Object.freeze(['depth', 'water', 'vault'] as const),
    architecturalOrder: 'Cenote Well-Keepers',
    chronicleNote:
      'Concentric rim-rings and submerged aquifer shafts descending into sunlit karst blue holes.',
  }),
  'mangrove-deltas-v1': Object.freeze({
    generatorId: 'mangrove-deltas-v1',
    preferredStyleFamily: 'lattice',
    signatureConcepts: Object.freeze(['river', 'sea', 'garden'] as const),
    architecturalOrder: 'Estuary Root-Weavers',
    chronicleNote:
      'Elevated stilt-waystations and brackish tidal sluices threading dense coastal mangrove labyrinths.',
  }),
  'mesa-buttes-v1': Object.freeze({
    generatorId: 'mesa-buttes-v1',
    preferredStyleFamily: 'terraced',
    signatureConcepts: Object.freeze(['sun', 'rim', 'signal'] as const),
    architecturalOrder: 'Tableland Heliograph Guild',
    chronicleNote:
      'Flat-topped optical relay platforms and wind-scoured rim stairs overlooking red-rock plains.',
  }),
  'obsidian-steppes-v1': Object.freeze({
    generatorId: 'obsidian-steppes-v1',
    preferredStyleFamily: 'monolith',
    signatureConcepts: Object.freeze(['foundation', 'machine', 'depth'] as const),
    architecturalOrder: 'Vitreous-Basalt Forgers',
    chronicleNote:
      'Dark volcanic-glass monoliths and geothermal conduit valves lining fractured rift plateaus.',
  }),
  'oneill-banded-v1': Object.freeze({
    generatorId: 'oneill-banded-v1',
    preferredStyleFamily: 'lattice',
    signatureConcepts: Object.freeze(['station', 'plates', 'gate'] as const),
    architecturalOrder: 'Three-Strip Cylinder Architects',
    chronicleNote:
      'Mullion-bulkhead plaques and end-cap mirror trim records anchoring alternating land and window strips.',
  }),
  'oneill-habitat-v1': Object.freeze({
    generatorId: 'oneill-habitat-v1',
    preferredStyleFamily: 'lattice',
    signatureConcepts: Object.freeze(['station', 'garden', 'origin'] as const),
    architecturalOrder: 'Closed-Cylinder Conservators',
    chronicleNote:
      'Continuous-hull ecological seals and axial-hub arrival steles within sealed rotational habitats.',
  }),
  'topopolis-v1': Object.freeze({
    generatorId: 'topopolis-v1',
    preferredStyleFamily: 'lattice',
    signatureConcepts: Object.freeze(['station', 'garden', 'origin'] as const),
    architecturalOrder: 'Closed-Cylinder Conservators',
    chronicleNote:
      'Continuous-hull ecological seals and axial-hub arrival steles within sealed rotational habitats.',
  }),
  'salt-flats-v1': Object.freeze({
    generatorId: 'salt-flats-v1',
    preferredStyleFamily: 'radial',
    signatureConcepts: Object.freeze(['sun', 'quiet', 'signal'] as const),
    architecturalOrder: 'Salar Horizon Calibrators',
    chronicleNote:
      'Mirror-aligned optical calibration rings and evaporite benchmark pillars across blinding salt pans.',
  }),
  'sea-stacks-v1': Object.freeze({
    generatorId: 'sea-stacks-v1',
    preferredStyleFamily: 'monolith',
    signatureConcepts: Object.freeze(['sea', 'signal', 'danger'] as const),
    architecturalOrder: 'Headland Pharos Builders',
    chronicleNote:
      'Wave-battered cliff lighthouses and surge-arch causeways crowning coastal sea-stack promontories.',
  }),
  'terraced-garden-v1': Object.freeze({
    generatorId: 'terraced-garden-v1',
    preferredStyleFamily: 'terraced',
    signatureConcepts: Object.freeze(['garden', 'water', 'origin'] as const),
    architecturalOrder: 'Highland Terrace Cultivators',
    chronicleNote:
      'Stepped irrigation amphitheaters and botanical seed-vault lintels spanning temperate hills.',
  }),
  'volcanic-caldera-v1': Object.freeze({
    generatorId: 'volcanic-caldera-v1',
    preferredStyleFamily: 'monolith',
    signatureConcepts: Object.freeze(['machine', 'danger', 'repair'] as const),
    architecturalOrder: 'Caldera Thermal Smiths',
    chronicleNote:
      'Geothermal vent-dampers and ash-rim forge markers tapping deep ring-mantle heat exchangers.',
  }),
});

const LORE_PROFILE_LIST: readonly GeneratorLoreProfile[] = Object.freeze(
  lineageValues(GENERATOR_LORE_PROFILES, 'generatorId').sort((a, b) =>
    a.generatorId < b.generatorId ? -1 : a.generatorId > b.generatorId ? 1 : 0,
  ),
);

/**
 * Resolves the curated Builder lore profile for any built-in or future world generator ID.
 * Returns strictly neutral canonical defaults for `'ring-v1'`, `undefined`, or future `27+` IDs,
 * rejecting prototype keys (`toString`, `constructor`, `__proto__`).
 */
export function resolveGeneratorLoreProfile(generatorId?: string): GeneratorLoreProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_LORE_PROFILE;
  const trimmed = generatorId.trim();
  if (trimmed.length === 0) return NEUTRAL_LORE_PROFILE;
  const lower = trimmed.toLowerCase();
  if (lower === 'ring-v1') return NEUTRAL_LORE_PROFILE;
  const known = resolveByLineage(GENERATOR_LORE_PROFILES, lower, 'generatorId');
  if (known) return known;
  return Object.freeze({
    ...NEUTRAL_LORE_PROFILE,
    generatorId: trimmed,
  });
}

/**
 * Resolves the curated Builder lore profile for a `RingSpec`, automatically mapping
 * omitted-`generator` closed O'Neill cylinders to `'oneill-banded-v1'` (Option B) or
 * `'oneill-habitat-v1'` (Option A) while keeping open `'ring-v1'` strictly neutral.
 */
export function resolveLoreProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorLoreProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_LORE_PROFILE;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit.length > 0) return resolveGeneratorLoreProfile(explicit);
  if (spec.ends !== 'caps') return NEUTRAL_LORE_PROFILE;
  if (resolveLoreOptionBBandPairs(spec) > 0) {
    return resolveGeneratorLoreProfile('oneill-banded-v1');
  }
  return resolveGeneratorLoreProfile('oneill-habitat-v1');
}

/** Returns `true` when `generatorId` has an explicit curated lore profile entry (prototype-safe). */
export function hasCuratedLoreProfile(generatorId?: string): boolean {
  if (typeof generatorId !== 'string') return false;
  const lower = generatorId.trim().toLowerCase();
  return lower.length > 0 && hasByLineage(GENERATOR_LORE_PROFILES, lower);
}

/** Lists all curated generator lore profiles in deterministic sorted ID order. */
export function listGeneratorLoreProfiles(): readonly GeneratorLoreProfile[] {
  return LORE_PROFILE_LIST;
}
