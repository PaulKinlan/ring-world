// @arcward/worldgen: The pure world function: heights, materials, tiles, the overview, ground queries, and the worldgen worker.
// Public entry point. Other packages may import only from here.

export {
  BASE_RAIN_MM,
  type ClimateSample,
  climateAt,
  climateInto,
  createClimateSample,
  LAPSE_C_PER_M,
  MAX_RAIN_MM,
  MIN_RAIN_MM,
  type RingClimate,
  ringClimate,
} from './climate/climate.ts';
export {
  BUILDER_HEIGHT_SCALE_M,
  createProvinceBlend,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  type MaterialIds,
  PROVINCE_BLEND_WIDTH,
  PROVINCE_U_CELLS,
  type ProvinceBlend,
  type ProvinceStyleEntry,
  provinceBlendAt,
  type RingContext,
  ringContext,
  SEA_LEVEL_M,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from './context/ring-context.ts';
export {
  featuresNear,
  type SectorBounds,
  sectorBoundsFor,
  sectorFeatures,
} from './features/index.ts';
export {
  PLANT_CELL_AREA_M2,
  PLANT_CELL_SIZE_M,
  PLANT_CELLS_PER_TILE,
  PLANT_TILE_CAP,
  PLANT_TILE_EDGE_M,
  plantCover,
  speciesDensity,
} from './life/placement/density.ts';
export { placePlants } from './life/placement/place.ts';
export { growTree } from './life/shapes/grow.ts';
export {
  type AssemblageMember,
  type Biosphere,
  type ClimateAffinity,
  DRIFTER_STRANGENESS_THRESHOLD,
  type DuskResponse,
  deriveLineage,
  deriveSpecies,
  type EcologicalRole,
  type FloraBodyPlan,
  type Gait,
  generateBiosphere,
  generateTreeOfLife,
  gravityHeightScale,
  type Habitat,
  type KingdomId,
  type Lineage,
  MAX_LINEAGES,
  MIN_LINEAGES,
  type ProvinceAssemblage,
  provinceAssemblage,
  type Species,
  type SurfaceKind,
  type SurvivalHooks,
  type Symmetry,
  TREE_OF_LIFE_FLAG,
  type TreeOfLife,
  type TreeOfLifeOptions,
} from './life/tree-of-life/index.ts';
export {
  addNetworkToOverview,
  addPackedNetworkToOverview,
  applyInlandWater,
  createOverviewInlandWater,
  createOverviewInlandWaterForSpec,
  OVERVIEW_WATER_COVER,
  type OverviewInlandWater,
  overviewProvinceAt,
  overviewProvinceCount,
  overviewProvinceOrder,
  overviewStartColumn,
} from './overview/inland-water.ts';
export {
  generateOverview,
  overviewSize,
  overviewTexelCoords,
  splitOverviewRows,
} from './overview/overview.ts';
export {
  type ApplyOverviewPlantsOptions,
  applyOverviewPlants,
  buildOverviewPlantPalette,
  createOverviewPlantSample,
  OVERVIEW_GROUNDCOVER_CANOPY_GAIN,
  OVERVIEW_PLANT_ALT_END_M,
  OVERVIEW_PLANT_ALT_START_M,
  OVERVIEW_PLANT_HALF_SAT,
  OVERVIEW_PLANT_MAX_BLEND,
  OVERVIEW_PLANT_SHORE_HEIGHT_M,
  OVERVIEW_PLANT_SHORE_MIN,
  OVERVIEW_PLANTS_FLAG,
  OVERVIEW_TREE_BARK_WEIGHT,
  OVERVIEW_TREE_CANOPY_GAIN,
  type OverviewPlantBlendOptions,
  type OverviewPlantPalette,
  type OverviewPlantPaletteOptions,
  type OverviewPlantSample,
  sampleOverviewPlantColorInto,
} from './overview/plants/index.ts';
export { groundFor } from './terrain/ground.ts';
export {
  baseHeightAt,
  classifyMaterial,
  heightAt,
  materialAt,
  octavesForLevel,
  omittedOctaveBound,
  sampleCoarse,
} from './terrain/layers.ts';
export { type RaycastHit, raycastGround } from './terrain/raycast.ts';
export { generateTile } from './terrain/tile.ts';
export * from './volume/index.ts';
export { createWater } from './water/index.ts';
export { unpackNetwork } from './water/network/pack.ts';
export {
  discoverJobHandlers,
  type JobModule,
  registerJobHandlers,
  startWorldgenWorker,
  type WorldgenJobHandler,
  type WorldgenWorkerHandle,
} from './worker.ts';
