// Curated 26-generator sky-arch overview metadata & O'Neill Option B 3L+3W window-texel helpers
// for `@arcward/worldgen/overview` (design 03, design 04, design 36).
// Pure leaf module importing ONLY `@arcward/core` (zero circular imports).
import {
  DEFAULT_WORLD_GENERATOR,
  floorMod,
  type RingSpec,
  type WorldGeneratorId,
} from '@arcward/core';
import { hasByLineage, lineageKeys, resolveByLineage } from '../generators/lineage.ts';

/** Classic Island Three alternating land/window pair count (`6` strips = `3` land + `3` window). */
export const DEFAULT_OVERVIEW_OPTION_B_BAND_PAIRS = 3;

/** Maximum alternating O'Neill Option B land/window pair count honored by overview profiles. */
export const MAX_OVERVIEW_OPTION_B_PAIRS = 12;

/**
 * Curated sky-arch overview metadata for a world generator.
 * Descriptive / overlay-tuning metadata only — canonical `'ring-v1'` `generateOverview` &
 * `overview-kernel.wasm` output stay 100% bit-exact with `golden/1-dev/overview.json`.
 */
export interface GeneratorOverviewProfile {
  /** World generator id (matches registered built-ins, or custom `27+` id on fallback). */
  readonly generatorId: string;
  /** Short sky-arch atlas title for overview/minimap HUD readouts. */
  readonly archTitle: string;
  /** Dominant visual surface tone across the overhead arch. */
  readonly dominantPaletteLabel: string;
  /** True when the sky-arch overview contains transparent Option B structural window strips. */
  readonly hasTransparentWindowStrips: boolean;
  /** Relative inland-water prominence scale in `[0, 1.5]` (`1.0` = canonical `'ring-v1'`). */
  readonly inlandWaterVisibilityScale: number;
  /** Relative plant-canopy overlay prominence scale in `[0, 1.5]` (`1.0` = canonical `'ring-v1'`). */
  readonly canopyOverlayScale: number;
}

const NEUTRAL_OVERVIEW_PROFILE: GeneratorOverviewProfile = Object.freeze({
  generatorId: DEFAULT_WORLD_GENERATOR,
  archTitle: 'Continental Ring Arch',
  dominantPaletteLabel: 'Emerald Continents & Deep Azure Seas',
  hasTransparentWindowStrips: false,
  inlandWaterVisibilityScale: 1.0,
  canopyOverlayScale: 1.0,
});

function profile(
  generatorId: WorldGeneratorId,
  archTitle: string,
  dominantPaletteLabel: string,
  hasTransparentWindowStrips: boolean,
  inlandWaterVisibilityScale: number,
  canopyOverlayScale: number,
): GeneratorOverviewProfile {
  return Object.freeze({
    generatorId,
    archTitle,
    dominantPaletteLabel,
    hasTransparentWindowStrips,
    inlandWaterVisibilityScale,
    canopyOverlayScale,
  });
}

/** Curated overview metadata profiles for all 26 built-in world generators. */
export const GENERATOR_OVERVIEW_PROFILES: Readonly<
  Record<WorldGeneratorId, GeneratorOverviewProfile>
> = Object.freeze({
  'ring-v1': NEUTRAL_OVERVIEW_PROFILE,
  'oneill-habitat-v1': profile(
    'oneill-habitat-v1',
    'Continuous Pastoral Cylinder',
    'Meadow Greens & Axial River Ribbons',
    false,
    0.85,
    1.15,
  ),
  'topopolis-v1': profile(
    'topopolis-v1',
    'Continuous Pastoral Cylinder',
    'Meadow Greens & Axial River Ribbons',
    false,
    0.85,
    1.15,
  ),
  'oneill-banded-v1': profile(
    'oneill-banded-v1',
    'Banded Island Three (3L+3W)',
    'Alternating Valley Greens & Starlit Glazing Bays',
    true,
    0.75,
    1.05,
  ),
  'archipelago-v1': profile(
    'archipelago-v1',
    'Pelagic Island Chain',
    'Turquoise Shallows & Volcanic Emerald Chains',
    false,
    0.55,
    0.9,
  ),
  'canyon-rift-v1': profile(
    'canyon-rift-v1',
    'Grand Tectonic Rift',
    'Terracotta Plateaus & Deep Shadowed Chasms',
    false,
    0.9,
    0.45,
  ),
  'alpine-fjord-v1': profile(
    'alpine-fjord-v1',
    'Glaciated Fjord Cordilleras',
    'Snow-Capped Ridges & Steel-Blue Sound Arms',
    false,
    1.1,
    0.75,
  ),
  'terraced-garden-v1': profile(
    'terraced-garden-v1',
    'Builder Stepped Gardens',
    'Irrigated Contour Terraces & Limestone Aqueducts',
    false,
    1.2,
    1.25,
  ),
  'volcanic-caldera-v1': profile(
    'volcanic-caldera-v1',
    'Ring-of-Fire Calderas',
    'Charcoal Basalt Rings & Crater Lakes',
    false,
    0.7,
    0.35,
  ),
  'coral-atoll-v1': profile(
    'coral-atoll-v1',
    'Atoll Lagoon Belt',
    'Cyan Reef Rings & Ivory Sand Cays',
    false,
    0.4,
    0.65,
  ),
  'desert-dunes-v1': profile(
    'desert-dunes-v1',
    'Endless Erg & Dune Seas',
    'Ochre Star Dunes & Oasis Depressions',
    false,
    0.25,
    0.2,
  ),
  'glacial-icecap-v1': profile(
    'glacial-icecap-v1',
    'Cryo-Sheet Icecap',
    'Glacial White Sheets & Crevasse Blue',
    false,
    0.45,
    0.1,
  ),
  'fist-of-god-v1': profile(
    'fist-of-god-v1',
    'Impact-Spire Megastructure',
    'Radial Impact Moats & Stratospheric Snow Spires',
    false,
    0.85,
    0.5,
  ),
  'karst-towers-v1': profile(
    'karst-towers-v1',
    'Limestone Karst Pinnacles',
    'Jade Valley Floors & Misty Tower Clusters',
    false,
    1.15,
    1.15,
  ),
  'braided-delta-v1': profile(
    'braided-delta-v1',
    'Great Braided Alluvial Plain',
    'Silver Interlaced Channels & Silt Islands',
    false,
    1.45,
    1.0,
  ),
  'mesa-buttes-v1': profile(
    'mesa-buttes-v1',
    'Redrock Mesa Tablelands',
    'Sun-Baked Amber Caprock & Arid Basins',
    false,
    0.35,
    0.3,
  ),
  'basalt-columns-v1': profile(
    'basalt-columns-v1',
    'Columnar Flood-Basalt Coast',
    'Slate Hexagonal Cliffs & Emerald Headlands',
    false,
    0.65,
    0.7,
  ),
  'salt-flats-v1': profile(
    'salt-flats-v1',
    'Mirror Playa Salt Basin',
    'Alabaster Brine Crusts & Sky-Mirror Pools',
    false,
    0.8,
    0.15,
  ),
  'cloud-forest-v1': profile(
    'cloud-forest-v1',
    'Montane Cloud-Forest Spine',
    'Deep Viridian Canopies & Mist-Cloaked Ridges',
    false,
    1.15,
    1.45,
  ),
  'badlands-hoodoos-v1': profile(
    'badlands-hoodoos-v1',
    'Painted Badlands Labyrinth',
    'Banded Ochre Spires & Striated Gullies',
    false,
    0.3,
    0.25,
  ),
  'glacial-lagoons-v1': profile(
    'glacial-lagoons-v1',
    'Outwash Glacial Lagoons',
    'Obsidian Sandbars & Milky Turquoise Meltwater',
    false,
    1.3,
    0.4,
  ),
  'sea-stacks-v1': profile(
    'sea-stacks-v1',
    'Storm-Carved Sea Stacks',
    'Foaming Surf Shoals & Turf-Capped Monoliths',
    false,
    0.5,
    0.65,
  ),
  'limestone-cenotes-v1': profile(
    'limestone-cenotes-v1',
    'Jungle Cenote Shelf',
    'Sapphire Sinkhole Wells & Dense Canopy Flats',
    false,
    1.25,
    1.35,
  ),
  'mangrove-deltas-v1': profile(
    'mangrove-deltas-v1',
    'Tidal Mangrove Archipelago',
    'Olive Tidal Canopies & Winding Brackish Estuaries',
    false,
    1.4,
    1.3,
  ),
  'obsidian-steppes-v1': profile(
    'obsidian-steppes-v1',
    'Vitreous Obsidian Steppes',
    'Glossy Volcanic Glass Plains & Ash Ridges',
    false,
    0.35,
    0.2,
  ),
  'bioluminescent-fjords-v1': profile(
    'bioluminescent-fjords-v1',
    'Bioluminescent Sound Fjords',
    'Indigo Fjord Channels & Phosphorescent Shorelines',
    false,
    1.2,
    0.95,
  ),
  'redwood-calderas-v1': profile(
    'redwood-calderas-v1',
    'Ancient Redwood Calderas',
    'Russet Giant-Timber Bowls & Volcanic Crater Lakes',
    false,
    1.1,
    1.4,
  ),
});

/** Sorted list of all curated world generator ids with overview profiles (`26/26`). */
export const OVERVIEW_PROFILE_GENERATORS: readonly WorldGeneratorId[] = Object.freeze(
  lineageKeys(GENERATOR_OVERVIEW_PROFILES).sort() as WorldGeneratorId[],
);

/**
 * Resolves the active alternating Option B land/window pair count for a `RingSpec`:
 * - Returns `0` for open rings (`ends !== 'caps'`) or nullish specs.
 * - Even `bands >= 2` (canonical `ring-spec.ts`, e.g. `bands: 6`) -> `bands / 2` pairs (`3`).
 * - Odd `bands >= 3` (pair-count compatibility, e.g. `bands: 3`) -> `bands` pairs (clamped `<= 12`).
 * - `bands <= 1` or omitted: `3` pairs for `'oneill-banded-v1'`, `0` (Option A) otherwise.
 */
export function resolveOverviewOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  const isBandedGen =
    typeof spec.generator === 'string' &&
    spec.generator.trim().toLowerCase() === 'oneill-banded-v1';
  const raw = spec.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.floor(raw);
    if (n <= 1) return isBandedGen ? DEFAULT_OVERVIEW_OPTION_B_BAND_PAIRS : 0;
    const pairs = n % 2 === 0 ? n / 2 : n;
    return Math.min(MAX_OVERVIEW_OPTION_B_PAIRS, Math.max(1, pairs));
  }
  return isBandedGen ? DEFAULT_OVERVIEW_OPTION_B_BAND_PAIRS : 0;
}

/**
 * True when normalized Option B strip phase `phase` lies inside a transparent window strip
 * (`phase in [0.5, 1)`), optionally expanded by `marginPhase` on both edges.
 */
export function isOverviewPhaseInOptionBWindow(phase: number, marginPhase = 0): boolean {
  if (!Number.isFinite(phase)) return false;
  const p = floorMod(phase, 1);
  const m = Number.isFinite(marginPhase) && marginPhase > 0 ? Math.min(0.24, marginPhase) : 0;
  return p >= 0.5 - m || p < m;
}

/**
 * True when overview texel column `x` (centre `sNorm = (x + 0.5) / width`) falls inside an
 * O'Neill Option B transparent window strip (`phase in [0.5, 1)`), with optional texel margin.
 * Always returns `false` for open rings (`ends !== 'caps'`) and Option A cylinders.
 */
export function isOverviewTexelInOptionBWindow(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
  x: number,
  width: number,
  marginTexels = 0,
): boolean {
  const bandPairs = resolveOverviewOptionBBandPairs(spec);
  if (bandPairs <= 0) return false;
  if (!Number.isFinite(x) || !Number.isFinite(width) || width <= 0) return false;
  const rawNorm = (x + 0.5) / width;
  const sNorm = Number.isFinite(rawNorm)
    ? floorMod(rawNorm, 1)
    : floorMod(floorMod(x, width) + 0.5, width) / width;
  if (!Number.isFinite(sNorm)) return false;
  const phase = floorMod(sNorm * bandPairs, 1);
  const safeMargin = Number.isFinite(marginTexels) && marginTexels > 0 ? marginTexels : 0;
  const rawMarginPhase = (safeMargin / width) * bandPairs;
  const marginPhase = Number.isFinite(rawMarginPhase) ? rawMarginPhase : safeMargin > 0 ? 0.24 : 0;
  return isOverviewPhaseInOptionBWindow(phase, marginPhase);
}

/** True when `generatorId` has a bespoke curated overview profile (prototype-key & case safe). */
export function hasCuratedOverviewProfile(generatorId: string | null | undefined): boolean {
  if (typeof generatorId !== 'string') return false;
  const lower = generatorId.trim().toLowerCase();
  return lower.length > 0 && hasByLineage(GENERATOR_OVERVIEW_PROFILES, lower);
}

/**
 * Resolves the curated `GeneratorOverviewProfile` for `generatorId`, returning a deterministic
 * neutral fallback for unknown/future `27+` generator ids and rejecting prototype keys.
 */
export function resolveOverviewProfile(
  generatorId: string | null | undefined,
): GeneratorOverviewProfile {
  if (typeof generatorId !== 'string') return NEUTRAL_OVERVIEW_PROFILE;
  const trimmed = generatorId.trim();
  if (trimmed.length === 0) return NEUTRAL_OVERVIEW_PROFILE;
  const lower = trimmed.toLowerCase();
  const found = resolveByLineage(GENERATOR_OVERVIEW_PROFILES, lower, 'generatorId');
  if (found !== undefined) return found;
  return Object.freeze({
    ...NEUTRAL_OVERVIEW_PROFILE,
    generatorId: trimmed,
  });
}

/**
 * Resolves the active `GeneratorOverviewProfile` for a `RingSpec`, mirroring
 * `resolveNonDefaultGenerator` on closed O'Neill cylinders with omitted `generator`.
 */
export function resolveOverviewProfileForSpec(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): GeneratorOverviewProfile {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return NEUTRAL_OVERVIEW_PROFILE;
  const explicit = typeof spec.generator === 'string' ? spec.generator.trim() : '';
  if (explicit.length > 0) {
    return resolveOverviewProfile(explicit);
  }
  if (spec.ends === 'caps') {
    return resolveOverviewOptionBBandPairs(spec) > 0
      ? GENERATOR_OVERVIEW_PROFILES['oneill-banded-v1']
      : GENERATOR_OVERVIEW_PROFILES['oneill-habitat-v1'];
  }
  return NEUTRAL_OVERVIEW_PROFILE;
}
