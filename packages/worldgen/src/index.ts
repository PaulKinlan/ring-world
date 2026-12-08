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
  applyCellDelta,
  buildFoodWeb,
  type CreateEcologyGridOptions,
  commitEcologyStep,
  computeEcologyLayout,
  createEcologyGrid,
  createSeasonForcing,
  decodeEcologyStateInto,
  deriveSeasonCycle,
  ECOLOGY_CODEC_MAGIC,
  ECOLOGY_CODEC_VERSION,
  ECOLOGY_DEFAULT_MAX_CELLS,
  ECOLOGY_DEFAULT_STEP_GAME_S,
  ECOLOGY_DEFAULT_WARMUP_STEPS,
  ECOLOGY_FLAG,
  ECOLOGY_MAX_SPECIES,
  ECOLOGY_MIN_COLS,
  ECOLOGY_MIN_ROWS,
  ECOLOGY_Q_MAX,
  ECOLOGY_ROLE_ID,
  type EcologyFoodWeb,
  type EcologyGrid,
  type EcologyGridLayout,
  type EcologyLayoutOptions,
  type EcologySpeciesEntry,
  type EcologyStepConfig,
  type EcologyTreeOfLife,
  type EcologyTreeSpecies,
  ecologyCellIndex,
  encodeEcologyState,
  evalSeasonForcing,
  type FoodWebLink,
  HABITAT_ID,
  type SampleEcologyOptions,
  type SeasonCycle,
  type SeasonForcing,
  sampleEcologyInto,
  setCellDamage,
  stepEcologyCols,
  stepEcologyGrid,
  totalSpeciesMass,
} from './ecology/index.ts';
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
