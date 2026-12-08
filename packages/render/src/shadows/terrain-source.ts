// The terrain pass's tile cache as a source of heights for the height-field shadow.
// Whoever holds the cache (the terrain pass, once it hands it out: issue #309) wraps it
// with this and gives it to `ShadowsPass.heightfield.setTerrainSource(...)`, so the
// shadows are cast by exactly the tiles that are drawn, with no second copy of them.
import type { RingKey, TileKey } from '@arcward/core';
import type { GpuTileCache } from '../terrain/cache.ts';
import type { ShadowTerrainSource } from './heightfield.ts';

/** The part of GpuTileCache this needs, so a test can stand in for it. */
export type TileCacheLike = Pick<GpuTileCache, 'heightView' | 'generation'> & {
  pool: Pick<GpuTileCache['pool'], 'get'>;
};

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
