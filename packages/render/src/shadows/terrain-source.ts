// The terrain pass's tile cache as a source of heights for the height-field shadow.
// `TerrainTileSourceAdapter` adapts `TerrainPass.terrainTileSource` (#309) directly;
// `TileCacheTerrainSource` adapts raw `GpuTileCache` in standalone tests/workbenches.
import type { RingKey, TileKey } from '@arcward/core';
import type { GpuTileCache } from '../terrain/cache.ts';
import type { TerrainTileSource } from '../terrain/pass.ts';
import type { ShadowTerrainSource } from './heightfield.ts';

/** The part of GpuTileCache this needs, so a test can stand in for it. */
export type TileCacheLike = Pick<GpuTileCache, 'heightView' | 'generation'> & {
  pool: Pick<GpuTileCache['pool'], 'get'>;
};

/** Adapts `TerrainPass.terrainTileSource` (#309) to `ShadowTerrainSource` without copies. */
export class TerrainTileSourceAdapter implements ShadowTerrainSource {
  readonly #source: TerrainTileSource;
  readonly #key: TileKey = { level: 0, ts: 0, tu: 0 };

  constructor(source: TerrainTileSource) {
    this.#source = source;
  }

  get heightView(): GPUTextureView {
    return this.#source.heightView;
  }

  /** The cache bumps this when it replaces its textures (a quality or ring change). */
  get generation(): number {
    return this.#source.generation;
  }

  readonly layerOf = (level: number, ts: number, tu: number): number => {
    const key = this.#key;
    key.level = level;
    key.ts = ts;
    key.tu = tu;
    return this.#source.lookupSlot(key)?.layer ?? -1;
  };
}

export class TileCacheTerrainSource implements ShadowTerrainSource {
  readonly #cache: TileCacheLike;
  readonly #key: TileKey = { level: 0, ts: 0, tu: 0 };
  /** The ring whose tiles count. Tiles of another ring still in the cache are ignored. */
  ringKey: RingKey;

  constructor(cache: TileCacheLike, ringKey: RingKey) {
    this.#cache = cache;
    this.ringKey = ringKey;
  }

  get heightView(): GPUTextureView {
    return this.#cache.heightView;
  }

  /** The cache bumps this when it replaces its textures (a quality change). */
  get generation(): number {
    return this.#cache.generation;
  }

  readonly layerOf = (level: number, ts: number, tu: number): number => {
    const key = this.#key;
    key.level = level;
    key.ts = ts;
    key.tu = tu;
    return this.#cache.pool.get(key, this.ringKey)?.layer ?? -1;
  };
}
