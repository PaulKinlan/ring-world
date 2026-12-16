import { DEFAULT_WORLD_GENERATOR } from '@arcward/core';
import { hasByLineage, lineageKeys, resolveByLineage } from '@arcward/worldgen';
import { GENERATOR_TOUR_PROFILES_PART1 } from './profiles-part1.ts';
import { GENERATOR_TOUR_PROFILES_PART2 } from './profiles-part2.ts';
import type { ScenicGeneratorTourProfile } from './types.ts';

/** Formats a generator slug into a human-readable display name for tour titles. */
export function formatGeneratorDisplayName(generatorId: string): string {
  const cleaned = generatorId
    .replace(/-v\d+$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
  if (!cleaned) return 'Open Ring';
  return cleaned
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

/** Builds curated generator profile registry & lookup helpers with caller-supplied additional entries. */
export function createScenicProfileRegistry(
  extraProfiles: Readonly<Record<string, ScenicGeneratorTourProfile>>,
) {
  const profiles: Readonly<Record<string, ScenicGeneratorTourProfile>> = {
    ...GENERATOR_TOUR_PROFILES_PART1,
    ...extraProfiles,
    ...GENERATOR_TOUR_PROFILES_PART2,
  };

  const curatedGenerators: readonly string[] = Object.freeze(lineageKeys(profiles));

  const hasCuratedScenicGeneratorProfile = (generatorId?: string): boolean => {
    const normalized =
      typeof generatorId === 'string' && generatorId.trim().length > 0
        ? generatorId.trim().toLowerCase()
        : DEFAULT_WORLD_GENERATOR;
    return hasByLineage(profiles, normalized);
  };

  const getScenicGeneratorProfile = (generatorId?: string): ScenicGeneratorTourProfile => {
    const normalized =
      typeof generatorId === 'string' && generatorId.trim().length > 0
        ? generatorId.trim().toLowerCase()
        : DEFAULT_WORLD_GENERATOR;
    const known = resolveByLineage(profiles, normalized, 'generatorId');
    if (known) return known;

    const displayName = formatGeneratorDisplayName(normalized);
    const base = profiles['ring-v1'] as ScenicGeneratorTourProfile;
    return {
      generatorId: normalized,
      title: `${displayName} Scenic Flyover`,
      stops: [
        { ...base.stops[0], subtitle: `Low flight across ${displayName} shoreline topography` },
        { ...base.stops[1], subtitle: `Cresting high ridges across ${displayName}` },
        { ...base.stops[2], subtitle: `Sweeping across sculpted valleys of ${displayName}` },
        { ...base.stops[3], subtitle: `Framing ${displayName} beneath the sunlit overhead arch` },
        { ...base.stops[4], subtitle: `High-altitude panorama across ${displayName} terrain` },
      ],
    };
  };

  return {
    curatedGenerators,
    hasCuratedScenicGeneratorProfile,
    getScenicGeneratorProfile,
  };
}
