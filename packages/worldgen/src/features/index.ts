// Public entrypoint for `@arcward/worldgen` notable features (`docs/tasks/worldgen-notable-features.md`).

export {
  experiencesWithinRadius,
  generateWorldExperienceDeck,
  hashWorldExperienceDeck,
  nearestWorldExperience,
} from './experiences/deck.ts';
export {
  type ExperienceCorridor,
  type ExperienceCorridorWaypoint,
  type ExperienceCultureLink,
  type ExperienceDielWindow,
  type ExperienceEcologyLink,
  type ExperienceHorizonCue,
  type ExperienceHorizonCueKind,
  type NearestWorldExperience,
  WORLD_EXPERIENCE_DEFAULT_MAX_RADIUS_M,
  WORLD_EXPERIENCE_DEFAULT_MIN_RADIUS_M,
  WORLD_EXPERIENCE_KINDS,
  WORLD_EXPERIENCE_MAX_COUNT,
  WORLD_EXPERIENCE_MIN_COUNT,
  WORLD_EXPERIENCE_MIN_SPACING_M,
  WORLD_EXPERIENCE_REGION_CELL_M,
  type WorldExperience,
  type WorldExperienceDeck,
  type WorldExperienceDeckOptions,
  type WorldExperienceKind,
} from './experiences/types.ts';
export {
  packSectorFeatures,
  SECTOR_FEATURES_HEADER_BYTES,
  SECTOR_FEATURES_PACK_MAGIC,
  SECTOR_FEATURES_PACK_VERSION,
  SECTOR_FEATURES_RECORD_BYTES,
  unpackSectorFeatures,
} from './pack.ts';
export {
  FEATURE_ONEILL_SEAM_MARGIN_PHASE,
  type GeneratorFeatureProfile,
  getGeneratorFeatureProfile,
  isFeatureInOneillOptionBWindow,
  isFeaturePosInOneillOptionBWindow,
  listGeneratorFeatureProfiles,
  resolveFeatureOptionBBandPairs,
  resolveFeatureProfileForSpec,
} from './profiles.ts';
export { type SectorBounds, sectorBoundsFor, sectorFeatures } from './sector.ts';
export { featuresNear } from './walking.ts';
