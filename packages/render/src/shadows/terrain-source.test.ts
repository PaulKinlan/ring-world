import type { RingKey, TileData } from '@arcward/core';
import { TILE_HEIGHT_SAMPLES, TILE_MATERIAL_SAMPLES } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { TileLayerPool } from '../terrain/cache.ts';
import { HF_MAX_BLITS, type HfBlit, hfPlanBlits, hfTileLevel } from './heightfield-math.ts';
import { TileCacheTerrainSource } from './terrain-source.ts';

const ring = 'ring-a' as RingKey;
const other = 'ring-b' as RingKey;

function tile(ringKey: RingKey, level: number, ts: number, tu: number): TileData {
  return {
    key: { level, ts, tu },
    ringKey,
    heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES),
    material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES),
    minH: 0,
    maxH: 0,
  };
}

describe('TileCacheTerrainSource', () => {
  it('finds the layer of a resident tile of its ring, and nothing else', () => {
    const pool = new TileLayerPool(8);
    const a = pool.allocate(tile(ring, 1, 5, -2), 1);
    const b = pool.allocate(tile(other, 1, 6, -2), 1);
    expect(a && b).toBeTruthy();
    const view = {} as GPUTextureView;
    const source = new TileCacheTerrainSource({ heightView: view, generation: 3, pool }, ring);
    expect(source.heightView).toBe(view);
    expect(source.generation).toBe(3);
    expect(source.layerOf(1, 5, -2)).toBe(a?.layer);
    expect(source.layerOf(1, 6, -2)).toBe(-1); // resident, but for another ring
    expect(source.layerOf(1, 7, 0)).toBe(-1);
    expect(source.layerOf(2, 5, -2)).toBe(-1);
    source.ringKey = other;
    expect(source.layerOf(1, 6, -2)).toBe(b?.layer);
    expect(source.layerOf(1, 5, -2)).toBe(-1);
  });

  it('follows the cache when it replaces its textures', () => {
    const cache = { heightView: {} as GPUTextureView, generation: 1, pool: new TileLayerPool(2) };
    const source = new TileCacheTerrainSource(cache, ring);
    const before = source.heightView;
    cache.heightView = {} as GPUTextureView;
    cache.generation = 2;
    expect(source.heightView).not.toBe(before);
    expect(source.generation).toBe(2);
  });

  it('feeds the level fill plan', () => {
    const pool = new TileLayerPool(32);
    const level = 0;
    const tl = hfTileLevel(level);
    // The four tiles that meet at the origin, of the level that matches level 0's texels.
    for (const [ts, tu] of [
      [0, 0],
      [0, -1],
      [-1 + 4096, 0],
      [-1 + 4096, -1],
    ] as const) {
      pool.allocate(tile(ring, tl, ts, tu), 1);
    }
    const source = new TileCacheTerrainSource(
      { heightView: {} as GPUTextureView, generation: 1, pool },
      ring,
    );
    const out: HfBlit[] = Array.from({ length: HF_MAX_BLITS }, () => ({
      layer: 0,
      x0: 0,
      y0: 0,
      span: 0,
      srcPerDst: 0,
    }));
    // A ring 4,096 tiles of that level round: the tile behind the seam is index 4095.
    const circumference = 4096 * 64 * 2 ** tl;
    const n = hfPlanBlits(level, 0, 0, circumference, source.layerOf, out);
    expect(n).toBe(4);
    expect(new Set(out.slice(0, n).map((b) => `${b.x0},${b.y0}`))).toEqual(
      new Set(['64,64', '64,128', '128,64', '128,128']),
    );
  });
});
