// Levels of detail for 3D models (task tools-model-lod). The import tool (tools-model-import-cli)
// imports from here.
export { buildLods, type ModelLods } from './lods.ts';
export {
  type Relaxation,
  type SimplifyResult,
  simplifyMesh,
  simplifyMeshDetailed,
} from './simplify.ts';
