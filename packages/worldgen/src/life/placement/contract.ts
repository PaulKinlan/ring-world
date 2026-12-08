// Temporary local contract mirrors matching `docs/tasks/contract-plants.md` while #80 is in flight.
// Swap to imports from `@arcward/core` as soon as PR #80 merges to `main`.
import type { RingKey, TileKey } from '@arcward/core';

/** Plants are placed per tile at this level: 256 m tiles. */
export const PLANT_TILE_LEVEL = 2;

/** Floats per placed plant in PlantTile.instances. */
export const PLANT_INSTANCE_FLOATS = 8;

/**
 * Offsets in one instance: metres from the tile's (s, u) corner, height above the datum,
 * yaw in radians, uniform scale, index into the ring's species list, shape variant, tint 0..1.
 */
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
  key: TileKey;
  ringKey: RingKey;
  count: number;
  instances: Float32Array;
}

export type PlantJob = { kind: 'genPlants'; ringKey: RingKey; key: TileKey };

export type PlantJobResult = { kind: 'plants'; data: PlantTile };
