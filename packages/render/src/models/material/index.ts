// Colour-free model material (render-model-weathering, #1103).
export { MODEL_MATERIAL_HELPERS_WGSL, modelMaterialWgsl } from './material.wgsl.ts';
export {
  MODEL_MATERIAL_ALIASES,
  modelMaterialRolesWord,
  type ResolvedMaterialName,
  resetModelMaterialNameReports,
  resolveModelMaterialName,
  writeModelMaterialRoles,
} from './names.ts';
export {
  culturePalette,
  hsvToLinear,
  MODEL_MATERIAL_SLOTS,
  MODEL_MAX_MATERIALS,
  MODEL_SLOT_FINISH,
  type ModelMaterialSlot,
  type SlotFinish,
} from './palette.ts';
export {
  accumulation,
  COVER_KIND,
  type CoverKind,
  coverRampFor,
  type ModelProvinceLook,
  modelProvinceLook,
} from './province.ts';
export {
  createModelMaterialBindGroupLayout,
  EDGE_WEAR_PRISTINE,
  MODEL_MATERIAL_UNIFORM_BYTES,
  MODEL_MATERIAL_UNIFORM_FLOATS,
  type ModelMaterialParams,
  modelMaterialBindGroupLayoutDescriptor,
  writeModelMaterialUniforms,
} from './uniforms.ts';
export { type WeatherStages, weatherAmount, weatherStages } from './weathering.ts';
