// Shared Zero-Blender geometry pipeline (`packages/render/src/models/mesh-ops/`):
// spatial welding, outward CW orientation, crease-angle smooth normals (v128 WASM + TS),
// cubic Bézier revolution lathes, and architectural edge chamfers/bevels.
export {
  buildBeveledPolygonRing,
  buildBeveledPrism,
  type RingPoint2D,
} from './bevel.ts';
export { chamferBox } from './chamfer-box.ts';
export {
  computeSignedVolume,
  computeVertexCentroid,
  orientOutwardCw,
  verifyOutwardCw,
} from './cw.ts';
export {
  latheBezierProfile,
  sampleBezierProfile2D,
  sampleCubicBezier2D,
} from './lathe.ts';
export {
  computeCornerNormalsTs,
  computeCreaseNormals,
  computeCreaseNormalsTs,
  computeCreaseNormalsWasm,
} from './normals.ts';
export {
  type BeveledPrismOptions,
  type BezierPoint2D,
  type ChamferBoxOptions,
  type ComputeCreaseNormalsOptions,
  type CubicBezierSegment2D,
  type LatheBezierOptions,
  type MeshGeometry,
  type MeshInput,
  type NormalWeightMode,
  type OrientOutwardCwOptions,
  type OrientOutwardCwResult,
  type OutwardOrientationMode,
  type ProfilePoint2D,
  packMeshVec4Pair,
  type Vec3,
  type VerifyOutwardCwResult,
  type WeldVerticesOptions,
} from './types.ts';
export { MESH_OPS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
export {
  createIsolatedMeshOpsWasmKernel,
  decodeMeshOpsWasmBase64,
  getMeshOpsWasmKernel,
  MESH_OPS_WASM_MAX_BYTES,
  MESH_OPS_WASM_MAX_PAGES,
  MESH_OPS_WASM_MIN_PAGES,
  MESH_OPS_WASM_PAGE_BYTES,
  type MeshOpsWasmKernel,
  setMeshOpsWasmEnabledForTests,
} from './wasm/runtime.ts';
export { weldVertices } from './weld.ts';
