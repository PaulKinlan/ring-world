// Temporary local mirror of docs/tasks/contract-plants.md until #80 lands in @arcward/core.
import type { RingKey } from '@arcward/core';

/** Shape variants generated per tree species. */
export const TREE_VARIANTS = 4;

export interface TreeMesh {
  species: number;
  variant: number;
  /** Two levels of detail in one buffer: lod 0 full, lod 1 simplified. */
  positions: Float32Array;
  normals: Float32Array;
  /** Per vertex: x = 0 bark, 1 leaf; y = sway weight 0..1 (0 at the base). */
  attrs: Float32Array;
  indices: Uint32Array;
  lods: readonly [{ first: number; count: number }, { first: number; count: number }];
  heightM: number;
  radiusM: number;
}

export type PlantJob =
  | { kind: 'genPlants'; ringKey: RingKey; key: { level: number; ts: number; tu: number } }
  | { kind: 'genTreeMesh'; ringKey: RingKey; species: number; variant: number };

export type PlantJobResult =
  | {
      kind: 'plants';
      data: {
        key: { level: number; ts: number; tu: number };
        ringKey: RingKey;
        count: number;
        instances: Float32Array;
      };
    }
  | { kind: 'treeMesh'; data: TreeMesh };
