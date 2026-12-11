// Planted groves (idea G6 seed carrying, design 56, task `worldgen-planted-groves`, #4939).
export {
  GROVE_FULL_S,
  GROVE_MATURE_S,
  GROVE_MAX_RADIUS_M,
  GROVE_PATCH_RADIUS_M,
  GROVE_SAPLING_S,
  GROVE_THRIVE_MIN_SCORE,
  groveExtent,
  grovePlantGrowth,
} from './extent.ts';
export { groveFit } from './fit.ts';
export { groveLineage, groveLineages } from './lineage.ts';
export {
  applyGrovesToOverview,
  GROVE_OVERVIEW_MARK_BLEND,
  GROVE_OVERVIEW_MIN_COVER,
  type GroveOverviewOptions,
  type GroveOverviewPatch,
  groveOverviewPatches,
  undoGroveOverviewPatches,
} from './overview.ts';
export { GROVE_TILE_CAP, grovePlants, plantingFit, withGrovePlants } from './plants.ts';
export {
  type GroveExtent,
  type GroveFit,
  type GroveLimitingFactor,
  type GroveLineage,
  type GrovePos,
  type GroveStage,
  type Planting,
  SEED_CARRYING_FLAG,
} from './types.ts';
