// Public entrypoint for `@arcward/worldgen` notable features (`docs/tasks/worldgen-notable-features.md`).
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
