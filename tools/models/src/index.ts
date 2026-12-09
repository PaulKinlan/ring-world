// @arcward/tool-models. Each task adds its own exports here.

// tools-model-import-cli: import, manifest builder, and check CLI.
export { type ParsedCliArgs, parseModelsCliArgs, runModelsCli } from './cli.ts';
// tools-model-glb: the runtime .glb subset.
export {
  decodeModelGlb,
  type EncodeModelOptions,
  encodeModelGlb,
  GlbFormatError,
} from './glb/glb.ts';
export { bakeMasks } from './glb/masks.ts';
export { octDecode, octEncode } from './glb/octahedral.ts';
// tools-model-lod: levels of detail.
export {
  buildLods,
  type ModelLods,
  type Relaxation,
  type SimplifyResult,
  simplifyMesh,
  simplifyMeshDetailed,
} from './lod/index.ts';
export {
  buildManifestFromDir,
  type CheckModelsResult,
  checkModelsDir,
  DEFAULT_LOD_DISTANCES_M,
  DEFAULT_MODEL_PIPELINE_OPS,
  formatSourceMd,
  type ImportModelOptions,
  type ImportModelResult,
  importModel,
  isModelKind,
  loadGeneratorMesh,
  type ModelPipelineOps,
  type ParsedSourceMd,
  packSharedLods,
  parseSourceMd,
  sha256Prefix8,
} from './manifest.ts';
