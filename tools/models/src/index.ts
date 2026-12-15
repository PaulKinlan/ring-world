// @arcward/tool-models. Each task adds its own exports here.

// tools-model-import-cli: import, manifest builder, and check CLI.
export { type ParsedCliArgs, parseModelsCliArgs, runModelsCli } from './cli.ts';
export {
  type BuildFaunaGlbOptions,
  type BuiltFaunaGlbResult,
  buildFaunaGlb,
  DEFAULT_FAUNA_LOD_TRIANGLES,
  FAUNA_BODY_PLANS,
  FAUNA_MATERIAL_NAMES,
  FAUNA_MODELS_MANIFEST_VERSION,
  FAUNA_PART_ID,
  type FaunaBodyPlan,
  type FaunaImportNodeInput,
  type FaunaModelEntry,
  type FaunaModelsManifest,
  type FaunaSourceFacing,
  type ImportFaunaModelOptions,
  type ImportFaunaModelResult,
  importFaunaGlbBytes,
  importFaunaModelToDir,
  inferFaunaMaterialId,
  inferFaunaPartIdFromName,
  isFaunaBodyPlan,
  type ParsedFaunaCliArgs,
  parseFaunaImportCliArgs,
  parseStandardGlbNodes,
  runFaunaImportCli,
} from './fauna-import.ts';
// tools-model-glb: the runtime .glb subset.
export {
  decodeModelGlb,
  type EncodeModelOptions,
  encodeModelGlb,
  GlbFormatError,
} from './glb/glb.ts';
export { bakeMasks } from './glb/masks.ts';
export { octDecode, octEncode } from './glb/octahedral.ts';
export {
  DEFAULT_CREASE_ANGLE_DEG,
  hasAuthoredSmoothNormals,
  type WeldCreaseNormalsOptions,
  weldAndSmoothSourceMesh,
  weldMeshIfNeeded,
} from './glb/weld-normals.ts';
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
// explorer-suit (#5874): Wave 44-B sculpted articulated Explorer Suit & PBR relief recipe.
export {
  buildExplorerSuitRecipe,
  EXPLORER_SUIT_BONE,
  EXPLORER_SUIT_MATERIALS,
  EXPLORER_SUIT_MODEL_ID,
  type ExplorerSuitBoneId,
  type ExplorerSuitBuildResult,
  type PublishExplorerSuitOptions,
  type PublishExplorerSuitResult,
  publishExplorerSuitAssets,
} from './recipes/explorer-suit.ts';
export {
  EXPLORER_RELIEF_BC5_SIZE,
  EXPLORER_RELIEF_FALLBACK_SIZE,
  EXPLORER_RELIEF_PROMPT,
  EXPLORER_RELIEF_ROUGHNESS,
  EXPLORER_RELIEF_RUNTIME_SIZE,
  type ExplorerReliefRoughnessProfile,
  generateExplorerReliefPlate,
  type PackedExplorerRelief,
  packExplorerSuitRelief,
} from './recipes/explorer-suit-relief.ts';
// tools-model-sculpt (#5873): WAT/WASM v128 subdivision, SDF Surface-Nets, Taubin, & GLB LODs.
export * from './sculpt/index.ts';
