// Plant placement tiles, procedural tree meshes, and plant worldgen job contracts (design 12).
import type { TileKey } from './coords.ts';
import type { RingKey } from './ring-spec.ts';

/** Plants are placed per tile at this level: 256 m tiles. */
export const PLANT_TILE_LEVEL = 2;
/** Floats per placed plant in PlantTile.instances. */
export const PLANT_INSTANCE_FLOATS = 8;
/** Offsets in one instance: metres from the tile's (s, u) corner, height above the datum,
 *  yaw in radians, uniform scale, index into the ring's species list, shape variant, tint 0..1. */
export const PLANT_FIELD = {
  ds: 0,
  du: 1,
  h: 2,
  yaw: 3,
  scale: 4,
  species: 5,
  variant: 6,
  tint: 7,
} as const;
/** Shape variants generated per species. */
export const TREE_VARIANTS = 4;

export interface PlantTile {
  key: TileKey; // level is PLANT_TILE_LEVEL
  ringKey: RingKey;
  count: number;
  /** count × PLANT_INSTANCE_FLOATS, transferred. Sorted by rank: any prefix is a valid,
   *  evenly thinned subset, so distant levels of detail draw the first N and nothing moves. */
  instances: Float32Array;
}

export interface TreeMesh {
  species: number; // index into the ring's species list
  variant: number; // 0 .. TREE_VARIANTS - 1
  /** Two levels of detail in one buffer: lod 0 full, lod 1 simplified. */
  positions: Float32Array; // xyz, metres, origin at the base of the trunk, +y up
  normals: Float32Array; // xyz
  /** Per vertex: x = 0 bark, 1 leaf; y = sway weight 0..1 (0 at the base). */
  attrs: Float32Array;
  indices: Uint32Array;
  lods: readonly [{ first: number; count: number }, { first: number; count: number }];
  heightM: number;
  radiusM: number;
}

export type PlantJob =
  | { kind: 'genPlants'; ringKey: RingKey; key: TileKey }
  | { kind: 'genTreeMesh'; ringKey: RingKey; species: number; variant: number };

export type PlantJobResult =
  | { kind: 'plants'; data: PlantTile }
  | { kind: 'treeMesh'; data: TreeMesh };
