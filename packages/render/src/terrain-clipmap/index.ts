export {
  CLIPMAP_BAKE_PARAMS_BYTES,
  CLIPMAP_BAKE_PARAMS_FLOATS,
  ClipmapBaker,
  type ClipmapBakeWorldConfig,
  evalClipmapTerrainCpu,
  packClipmapBakeParams,
  TERRAIN_CLIPMAP_BAKER_WGSL,
} from './baker.ts';
export {
  CLIPMAP_SAMPLE_INFO_BYTES,
  type ClipmapStats,
  type ClipmapUpdateSummary,
  packClipmapSampleInfo,
  TERRAIN_CLIPMAP_SAMPLE_WGSL,
  TerrainMaterialClipmap,
  type TerrainMaterialClipmapOptions,
} from './clipmap.ts';
export {
  CLIPMAP_BLOCK_TEXELS,
  CLIPMAP_FADE_END,
  CLIPMAP_FADE_START,
  CLIPMAP_HIGH_SIZE,
  CLIPMAP_LEVEL_COUNT,
  CLIPMAP_LOW_SIZE,
  CLIPMAP_TEXEL_METRES,
  type ClipmapDirtyBlock,
  type ClipmapLevelInfo,
  type ClipmapLevelSelection,
  type ClipmapLevelSlots,
  type ClipmapPlannerState,
  type ClipmapTier,
  type ClipmapUpdatePlan,
  clipmapSizeForTier,
  computeToroidalUvCpu,
  createClipmapPlannerState,
  DEFAULT_MAX_BLOCKS_PER_FRAME,
  MAX_CLIPMAP_BATCH_BLOCKS,
  planClipmapUpdate,
  resetClipmapPlannerState,
  selectClipmapLevelCpu,
  summarizeClipmapLevels,
  wrapToroidalIndex,
} from './layout.ts';
export {
  TerrainClipmapAdapter,
  type TerrainClipmapAdapterStats,
} from './terrain-bridge.ts';
export {
  type TerrainClipmapInitDeps,
  type TerrainClipmapResolveBucketsArgs,
} from './terrain-pipelines.ts';
export { TerrainClipmapPlanner } from './terrain-planner.ts';
export {
  buildAnalyticalSurfaceMaterialWgsl,
  buildTerrainClipmapBakerWgsl,
  buildTerrainClipmapShaderWgsl,
} from './terrain-shader.ts';
