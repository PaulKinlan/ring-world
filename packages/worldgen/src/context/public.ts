// Public exports for packages/worldgen/src/context (#1495, #2049, #5673).
export {
  ALIEN_SURFACE_START_INDEX,
  deriveRingProvinceMutations,
  type RingProvinceMutation,
  SURFACE_LIBRARY_COUNT,
} from './province-mutations.ts';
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
} from './ring-context.ts';
export { worldgenRootSeed, worldgenSeedSalt } from './seed-lineage.ts';
