// Public entrypoint for `@arcward/worldgen` notable features (`docs/tasks/worldgen-notable-features.md`).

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
