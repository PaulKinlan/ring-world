// Internal barrel export for `packages/render/src/models/material/` (`render-model-weathering`).
export {
  MODEL_MASK,
  MODEL_MASK_BYTES,
  MODEL_MAX_MATERIALS,
  packModelMaskWord,
  unpackModelMaskWord,
  writeModelMaskBytes,
} from './_contract-mirror.ts';
export {
  DEFAULT_MODEL_MATERIAL_BIND_GROUP,
  MODEL_MATERIAL_WGSL,
  modelMaterialWgsl,
} from './material.wgsl.ts';
export {
  createModelMaterialBindGroup,
  createModelMaterialBindGroupLayout,
  MODEL_MATERIAL_BIND_GROUP_ENTRIES,
  MODEL_MATERIAL_UNIFORMS_BYTES,
  MODEL_MATERIAL_UNIFORMS_WORDS,
  type ModelMaterialUniformInput,
  writeModelMaterialUniforms,
} from './uniforms.ts';
export {
  type AccumulationKind,
  accumulation,
  CULTURE_SLOT_PBR,
  type CulturePalette,
  type CultureSlotPbr,
  culturePalette,
  cultureSeedUnit,
  evaluateModelSurfaceCpu,
  type ModelSurfaceCpuInput,
  type ModelSurfaceResult,
  type ProvinceAccumulationPreset,
  provinceAccumulationPreset,
  type SurfaceAccumulation,
  WEATHER_PATINA_COLOR,
  WEATHER_RUST_COLOR,
  WEATHER_STAIN_COLOR,
  type WeatherAmounts,
  weatherAmount,
} from './weathering.ts';
