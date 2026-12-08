// Public entrypoint for `@arcward/worldgen` notable features (`docs/tasks/worldgen-notable-features.md`).
export {
  EXPLORE_BUDGETS,
  FEATURE_KIND_IDS,
  type Feature,
  type FeatureKind,
  type GenSectorFeaturesJob,
  type SectorFeatures,
  type SectorFeaturesResult,
} from './contract.ts';
export { sectorBoundsFor, sectorFeatures } from './sector.ts';
export { featuresNear } from './walking.ts';
