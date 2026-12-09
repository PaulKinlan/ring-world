// TEMPORARY local mirror of the parts of `packages/core/src/models.ts` this task uses, from
// the `contract-models` pull request (#1095, PR 1089). Delete this file and import from
// `@arcward/core` once that contract merges (AGENTS.md, "Stage downstream tasks in parallel").

export interface SourceMesh {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  materialIds: Uint8Array;
  indices: Uint32Array;
}

export interface ModelBounds {
  min: readonly [number, number, number];
  max: readonly [number, number, number];
  radius: number;
}

export interface ModelLodRange {
  firstIndex: number;
  indexCount: number;
}

export const MODEL_LOD_COUNT = 3;

export const MODEL_MASK_BYTES = 4;
export const MODEL_MASK = { materialId: 0, ambientOcclusion: 1, edgeWear: 2, spare: 3 } as const;

export const MODEL_VERTEX_LAYOUT = {
  strideBytes: 24,
  attributes: [
    { name: 'position', format: 'float32x3', offset: 0, shaderLocation: 0 },
    { name: 'normalOct', format: 'snorm16x2', offset: 12, shaderLocation: 1 },
    { name: 'uv', format: 'unorm16x2', offset: 16, shaderLocation: 2 },
    { name: 'masks', format: 'unorm8x4', offset: 20, shaderLocation: 3 },
  ],
} as const;

export interface DecodedModel {
  positions: Float32Array;
  normalsOct: Int16Array;
  uvs: Uint16Array;
  masks: Uint8Array;
  indices: Uint32Array | Uint16Array;
  lods: readonly ModelLodRange[];
  boundsM: ModelBounds;
}
