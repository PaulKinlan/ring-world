// Curated 26-generator subsurface geology/stratification profiles & multi-tile O'Neill Option B
// 3L+3W glass-hull helpers for `@arcward/worldgen/volume` (design 10, design 36).
// Pure leaf module importing ONLY `@arcward/core` so `volume/foundation.ts`, `volume/field.ts`,
// `volume/column-cache.ts`, and `volume/wasm/runtime.ts` share it with zero circular imports.
import {
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingSpec,
  TILE_BASE_M,
  type WorldGeneratorId,
} from '@arcward/core';
import { hasByLineage, lineageKeys, resolveByLineage } from '../generators/lineage.ts';

/** Classic Island Three alternating land/window pair count (`6` strips = `3` land + `3` window). */
export const DEFAULT_VOLUME_OPTION_B_BAND_PAIRS = 3;

/**
 * Curated subsurface geology & excavation strata metadata for a world generator.
 * Pure descriptive / UI / gameplay tuning layer — canonical `'ring-v1'` SDF & foundation depth
 * math stays 100% bit-exact with `foundation.ts` and `base-kernel.wasm`.
 */
export interface GeneratorSubsurfaceProfile {
  /** World generator id (matches `WORLD_GENERATOR_IDS`, or custom `27+` id on fallback). */
  readonly generatorId: string;
  /** Human-readable label for the top weathered soil/sediment skin (`SURFACE_SKIN_DEPTH_M`). */
  readonly skinStratumLabel: string;
  /** Human-readable label for the deep diggable mantle rock above the ring hull. */
  readonly mantleStratumLabel: string;
  /** Human-readable label for the unbreakable structural foundation / glazing hull. */
  readonly hullStratumLabel: string;
  /** Relative excavation resistance multiplier in `[0.5, 2.0]` (`1.0` = canonical `'ring-v1'`). */
  readonly digHardness: number;
  /** Relative mantle cover scale in `[0.5, 1.8]` (`1.0` = canonical `'ring-v1'`). */
  readonly coverDepthScale: number;
  /** True when the world exposes structural foundation or glazing hull directly at the surface. */
  readonly hasSurfaceHullStrips: boolean;
}

const NEUTRAL_SUBSURFACE_PROFILE: GeneratorSubsurfaceProfile = Object.freeze({
  generatorId: DEFAULT_WORLD_GENERATOR,
  skinStratumLabel: 'Weathered Regolith & Alluvial Loam',
  mantleStratumLabel: 'Fractured Basalt & Gneiss Mantle',
  hullStratumLabel: 'Sculpted Builder Ring Foundation',
  digHardness: 1.0,
  coverDepthScale: 1.0,
  hasSurfaceHullStrips: false,
});

function profile(
  generatorId: WorldGeneratorId,
  skinStratumLabel: string,
  mantleStratumLabel: string,
  hullStratumLabel: string,
  digHardness: number,
  coverDepthScale: number,
  hasSurfaceHullStrips = false,
): GeneratorSubsurfaceProfile {
  return Object.freeze({
    generatorId,
    skinStratumLabel,
    mantleStratumLabel,
    hullStratumLabel,
    digHardness,
    coverDepthScale,
    hasSurfaceHullStrips,
  });
}

/** Curated subsurface geology profiles for all 26 built-in world generators. */
export const GENERATOR_SUBSURFACE_PROFILES: Readonly<
  Record<WorldGeneratorId, GeneratorSubsurfaceProfile>
> = Object.freeze({
  'ring-v1': NEUTRAL_SUBSURFACE_PROFILE,
  'oneill-habitat-v1': profile(
    'oneill-habitat-v1',
    'Engineered Pastoral Topsoil & Clay',
    'Compacted Ballast Gravel & Structural Substrate',
    'Cylindrical Pressure-Hull Titanium Deck',
    0.85,
    0.65,
    false,
  ),
  'topopolis-v1': profile(
    'topopolis-v1',
    'Engineered Pastoral Topsoil & Clay',
    'Compacted Ballast Gravel & Structural Substrate',
    'Cylindrical Pressure-Hull Titanium Deck',
    0.85,
    0.65,
    false,
  ),
  'oneill-banded-v1': profile(
    'oneill-banded-v1',
    'Banded Valley Loam & Retaining Sill Turf',
    'Engineered Ballast Bed & Drainage Aggregate',
    'Structural Glazing Bay & Longitudinal Mullion Hull',
    0.85,
    0.6,
    true,
  ),
  'archipelago-v1': profile(
    'archipelago-v1',
    'Coral Sand & Volcanic Ash Loam',
    'Vesicular Basalt & Submarine Pillow Lava',
    'Submerged Builder Ring Foundation',
    0.95,
    0.85,
    false,
  ),
  'canyon-rift-v1': profile(
    'canyon-rift-v1',
    'Iron-Rich Sandstone & Talus Scree',
    'Cross-Bedded Redrock & Deep Rift Granite',
    'Exposed Rift-Floor Ring Foundation',
    1.25,
    1.35,
    false,
  ),
  'alpine-fjord-v1': profile(
    'alpine-fjord-v1',
    'Glacial Till & Alpine Peat Moss',
    'Scoured Crystalline Granite & Schist',
    'Deep Fjord-Trough Builder Foundation',
    1.35,
    1.3,
    false,
  ),
  'terraced-garden-v1': profile(
    'terraced-garden-v1',
    'Irrigated Silt Loam & Dressed Step Turf',
    'Retained Limestone Masonry & Terrace Fill',
    'Stepped Aqueduct Builder Foundation',
    0.8,
    0.9,
    false,
  ),
  'volcanic-caldera-v1': profile(
    'volcanic-caldera-v1',
    'Pumice Tephra & Sulfur-Stained Ash',
    'Columnar Olivine Basalt & Cooled Magma Dikes',
    'Reinforced Thermal-Shield Ring Foundation',
    1.45,
    1.4,
    false,
  ),
  'coral-atoll-v1': profile(
    'coral-atoll-v1',
    'Calcareous Reef Sand & Lagoon Marl',
    'Lithified Coral Limestone & Seamount Basalt',
    'Shallow Lagoon Builder Foundation',
    0.75,
    0.7,
    false,
  ),
  'desert-dunes-v1': profile(
    'desert-dunes-v1',
    'Wind-Sorted Quartz Dune Sand & Caliche',
    'Aeolian Sandstone & Evaporite Hardpan',
    'Buried Desert-Basin Ring Foundation',
    0.65,
    0.95,
    false,
  ),
  'glacial-icecap-v1': profile(
    'glacial-icecap-v1',
    'Compacted Firn Snow & Blue Glacial Ice',
    'Permafrost Moraine & Frosted Shield Gneiss',
    'Cryo-Insulated Builder Ring Foundation',
    1.2,
    1.25,
    false,
  ),
  'fist-of-god-v1': profile(
    'fist-of-god-v1',
    'Impact Breccia & Glassy Melt Ejecta',
    'Shock-Metamorphosed Spire Basalt & Ring-Wall Rock',
    'Uplifted Impact-Anchor Ring Foundation',
    1.6,
    1.7,
    false,
  ),
  'karst-towers-v1': profile(
    'karst-towers-v1',
    'Humic Limestone Soil & Travertine Crust',
    'Cavernous Dolomite & Karst Tower Bedrock',
    'Karst-Aquifer Builder Ring Foundation',
    1.1,
    1.2,
    false,
  ),
  'braided-delta-v1': profile(
    'braided-delta-v1',
    'Alluvial River Silt & Cobble Bar Gravel',
    'Stratified Floodplain Mudstone & Conglomerate',
    'Delta-Basin Builder Ring Foundation',
    0.7,
    0.8,
    false,
  ),
  'mesa-buttes-v1': profile(
    'mesa-buttes-v1',
    'Arid Ochre Dust & Caprock Grit',
    'Resistant Sandstone Caprock & Layered Shale',
    'Plateau-Floor Builder Ring Foundation',
    1.3,
    1.3,
    false,
  ),
  'basalt-columns-v1': profile(
    'basalt-columns-v1',
    'Hexagonal Basalt Scree & Coastal Moss',
    'Jointed Columnar Flood-Basalt Pillars',
    'Heavy-Load Basalt-Plate Ring Foundation',
    1.5,
    1.15,
    false,
  ),
  'salt-flats-v1': profile(
    'salt-flats-v1',
    'Polygonal Halite Crust & Brine Silt',
    'Layered Gypsum Evaporite & Playa Claystone',
    'Flat-Pan Builder Ring Foundation',
    0.85,
    0.65,
    false,
  ),
  'cloud-forest-v1': profile(
    'cloud-forest-v1',
    'Saturated Canopy Humus & Root Mat',
    'Weathered Andesite & Moss-Seamed Ridge Rock',
    'Highland-Spinal Builder Ring Foundation',
    0.9,
    1.15,
    false,
  ),
  'badlands-hoodoos-v1': profile(
    'badlands-hoodoos-v1',
    'Crumbly Bentonite Clay & Badlands Silt',
    'Differential Siltstone & Ironstone Concretions',
    'Eroded Basin Builder Ring Foundation',
    1.05,
    1.1,
    false,
  ),
  'glacial-lagoons-v1': profile(
    'glacial-lagoons-v1',
    'Outwash Black Sand & Ice-Rafted Gravel',
    'Glacio-Volcanic Tuff & Scoured Basalt',
    'Meltwater-Basin Builder Ring Foundation',
    0.95,
    0.9,
    false,
  ),
  'sea-stacks-v1': profile(
    'sea-stacks-v1',
    'Salt-Sprayed Turf & Wave-Cut Shingle',
    'Fractured Coastal Greywacke & Sea-Cliff Slate',
    'Tidal-Shelf Builder Ring Foundation',
    1.25,
    1.05,
    false,
  ),
  'limestone-cenotes-v1': profile(
    'limestone-cenotes-v1',
    'Terra Rossa Jungle Loam & Calcite Crust',
    'Porous Reef Limestone & Flooded Sinkhole Vaults',
    'Subterranean Cenote-Bed Ring Foundation',
    1.0,
    1.1,
    false,
  ),
  'mangrove-deltas-v1': profile(
    'mangrove-deltas-v1',
    'Tidal Peat Mud & Tangled Root Silt',
    'Waterlogged Estuarine Clay & Shell Marls',
    'Estuary-Floor Builder Ring Foundation',
    0.6,
    0.7,
    false,
  ),
  'obsidian-steppes-v1': profile(
    'obsidian-steppes-v1',
    'Vitreous Obsidian Shards & Scoria Grit',
    'Banded Rhyolitic Glass & Ignimbrite Sheets',
    'Annealed High-Carbon Ring Foundation',
    1.55,
    1.2,
    false,
  ),
  'bioluminescent-fjords-v1': profile(
    'bioluminescent-fjords-v1',
    'Glacial Phosphor Silt & Tide-Pool Lichen Turf',
    'Luminous Vein-Threaded Fjord Gneiss & Quartzite',
    'Deep Bioluminescent-Trough Ring Foundation',
    1.3,
    1.25,
    false,
  ),
  'redwood-calderas-v1': profile(
    'redwood-calderas-v1',
    'Deep Redwood Duff & Volcanic Loam',
    'Welded Caldera Tuff & Rhyolite Rim Rock',
    'Ancient Caldera-Bowl Ring Foundation',
    1.15,
    1.35,
    false,
  ),
});

/** Sorted list of all curated world generator ids with subsurface profiles (`26/26`). */
export const VOLUME_PROFILE_GENERATORS: readonly WorldGeneratorId[] = Object.freeze(
  lineageKeys(GENERATOR_SUBSURFACE_PROFILES).sort() as WorldGeneratorId[],
);

/** Maximum alternating O'Neill Option B land/window pair count honored by volume profiles. */
export const MAX_VOLUME_OPTION_B_PAIRS = 12;

/**
 * Resolves the active alternating Option B land/window pair count for a `RingSpec`:
 * - Returns `0` for open rings (`ends !== 'caps'`) or nullish specs.
 * - Even `bands >= 2` (canonical `ring-spec.ts` contract, e.g. `bands: 6`) -> `bands / 2` pairs (`3`).
 * - Odd `bands >= 3` (pair-count compatibility, e.g. `bands: 3`) -> `bands` pairs (clamped to `<= 12`).
 * - `bands <= 1` or omitted: `3` pairs for `'oneill-banded-v1'`, `0` (Option A continuous land) otherwise.
 */
export function resolveVolumeOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_VOLUME_OPTION_B_BAND_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(MAX_VOLUME_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_VOLUME_OPTION_B_BAND_PAIRS : 0;
}

/**
 * Overflow- and precision-safe wrap of `(ts0, s)` into `[0, circumferenceM)` using `TILE_BASE_M`,
 * staying exact at extreme `ts0 = 1e305` and normalizing `-0 -> 0`.
 */
export function wrapVolumeAbsS(ts0: number, s: number, circumferenceM: number): number {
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
 * True when normalized Option B strip phase `phase` lies inside a structural glazing bay
 * (`phase in [0.5, 1)`), optionally expanded by `marginPhase` on both edges.
 */
export function isVolumePhaseInOptionBWindow(phase: number, marginPhase = 0): boolean {
  if (!Number.isFinite(phase)) return false;
  const p = floorMod(phase, 1);
  const m = Number.isFinite(marginPhase) && marginPhase > 0 ? Math.min(0.24, marginPhase) : 0;
  return p >= 0.5 - m || p < m;
}

/**
 * Multi-tile Option B window-strip test for volume coordinates `{ ts0, s }` using precision-safe
 * `wrapVolumeAbsS`, with optional `marginM` buffer in metres.
 * Always returns `false` on open rings (`ends !== 'caps'`) and Option A cylinders.
 */
export function isVolumePosInOneillOptionBWindow(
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
  const bandPairs = resolveVolumeOptionBBandPairs(spec);
  if (bandPairs <= 0) return false;
  if (!Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) return false;
  const c = spec.circumferenceM;
  const wrappedS = wrapVolumeAbsS(pos.ts0, pos.s, c);
  const sNorm = wrappedS / c;
  if (!Number.isFinite(sNorm)) return false;
  const phase = floorMod(sNorm * bandPairs, 1);
  const safeMarginM = Number.isFinite(marginM) && marginM > 0 ? marginM : 0;
  const rawMargin = (safeMarginM / c) * bandPairs;
  const marginPhase = Number.isFinite(rawMargin) ? rawMargin : safeMarginM > 0 ? 0.24 : 0;
  return isVolumePhaseInOptionBWindow(phase, marginPhase);
}

/** True when `generatorId` has a bespoke curated subsurface profile (prototype-key & case safe). */
export function hasCuratedSubsurfaceProfile(generatorId: string | null | undefined): boolean {
  if (typeof generatorId !== 'string') return false;
  const lower = generatorId.trim().toLowerCase();
  return lower.length > 0 && hasByLineage(GENERATOR_SUBSURFACE_PROFILES, lower);
}

/**
 * Resolves the curated `GeneratorSubsurfaceProfile` for `generatorId`, returning a deterministic
 * neutral fallback for unknown/future `27+` generator ids and rejecting prototype keys.
 */
export function resolveSubsurfaceProfile(
  generatorId: string | null | undefined,
): GeneratorSubsurfaceProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_SUBSURFACE_PROFILE;
  const trimmed = generatorId.trim();
  if (trimmed.length === 0) return NEUTRAL_SUBSURFACE_PROFILE;
  const lower = trimmed.toLowerCase();
  const found = resolveByLineage(GENERATOR_SUBSURFACE_PROFILES, lower, 'generatorId');
  if (found !== undefined) return found;
  return Object.freeze({
    ...NEUTRAL_SUBSURFACE_PROFILE,
    generatorId: trimmed,
  });
}

/**
 * Resolves the active `GeneratorSubsurfaceProfile` for a `RingSpec`, automatically mapping
 * closed O'Neill cylinders with omitted `generator` (`ends === 'caps'`, `bands >= 2` ->
 * `'oneill-banded-v1'`, else `'oneill-habitat-v1'`) to match `resolveNonDefaultGenerator`.
 */
export function resolveSubsurfaceProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorSubsurfaceProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_SUBSURFACE_PROFILE;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit.length > 0) {
    return resolveSubsurfaceProfile(explicit);
  }
  if (spec.ends === 'caps') {
    return resolveVolumeOptionBBandPairs(spec) > 0
      ? GENERATOR_SUBSURFACE_PROFILES['oneill-banded-v1']
      : GENERATOR_SUBSURFACE_PROFILES['oneill-habitat-v1'];
  }
  return NEUTRAL_SUBSURFACE_PROFILE;
}
