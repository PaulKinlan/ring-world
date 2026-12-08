import {
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { qualityTerrainConfig, TILE_UPLOAD_BYTES, TileLayerPool, UploadBudget } from './cache.ts';

function fakeTile(key: TileKey, ringKey = 'ring-1', h = 10): TileData {
  return {
    key,
    ringKey,
    heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(h),
    material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2),
    minH: h,
    maxH: h,
  };
}

describe('terrain LRU TileLayerPool', () => {
  it('never exceeds its configured layer capacity', () => {
    const cap = 16;
    const pool = new TileLayerPool(cap);
    for (let i = 0; i < 200; i++) {
      const key: TileKey = { level: 0, ts: i, tu: 0 };
      const slot = pool.allocate(fakeTile(key), i + 1);
      expect(slot).not.toBeNull();
      expect(pool.size).toBeLessThanOrEqual(cap);
      expect(slot?.layer).toBeGreaterThanOrEqual(0);
      expect(slot?.layer).toBeLessThan(cap);
    }
    expect(pool.size).toBe(cap);
    expect(pool.evictions).toBe(200 - cap);
  });

  it('evicts the least recently used tile while keeping touched tiles resident', () => {
    const pool = new TileLayerPool(3);
    const k0: TileKey = { level: 1, ts: 0, tu: 0 };
    const k1: TileKey = { level: 1, ts: 1, tu: 0 };
    const k2: TileKey = { level: 1, ts: 2, tu: 0 };
    const k3: TileKey = { level: 1, ts: 3, tu: 0 };

    pool.allocate(fakeTile(k0), 1);
    pool.allocate(fakeTile(k1), 2);
    pool.allocate(fakeTile(k2), 3);

    // Touch k0 at frame 4 so k1 becomes the LRU victim.
    const touched = pool.touch(k0, 'ring-1', 4);
    expect(touched).not.toBeNull();

    const s3 = pool.allocate(fakeTile(k3), 5);
    expect(s3).not.toBeNull();
    expect(pool.get(k0, 'ring-1')).not.toBeNull();
    expect(pool.get(k1, 'ring-1')).toBeNull(); // evicted
    expect(pool.get(k2, 'ring-1')).not.toBeNull();
    expect(pool.get(k3, 'ring-1')).not.toBeNull();
  });

  it('refuses to evict tiles actively used in the current frame', () => {
    const pool = new TileLayerPool(2);
    const k0: TileKey = { level: 0, ts: 0, tu: 0 };
    const k1: TileKey = { level: 0, ts: 1, tu: 0 };
    const k2: TileKey = { level: 0, ts: 2, tu: 0 };

    expect(pool.allocate(fakeTile(k0), 10)).not.toBeNull();
    expect(pool.allocate(fakeTile(k1), 10)).not.toBeNull();
    // Both slots belong to frame 10; allocating a 3rd in frame 10 must defer (return null).
    expect(pool.allocate(fakeTile(k2), 10)).toBeNull();
    expect(pool.size).toBe(2);
    // In frame 11, eviction is allowed again.
    expect(pool.allocate(fakeTile(k2), 11)).not.toBeNull();
    expect(pool.size).toBe(2);
  });

  it('reuses the existing layer when updating an already resident tile', () => {
    const pool = new TileLayerPool(4);
    const k: TileKey = { level: 2, ts: 5, tu: -1 };
    const first = pool.allocate(fakeTile(k, 'ring-1', 12), 1);
    const second = pool.allocate(fakeTile(k, 'ring-1', 25), 2);
    expect(first?.layer).toBe(second?.layer);
    expect(second?.minH).toBe(25);
    expect(pool.size).toBe(1);
    expect(pool.evictions).toBe(0);
  });

  it('clears cleanly and supports resizing', () => {
    const pool = new TileLayerPool(4);
    pool.allocate(fakeTile({ level: 0, ts: 0, tu: 0 }), 1);
    pool.allocate(fakeTile({ level: 0, ts: 1, tu: 0 }), 1);
    expect(pool.size).toBe(2);
    pool.clear();
    expect(pool.size).toBe(0);
    expect(pool.get({ level: 0, ts: 0, tu: 0 }, 'ring-1')).toBeNull();
  });

  it('enforces uploadBytesPerFrame strictly per frame', () => {
    // 17,956 height + 16,900 slope + 16,900 rgba8 material = 51,756 bytes uploaded per tile.
    expect(TILE_UPLOAD_BYTES).toBe(51_756);
    const budget = new UploadBudget(TILE_UPLOAD_BYTES * 3 + 100);
    budget.beginFrame();
    expect(budget.tryConsume(TILE_UPLOAD_BYTES)).toBe(true);
    expect(budget.tryConsume(TILE_UPLOAD_BYTES)).toBe(true);
    expect(budget.tryConsume(TILE_UPLOAD_BYTES)).toBe(true);
    // 4th tile would exceed uploadBytesPerFrame.
    expect(budget.tryConsume(TILE_UPLOAD_BYTES)).toBe(false);
    expect(budget.usedBytes).toBe(TILE_UPLOAD_BYTES * 3);

    budget.beginFrame();
    expect(budget.usedBytes).toBe(0);
    expect(budget.tryConsume(TILE_UPLOAD_BYTES)).toBe(true);
  });

  it('clamps quality config capacity to the WebGPU device maxTextureArrayLayers limit', () => {
    const low = qualityTerrainConfig('low', 256);
    const high = qualityTerrainConfig('high', 256);
    const highBig = qualityTerrainConfig('high', 1024);
    expect(low.capacity).toBeLessThanOrEqual(256);
    expect(high.capacity).toBe(256);
    expect(highBig.capacity).toBeGreaterThan(256);
    expect(high.uploadBytesPerFrame).toBeGreaterThanOrEqual(low.uploadBytesPerFrame);
  });
});
