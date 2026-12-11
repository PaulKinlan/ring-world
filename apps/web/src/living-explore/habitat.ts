// Pure 26-generator biome parity & defaulted O'Neill Option B 3L+3W classifier
// for `?flags=living-explore` (Living Explore v8, zero DOM dependencies).
import type { RingSpec } from '@arcward/core';
import { inheritEntry } from '@arcward/worldgen';
import type { SpectacleThemeId } from './compose.ts';

export interface LivingExploreGeneratorProfile {
  readonly generatorId: string;
  readonly biomeLabel: string;
  readonly recommendedTheme: SpectacleThemeId;
}

export interface LivingExploreHabitatSummary {
  readonly generatorId: string;
  readonly biomeLabel: string;
  readonly isOptionB: boolean;
  readonly optionBPairs: number;
  readonly recommendedTheme: SpectacleThemeId;
  readonly summaryLabel: string;
}

const ONEILL_HABITAT_LIVING_PROFILE: Omit<LivingExploreGeneratorProfile, 'generatorId'> = {
  biomeLabel: "O'Neill Cylinder",
  recommendedTheme: 'oneill-solar-optics',
};

export const LIVING_EXPLORE_GENERATOR_PROFILES: Readonly<
  Record<string, Omit<LivingExploreGeneratorProfile, 'generatorId'>>
> = {
  'ring-v1': { biomeLabel: 'Temperate Ringworld', recommendedTheme: 'all-living' },
  'oneill-habitat-v1': ONEILL_HABITAT_LIVING_PROFILE,
  'topopolis-v1': inheritEntry(ONEILL_HABITAT_LIVING_PROFILE, {
    biomeLabel: 'Topopolis',
  }),
  'oneill-banded-v1': {
    biomeLabel: "O'Neill Banded 3L+3W",
    recommendedTheme: 'oneill-solar-optics',
  },
  'archipelago-v1': { biomeLabel: 'Island Archipelago', recommendedTheme: 'ocean-coastal-life' },
  'canyon-rift-v1': { biomeLabel: 'Rift Canyonlands', recommendedTheme: 'alpine-glacial-volcanic' },
  'alpine-fjord-v1': { biomeLabel: 'Alpine Fjords', recommendedTheme: 'alpine-glacial-volcanic' },
  'terraced-garden-v1': {
    biomeLabel: 'Terraced Gardens',
    recommendedTheme: 'coral-lagoon-woodland',
  },
  'volcanic-caldera-v1': {
    biomeLabel: 'Volcanic Calderas',
    recommendedTheme: 'alpine-glacial-volcanic',
  },
  'coral-atoll-v1': { biomeLabel: 'Coral Atolls', recommendedTheme: 'coral-lagoon-woodland' },
  'desert-dunes-v1': { biomeLabel: 'Erg Dune Seas', recommendedTheme: 'alpine-glacial-volcanic' },
  'glacial-icecap-v1': {
    biomeLabel: 'Glacial Icecap',
    recommendedTheme: 'alpine-glacial-volcanic',
  },
  'karst-towers-v1': { biomeLabel: 'Karst Towers', recommendedTheme: 'coral-lagoon-woodland' },
  'braided-delta-v1': { biomeLabel: 'Braided Deltas', recommendedTheme: 'coral-lagoon-woodland' },
  'fist-of-god-v1': {
    biomeLabel: 'Fist-of-God Massif',
    recommendedTheme: 'orbital-rim-megastructures',
  },
  'mesa-buttes-v1': { biomeLabel: 'Mesa & Buttes', recommendedTheme: 'alpine-glacial-volcanic' },
  'basalt-columns-v1': { biomeLabel: 'Basalt Columns', recommendedTheme: 'ocean-coastal-life' },
  'salt-flats-v1': { biomeLabel: 'Salar Salt Flats', recommendedTheme: 'alpine-glacial-volcanic' },
  'cloud-forest-v1': {
    biomeLabel: 'Tepui Cloud Forest',
    recommendedTheme: 'coral-lagoon-woodland',
  },
  'badlands-hoodoos-v1': {
    biomeLabel: 'Painted Badlands',
    recommendedTheme: 'alpine-glacial-volcanic',
  },
  'glacial-lagoons-v1': {
    biomeLabel: 'Proglacial Lagoons',
    recommendedTheme: 'ocean-coastal-life',
  },
  'sea-stacks-v1': { biomeLabel: 'Sea-Stack Coast', recommendedTheme: 'ocean-coastal-life' },
  'limestone-cenotes-v1': {
    biomeLabel: 'Limestone Cenotes',
    recommendedTheme: 'coral-lagoon-woodland',
  },
  'mangrove-deltas-v1': {
    biomeLabel: 'Tidal Mangrove Deltas',
    recommendedTheme: 'coral-lagoon-woodland',
  },
  'obsidian-steppes-v1': {
    biomeLabel: 'Obsidian Steppes',
    recommendedTheme: 'alpine-glacial-volcanic',
  },
  'bioluminescent-fjords-v1': {
    biomeLabel: 'Bioluminescent Fjords',
    recommendedTheme: 'aurora-night-sky',
  },
  'redwood-calderas-v1': {
    biomeLabel: 'Redwood Mist Calderas',
    recommendedTheme: 'coral-lagoon-woodland',
  },
};

function humanizeGeneratorId(id: string): string {
  return id
    .replace(/-v\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean)
    .map((part) =>
      part.toLowerCase() === 'oneill'
        ? "O'Neill"
        : `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`,
    )
    .join(' ');
}

/** Lists all 26 curated generator IDs in Living Explore's habitat profile table. */
export function listLivingExploreGeneratorIds(): readonly string[] {
  return Object.keys(LIVING_EXPLORE_GENERATOR_PROFILES);
}

/** Prototype-key-safe check for whether a world generator ID has a curated Living Explore profile. */
export function hasCuratedLivingExploreGenerator(id: string | null | undefined): boolean {
  if (typeof id !== 'string') return false;
  const clean = id.trim().toLowerCase();
  return clean.length > 0 && Object.hasOwn(LIVING_EXPLORE_GENERATOR_PROFILES, clean);
}

/**
 * Normalizes O'Neill Option B pair count (`even 6 -> 3`, `odd 3 -> 3`, AND defaulted/omitted
 * `bands` on `ends === 'caps'` + `oneill-banded-v1 -> 3`; explicit `bands < 2` Option A and
 * open `ends !== 'caps'` Ringworlds -> `0`).
 */
export function resolveLivingExploreOptionBPairs(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): number {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec) || spec.ends !== 'caps') return 0;
  if (typeof spec.bands === 'number' && Number.isFinite(spec.bands)) {
    const rawBands = Math.floor(spec.bands);
    if (rawBands < 2) return 0;
    const pairs = rawBands % 2 === 0 ? Math.floor(rawBands / 2) : rawBands;
    return Math.max(1, Math.min(8, pairs));
  }
  const gen = typeof spec.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/** Classifies habitat geometry & generator biome for any built-in (`>= 24`) or future (`27+`) slug. */
export function classifyLivingExploreHabitat(
  spec: (Pick<RingSpec, 'ends' | 'bands'> & { readonly generator?: string }) | null | undefined,
): LivingExploreHabitatSummary {
  const safeSpec = spec && typeof spec === 'object' && !Array.isArray(spec) ? spec : undefined;
  const optionBPairs = resolveLivingExploreOptionBPairs(safeSpec);
  const isOptionB = optionBPairs > 0;
  const rawGen = typeof safeSpec?.generator === 'string' ? safeSpec.generator.trim() : '';
  const generatorId =
    rawGen ||
    (safeSpec?.ends === 'caps'
      ? isOptionB
        ? 'oneill-banded-v1'
        : 'oneill-habitat-v1'
      : 'ring-v1');
  const lookupKey = generatorId.toLowerCase();
  const curated = Object.hasOwn(LIVING_EXPLORE_GENERATOR_PROFILES, lookupKey)
    ? (LIVING_EXPLORE_GENERATOR_PROFILES[lookupKey] as Omit<
        LivingExploreGeneratorProfile,
        'generatorId'
      >)
    : null;
  const biomeLabel = curated?.biomeLabel ?? (humanizeGeneratorId(generatorId) || 'Ring Habitat');
  const recommendedTheme: SpectacleThemeId =
    curated?.recommendedTheme ?? (isOptionB ? 'oneill-solar-optics' : 'all-living');
  const geometryTag = isOptionB
    ? `${optionBPairs}L+${optionBPairs}W`
    : safeSpec?.ends === 'caps'
      ? 'Full-Hull'
      : 'Open Ring';
  return {
    generatorId: curated ? lookupKey : generatorId,
    biomeLabel,
    isOptionB,
    optionBPairs,
    recommendedTheme,
    summaryLabel: `${biomeLabel} · ${geometryTag}`,
  };
}
