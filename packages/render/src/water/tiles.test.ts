import {
  type RingSpec,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  WATER_KIND_IDS,
} from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { generateSyntheticWaterTile } from './synthetic.ts';
import {
  GpuWaterTileCache,
  packWaterTileData,
  WATER_SAMPLES,
  waterCacheCapacity,
} from './tiles.ts';

const ring = {
  radiusM: 1e6,
  widthM: 50_000,
  circumferenceM: 64 * 100_000,
  rimWallHeightM: 1000,
  gravityG: 1,
  star: { colorRGB: [1, 0.96, 0.9], angularRadiusRad: 0.005 },
} as unknown as RingSpec;

describe('packWaterTileData', () => {
  it('returns null for dry tiles so they consume zero GPU memory or draws', () => {
    const dry: TileData = {
      key: { level: 0, ts: 0, tu: 0 },
      ringKey: 'test',
      heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(12),
      material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES),
      minH: 12,
      maxH: 12,
      waterSurface: new Float32Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(
        Number.NaN,
      ),
      waterFlow: new Int8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2),
      waterKind: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(
        WATER_KIND_IDS.none,
      ),
    };
    expect(packWaterTileData(dry)).toBeNull();
  });

  it('keeps wet border samples bit-exact across adjacent river tiles and avoids NaNs on banks', () => {
    const left = packWaterTileData(
      generateSyntheticWaterTile(ring, 'test', { level: 0, ts: 0, tu: 0 }, 'river-bend'),
    );
    const right = packWaterTileData(
      generateSyntheticWaterTile(ring, 'test', { level: 0, ts: 1, tu: 0 }, 'river-bend'),
    );
    expect(left).not.toBeNull();
    expect(right).not.toBeNull();
    if (!left || !right) return;

    // Zero NaN or Infinity anywhere in the packed float32 array (including dry extrapolated aprons).
    for (let i = 0; i < left.surfaceBed.length; i++) {
      expect(Number.isFinite(left.surfaceBed[i])).toBe(true);
    }

    // Compare east edge (x = 64) of ts=0 with west edge (x = 0) of ts=1 on every wet vertex.
    let wetShared = 0;
    let maxSlopeByte = 0;
    for (let y = 0; y < WATER_SAMPLES; y++) {
      const li = (y * WATER_SAMPLES + (WATER_SAMPLES - 1)) * 4;
      const ri = (y * WATER_SAMPLES + 0) * 4;
      if (left.meta[li] === 255 && right.meta[ri] === 255) {
        wetShared++;
        expect(left.surfaceBed[li]).toBe(right.surfaceBed[ri]);
        expect(left.surfaceBed[li + 1]).toBe(right.surfaceBed[ri + 1]);
        expect(left.surfaceBed[li + 2]).toBe(right.surfaceBed[ri + 2]);
        expect(left.surfaceBed[li + 3]).toBe(right.surfaceBed[ri + 3]);
        expect(left.meta[li + 1]).toBe(right.meta[ri + 1]);
      }
    }
    for (let i = 2; i < left.meta.length; i += 4) {
      const b = left.meta[i] ?? 0;
      if (b > maxSlopeByte) maxSlopeByte = b;
    }
    expect(wetShared).toBeGreaterThan(8);
    expect(maxSlopeByte).toBeGreaterThan(0);
  });

  it('packs clamped rapidsBoostAt values into meta.a (default 0) for wet vertices only', () => {
    const tile = generateSyntheticWaterTile(
      ring,
      'r:test',
      { level: 0, ts: 1, tu: 0 },
      'river-bend',
    );
    const base = packWaterTileData(tile);
    const boosted = packWaterTileData(tile, {
      rapidsBoostAt: (s) => (s > 96 ? 1.5 : s < 72 ? -0.5 : 0.5),
    });
    expect(base).not.toBeNull();
    expect(boosted).not.toBeNull();
    let sawMid = false;
    let sawMax = false;
    for (let i = 0; i < (base?.meta.length ?? 0); i += 4) {
      expect(base?.meta[i + 3]).toBe(0);
      const cov = boosted?.meta[i] ?? 0;
      const b = boosted?.meta[i + 3] ?? 0;
      if (cov === 0) {
        expect(b).toBe(0);
      } else {
        if (b === 128) sawMid = true;
        if (b === 255) sawMax = true;
      }
    }
    expect(sawMid).toBe(true);
    expect(sawMax).toBe(true);
  });

  it('sanitizes NaN bed heights and guards GpuWaterTileCache capacity, partial allocation, post-destroy, and submersion', () => {
    const tile = generateSyntheticWaterTile(
      ring,
      'r:nan',
      { level: 0, ts: 0, tu: 0 },
      'river-bend',
    );
    tile.heights[TILE_HEIGHT_SAMPLES + 1] = Number.NaN;
    const packed = packWaterTileData(tile);
    expect(packed).not.toBeNull();
    if (!packed) return;
    for (let i = 0; i < packed.surfaceBed.length; i++) {
      expect(Number.isFinite(packed.surfaceBed[i])).toBe(true);
    }

    expect(waterCacheCapacity('high', Number.NaN)).toBe(192);
    expect(waterCacheCapacity('low', 12.9)).toBe(12);

    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const makeDevice = (failOnTex?: number) => {
        const textures: Array<{ destroyed: boolean }> = [];
        let calls = 0;
        const device = {
          createTexture: vi.fn(() => {
            calls++;
            if (failOnTex && calls === failOnTex) throw new Error('oom water tex');
            const rec = { destroyed: false };
            textures.push(rec);
            return {
              createView: () => ({}) as GPUTextureView,
              destroy: () => {
                rec.destroyed = true;
              },
            } as unknown as GPUTexture;
          }),
          queue: { writeTexture: vi.fn() },
        } as unknown as GPUDevice;
        return { device, textures };
      };

      const oom = makeDevice(2);
      expect(() => new GpuWaterTileCache(oom.device, 8)).toThrow('oom water tex');
      expect(oom.textures).toHaveLength(1);
      expect(oom.textures[0]?.destroyed).toBe(true);

      const ok = makeDevice();
      const cache = new GpuWaterTileCache(ok.device, Number.NaN);
      expect(cache.capacity).toBe(1);
      expect(cache.upsert(packed)).toBe(0);
      expect(cache.sampleSubmersionDepth(Number.NaN, 0, 0, -5, ring.circumferenceM)).toBe(0);
      expect(cache.sampleSubmersionDepth(0, 0, 0, Number.NaN, ring.circumferenceM)).toBe(0);
      cache.destroy();
      expect(cache.upsert(packed)).toBe(-1);
      expect(ok.textures.every((t) => t.destroyed)).toBe(true);

      // touchSlot preserves actively visible tile against LRU eviction.
      const lru = new GpuWaterTileCache(ok.device, 2);
      const t0 = packWaterTileData(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 0, tu: 0 }, 'river-bend'),
      );
      const t1 = packWaterTileData(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 1, tu: 0 }, 'river-bend'),
      );
      const t2 = packWaterTileData(
        generateSyntheticWaterTile(ring, 'r:w', { level: 0, ts: 2, tu: 0 }, 'river-bend'),
      );
      expect(t0 && t1 && t2).toBeTruthy();
      if (t0 && t1 && t2) {
        lru.upsert(t0);
        lru.upsert(t1);
        const firstSlot = lru.resident[0];
        if (firstSlot) lru.touchSlot(firstSlot);
        lru.upsert(t2);
        const keys = lru.resident.map((s) => s.key.ts);
        expect(keys).toEqual([0, 2]);
      }
      lru.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
