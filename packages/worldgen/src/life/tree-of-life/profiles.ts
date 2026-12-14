// Curated 26-generator evolutionary biosphere profiles & O'Neill Option B 3L+3W habitat-strip
// helpers for `@arcward/worldgen/life/tree-of-life` (design 12, design 36).
// Pure leaf module importing ONLY `@arcward/core` so canonical `generateTreeOfLife` & WASM
// kernels keep 100% bit-exact determinism with zero circular dependencies.
import {
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingSpec,
  TILE_BASE_M,
  type WorldGeneratorId,
} from '@arcward/core';
import { hasByLineage, lineageKeys, resolveByLineage } from '../../generators/lineage.ts';

/** Classic Island Three alternating land/window pair count (`6` strips = `3` land + `3` window). */
export const DEFAULT_BIOSPHERE_OPTION_B_BAND_PAIRS = 3;

/**
 * Curated evolutionary biosphere & clade-radiation metadata for a world generator.
 * Pure descriptive / UI / biome-tuning layer — canonical `'ring-v1'` `generateBiosphere` &
 * `generateTreeOfLife` WASM/TS outputs stay 100% bit-exact.
 */
export interface GeneratorBiosphereProfile {
  /** World generator id (matches registered built-ins, or custom `27+` id on fallback). */
  readonly generatorId: string;
  /** Short ecological biome-radiation signature label. */
  readonly biosphereArchetype: string;
  /** Dominant native producer growth form shaped by this world's geomorphology. */
  readonly dominantFloraForm: string;
  /** Dominant native fauna ecological niche across this world. */
  readonly dominantFaunaGuild: string;
  /** Relative terrestrial clade diversity multiplier in `[0.4, 1.5]` (`1.0` = canonical `'ring-v1'`). */
  readonly terrestrialDiversityScale: number;
  /** Relative aquatic / littoral clade weight in `[0.0, 1.6]` (`1.0` = canonical `'ring-v1'`). */
  readonly aquaticCladeWeight: number;
  /** Relative vertical wall / cliff / crag clade weight in `[0.2, 1.6]` (`1.0` = canonical `'ring-v1'`). */
  readonly wallCladeWeight: number;
  /** True when the biosphere spans alternating isolated O'Neill Option B land strips. */
  readonly hasSegmentedHabitatStrips: boolean;
}

const NEUTRAL_BIOSPHERE_PROFILE: GeneratorBiosphereProfile = Object.freeze({
  generatorId: DEFAULT_WORLD_GENERATOR,
  biosphereArchetype: 'Pan-Ring Continental Radiation',
  dominantFloraForm: 'Broadleaf Canopy & Meadow Sedge',
  dominantFaunaGuild: 'Mixed Grazers, Browsers & Pelagic Shoals',
  terrestrialDiversityScale: 1.0,
  aquaticCladeWeight: 1.0,
  wallCladeWeight: 1.0,
  hasSegmentedHabitatStrips: false,
});

function profile(
  generatorId: WorldGeneratorId,
  biosphereArchetype: string,
  dominantFloraForm: string,
  dominantFaunaGuild: string,
  terrestrialDiversityScale: number,
  aquaticCladeWeight: number,
  wallCladeWeight: number,
  hasSegmentedHabitatStrips = false,
): GeneratorBiosphereProfile {
  return Object.freeze({
    generatorId,
    biosphereArchetype,
    dominantFloraForm,
    dominantFaunaGuild,
    terrestrialDiversityScale,
    aquaticCladeWeight,
    wallCladeWeight,
    hasSegmentedHabitatStrips,
  });
}

/** Curated evolutionary biosphere profiles for all 26 built-in world generators. */
export const GENERATOR_BIOSPHERE_PROFILES: Readonly<
  Record<WorldGeneratorId, GeneratorBiosphereProfile>
> = Object.freeze({
  'ring-v1': NEUTRAL_BIOSPHERE_PROFILE,
  'oneill-habitat-v1': profile(
    'oneill-habitat-v1',
    'Curated Cylindrical Pastoral Biosphere',
    'Orchard Groves & Axial River Willows',
    'Low-Spin Pollinators & Meadow Grazers',
    1.1,
    0.85,
    0.55,
    false,
  ),
  'oneill-banded-v1': profile(
    'oneill-banded-v1',
    'Tri-Strip Speciation Archipelago (3L+3W)',
    'Terraced Valley Timber & Retaining-Wall Vines',
    'Strip-Endemic Gliders & Mullion-Roosting Flyers',
    1.05,
    0.75,
    0.9,
    true,
  ),
  'topopolis-v1': profile(
    'topopolis-v1',
    'Engineered Quad-River Amphibious Biosphere',
    'Riparian Timber, Fruiting Groves & Benthic Macrophytes',
    'Amphibious Riparians, River Shoals & Radial Pollinators',
    1.05,
    1.48,
    0.72,
    false,
  ),
  'archipelago-v1': profile(
    'archipelago-v1',
    'Insular Island-Chain Radiation',
    'Salt-Tolerant Palms & Volcanic Slope Ferns',
    'Reef Filter-Feeders & Inter-Island Flyers',
    0.95,
    1.45,
    0.7,
    false,
  ),
  'canyon-rift-v1': profile(
    'canyon-rift-v1',
    'Vertical Chasm Stratification',
    'Cliff-Clinging Scrub & Rift-Floor Riparians',
    'Thermal-Soaring Predators & Ledge Climbers',
    0.8,
    0.7,
    1.55,
    false,
  ),
  'alpine-fjord-v1': profile(
    'alpine-fjord-v1',
    'Sub-Arctic Fjord & Timberline Clades',
    'Boreal Conifers & Cushion Lichens',
    'Cold-Water Swimmers & Steep-Scree Browsers',
    0.85,
    1.25,
    1.35,
    false,
  ),
  'terraced-garden-v1': profile(
    'terraced-garden-v1',
    'Engineered Polyculture Guilds',
    'Stepped Canopy Orchards & Irrigated Reedbeds',
    'Dense Pollinator Swarms & Symbiotic Browsers',
    1.3,
    1.1,
    0.85,
    false,
  ),
  'volcanic-caldera-v1': profile(
    'volcanic-caldera-v1',
    'Thermophilic Pioneer Succession',
    'Ash-Rooted Cycads & Vent-Edge Mosses',
    'Heat-Tolerant Scavengers & Crater-Rim Flyers',
    0.65,
    0.6,
    1.25,
    false,
  ),
  'coral-atoll-v1': profile(
    'coral-atoll-v1',
    'Hyper-Diverse Reef & Cay Biosphere',
    'Littoral Mangroves & Calcareous Seagrasses',
    'Lagoon Filter-Feeders & Colonial Reef Builders',
    0.75,
    1.6,
    0.35,
    false,
  ),
  'desert-dunes-v1': profile(
    'desert-dunes-v1',
    'Xerophytic Erg & Oasis Speciation',
    'Deep-Taproot Succulents & Ephemeral Dune Grass',
    'Nocturnal Burrowers & Oasis Stalkers',
    0.55,
    0.2,
    0.45,
    false,
  ),
  'glacial-icecap-v1': profile(
    'glacial-icecap-v1',
    'Cryo-Tundra & Sub-Glacial Extremophiles',
    'Cryo-Lichen Mats & Dwarf Snow-Moss',
    'Insulated Pack Grazers & Ice-Lead Swimmers',
    0.45,
    0.85,
    0.75,
    false,
  ),
  'fist-of-god-v1': profile(
    'fist-of-god-v1',
    'Stratospheric Spire & Impact-Moat Clades',
    'Wind-Pruned Krummholz & Moat-Ring Pines',
    'High-Altitude Soarers & Crag-Wall Specialists',
    0.75,
    0.9,
    1.6,
    false,
  ),
  'karst-towers-v1': profile(
    'karst-towers-v1',
    'Isolated Tower-Crown Endemism',
    'Mist-Fed Epiphytes & Limestone Bamboo',
    'Canopy Gliders & Cavern-Roosting Pollinators',
    1.25,
    1.0,
    1.5,
    false,
  ),
  'braided-delta-v1': profile(
    'braided-delta-v1',
    'Alluvial Floodplain Productivity',
    'Fast-Growing Floodplain Willows & Marsh Reeds',
    'Amphibious Grazers & Wading Predators',
    1.2,
    1.45,
    0.3,
    false,
  ),
  'mesa-buttes-v1': profile(
    'mesa-buttes-v1',
    'Sky-Island Caprock Endemism',
    'Drought-Hardened Junipers & Arid Bunchgrass',
    'Plateau Browsers & Cliff-Nesting Raptors',
    0.65,
    0.25,
    1.3,
    false,
  ),
  'basalt-columns-v1': profile(
    'basalt-columns-v1',
    'Columnar Sea-Cliff & Headland Flora',
    'Wind-Sheared Heather & Crevice Ferns',
    'Cliff-Ledge Colonial Flyers & Kelp Grazers',
    0.8,
    1.15,
    1.4,
    false,
  ),
  'salt-flats-v1': profile(
    'salt-flats-v1',
    'Halophilic Playa & Brine-Rim Guilds',
    'Salt-Crust Samphire & Margin Shrubs',
    'Brine Filter-Feeders & Long-Stride Cursorials',
    0.45,
    0.65,
    0.25,
    false,
  ),
  'cloud-forest-v1': profile(
    'cloud-forest-v1',
    'Saturated Montane Epiphyte Radiation',
    'Multi-Tier Mossy Emergent Trees & Tree Ferns',
    'Arboreal Pollinators & Mist-Canopy Browsers',
    1.5,
    0.95,
    1.2,
    false,
  ),
  'badlands-hoodoos-v1': profile(
    'badlands-hoodoos-v1',
    'Erosional Labyrinth Specialist Clades',
    'Clay-Tolerant Sage & Wash-Channel Cottonwoods',
    'Crevice Crawlers & Dust-Gully Scavengers',
    0.6,
    0.3,
    1.2,
    false,
  ),
  'glacial-lagoons-v1': profile(
    'glacial-lagoons-v1',
    'Meltwater Outwash & Proglacial Colonizers',
    'Black-Sand Lupines & Silt-Bar Sedges',
    'Glacial-Silt Filter-Feeders & Migratory Flyers',
    0.7,
    1.35,
    0.65,
    false,
  ),
  'sea-stacks-v1': profile(
    'sea-stacks-v1',
    'Wave-Battered Stack & Shoal Ecosystem',
    'Salt-Mist Turf & Intertidal Bull Kelp',
    'Pelagic Divers & Sea-Stack Rookery Flyers',
    0.75,
    1.4,
    1.35,
    false,
  ),
  'limestone-cenotes-v1': profile(
    'limestone-cenotes-v1',
    'Karst Sinkhole & Subterranean Aquifer Life',
    'Broadleaf Jungle Canopy & Hanging Sinkhole Roots',
    'Cenote Swimmers & Twilight Pollinators',
    1.35,
    1.3,
    1.05,
    false,
  ),
  'mangrove-deltas-v1': profile(
    'mangrove-deltas-v1',
    'Brackish Tidal-Root Nursery Biosphere',
    'Prop-Root Mangroves & Estuarine Cordgrass',
    'Tidal Mud-Crawlers & Brackish Shoal Predators',
    1.2,
    1.55,
    0.35,
    false,
  ),
  'obsidian-steppes-v1': profile(
    'obsidian-steppes-v1',
    'Silica-Adapted Volcanic Steppe Guilds',
    'Silica-Edged Tussock Grass & Ash-Cleft Shrubs',
    'Armored Crawlers & Steppe-Wind Flyers',
    0.55,
    0.3,
    0.85,
    false,
  ),
  'bioluminescent-fjords-v1': profile(
    'bioluminescent-fjords-v1',
    'Photophore-Rich Fjord & Tidepool Biosphere',
    'Luminous Shore Mosses & Boreal Fjord Conifers',
    'Bioluminescent Swimmers & Dusk-Signaling Flyers',
    1.05,
    1.45,
    1.25,
    false,
  ),
  'redwood-calderas-v1': profile(
    'redwood-calderas-v1',
    'Megafauna & Giant-Timber Caldera Refuge',
    'Ancient Megalith Redwoods & Understory Sword-Ferns',
    'Canopy-Crown Gliders & Deep-Duff Decomposers',
    1.4,
    0.95,
    1.1,
    false,
  ),
});

/** Sorted list of all curated world generator ids with biosphere profiles (`26/26`). */
export const BIOSPHERE_PROFILE_GENERATORS: readonly WorldGeneratorId[] = Object.freeze(
  lineageKeys(GENERATOR_BIOSPHERE_PROFILES).sort() as WorldGeneratorId[],
);

/** Maximum alternating O'Neill Option B land/window pair count honored by biosphere profiles. */
export const MAX_BIOSPHERE_OPTION_B_PAIRS = 12;

/**
 * Resolves the active Option B alternating land/window pair count for a `RingSpec`:
 * - Returns `0` for open rings (`ends !== 'caps'`) or nullish specs.
 * - Even `bands >= 2` (canonical `ring-spec.ts`, e.g. `bands: 6`) -> `bands / 2` pairs (`3`).
 * - Odd `bands >= 3` (pair-count compatibility, e.g. `bands: 3`) -> `bands` pairs (clamped `<= 12`).
 * - `bands <= 1` or omitted: `3` pairs for `'oneill-banded-v1'`, `0` (Option A) otherwise.
 */
export function resolveBiosphereOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_BIOSPHERE_OPTION_B_BAND_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(MAX_BIOSPHERE_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_BIOSPHERE_OPTION_B_BAND_PAIRS : 0;
}

/**
 * Overflow-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`, staying finite
 * at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapBiosphereAbsS(ts0: number, s: number, circumferenceM: number): number {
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
 * Multi-tile Option B glass-bay check for biosphere / clade-habitat coordinates `{ ts0, s }`
 * using overflow-safe `wrapBiosphereAbsS`, with optional `marginM` buffer in metres.
 * Always returns `false` on open rings (`ends !== 'caps'`) and Option A cylinders.
 */
export function isBiospherePosInOneillOptionBWindow(
  spec: Pick<RingSpec, 'circumferenceM' | 'ends' | 'bands' | 'generator'> | null | undefined,
  pos: { readonly ts0: number; readonly s: number } | null | undefined,
  marginM = 0,
): boolean {
  if (
    !spec ||
    typeof spec !== 'object' ||
    Array.isArray(spec) ||
    !pos ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(spec.circumferenceM) ||
    spec.circumferenceM <= 0
  ) {
    return false;
  }
  const bandPairs = resolveBiosphereOptionBBandPairs(spec);
  if (bandPairs <= 0) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const c = spec.circumferenceM;
  const wrappedS = wrapBiosphereAbsS(pos.ts0, pos.s, c);
  const sNorm = wrappedS / c;
  if (!Number.isFinite(sNorm)) return false;
  const phase = floorMod(sNorm * bandPairs, 1);
  const safeMarginM = Number.isFinite(marginM) && marginM > 0 ? marginM : 0;
  const rawMargin = (safeMarginM / c) * bandPairs;
  const m = Number.isFinite(rawMargin) ? Math.min(0.24, rawMargin) : safeMarginM > 0 ? 0.24 : 0;
  return phase >= 0.5 - m || phase < m;
}

/** True when `generatorId` has a bespoke curated biosphere profile (prototype-key & case safe). */
export function hasCuratedBiosphereProfile(generatorId: string | null | undefined): boolean {
  if (typeof generatorId !== 'string') return false;
  const lower = generatorId.trim().toLowerCase();
  return lower.length > 0 && hasByLineage(GENERATOR_BIOSPHERE_PROFILES, lower);
}

/**
 * Resolves the curated `GeneratorBiosphereProfile` for `generatorId`, returning a deterministic
 * neutral fallback for unknown/future `27+` generator ids and rejecting prototype keys.
 */
export function resolveBiosphereProfile(
  generatorId: string | null | undefined,
): GeneratorBiosphereProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_BIOSPHERE_PROFILE;
  const trimmed = generatorId.trim();
  if (trimmed.length === 0) return NEUTRAL_BIOSPHERE_PROFILE;
  const lower = trimmed.toLowerCase();
  const found = resolveByLineage(GENERATOR_BIOSPHERE_PROFILES, lower, 'generatorId');
  if (found !== undefined) return found;
  return Object.freeze({
    ...NEUTRAL_BIOSPHERE_PROFILE,
    generatorId: trimmed,
  });
}

/**
 * Resolves the active `GeneratorBiosphereProfile` for a `RingSpec`, mirroring
 * `resolveNonDefaultGenerator` on closed O'Neill cylinders with omitted `generator`.
 */
export function resolveBiosphereProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorBiosphereProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_BIOSPHERE_PROFILE;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit.length > 0) {
    return resolveBiosphereProfile(explicit);
  }
  if (spec.ends === 'caps') {
    return resolveBiosphereOptionBBandPairs(spec) > 0
      ? GENERATOR_BIOSPHERE_PROFILES['oneill-banded-v1']
      : GENERATOR_BIOSPHERE_PROFILES['oneill-habitat-v1'];
  }
  return NEUTRAL_BIOSPHERE_PROFILE;
}
