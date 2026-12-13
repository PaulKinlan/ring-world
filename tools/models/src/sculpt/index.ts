// Deterministic zero-Blender geometry & volumetric sculpt engine (`tools/models/src/sculpt/`):
// bounded v128 WASM Catmull-Clark & Loop subdivision, declarative SDF DSL + Surface-Nets
// extraction, Taubin volume-preserving smoothing, crease normals, UVs, and QEM 3-LOD .glb export.
export { subdivideCatmullClark } from './catmull-clark.ts';
export { subdivideLoop } from './loop-subd.ts';
export { type QemResult, simplifyQemFast } from './qem.ts';
export {
  sdfBendX,
  sdfBezierLathe,
  sdfBox,
  sdfCapsule,
  sdfCatmullRomChain,
  sdfCylinder,
  sdfEllipsoid,
  sdfIntersect,
  sdfRotateEuler,
  sdfRoundBox,
  sdfScale,
  sdfSmoothIntersect,
  sdfSmoothSubtract,
  sdfSmoothUnion,
  sdfSphere,
  sdfSubtract,
  sdfTorus,
  sdfTranslate,
  sdfTwistY,
  sdfUnion,
} from './sdf-builders.ts';
export {
  type CompiledSdfBytecode,
  compileSdfBytecode,
  evalSdfGridTs,
  SDF_OP,
} from './sdf-dsl.ts';
export { buildCreaseMap, makeEdgeKey } from './subd-shared.ts';
export {
  applyReliefDisplacement,
  extractSurfaceNetsTs,
  meshSdfSurfaceNets,
} from './surface-nets.ts';
export {
  buildVertexAdjacency,
  taubinSmooth,
  taubinSmoothTs,
  type VertexAdjacency,
} from './taubin.ts';
export type {
  BezierLatheSegment,
  BezierPoint2D,
  CreaseEdge,
  QuadCage,
  ReliefStampOptions,
  SculptGlbExportOptions,
  SculptGlbExportResult,
  SdfNode,
  SubdivideOptions,
  SurfaceNetsOptions,
  TaubinSmoothOptions,
  TriCage,
  UvProjectionMode,
  Vec3,
} from './types.ts';
export {
  buildSculptLodsAndGlb,
  computeSculptCreaseNormals,
  projectUvs,
} from './uv-normals-glb.ts';
export { SCULPT_SDF_NETS_WASM_B64, SCULPT_SUBD_TAUBIN_WASM_B64 } from './wasm/bytes.ts';
export {
  createIsolatedSdfNetsWasm,
  createIsolatedSubdTaubinWasm,
  decodeSculptWasmBase64,
  getSdfNetsWasm,
  getSubdTaubinWasm,
  SCULPT_WASM_PAGE_BYTES,
  SDF_NETS_MAX_BYTES,
  SDF_NETS_MAX_PAGES,
  SDF_NETS_MIN_PAGES,
  SUBD_TAUBIN_MAX_BYTES,
  SUBD_TAUBIN_MAX_PAGES,
  SUBD_TAUBIN_MIN_PAGES,
  setSculptWasmEnabledForTests,
} from './wasm/runtime.ts';
