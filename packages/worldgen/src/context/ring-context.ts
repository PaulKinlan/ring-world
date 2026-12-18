// RingContext: derived seeds, calibrated sea level, province table and noise layouts
// computed once per RingSpec so per-sample queries allocate nothing (plan section 7).
//
// Facade re-exporting all RingContext constants, types, builder helpers, and province query APIs
// from modular `ring-context-types`, `ring-context-builder`, and `ring-context-province` submodules.
export {
  evalBuilderRaw,
  evalBuilderRowTerms,
  provincePeriodSOf,
  ringContext,
} from './ring-context-builder.ts';
export {
  provinceBlendAt,
  sampleProvinceBatch,
  sampleProvinceInto,
} from './ring-context-province.ts';
export {
  BUILDER_HEIGHT_SCALE_M,
  createProvinceBlend,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  LOCAL_TILES_PER_CELL0,
  type MaterialIds,
  PROVINCE_BLEND_WIDTH,
  PROVINCE_U_CELLS,
  type ProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
  SEA_LEVEL_M,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from './ring-context-types.ts';
