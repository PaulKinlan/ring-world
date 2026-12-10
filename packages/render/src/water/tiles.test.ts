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

    expect(waterCacheCapacity('high', Number.NaN)).toBe(256);
    expect(waterCacheCapacity('high', 192)).toBe(192);
    expect(waterCacheCapacity('low', 12.9)).toBe(12);
    // Low must not be smaller than high: a 96-slot low cache thrashed on wide seas and left
    // tile-shaped holes in the water on phones.
    expect(waterCacheCapacity('low', 256)).toBe(256);
    expect(waterCacheCapacity('low', 2048)).toBe(waterCacheCapacity('high', 2048));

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

      // resize() grows texture arrays, migrates resident tiles without eviction, defers old
      // texture destruction across 2 flushRetired() frames (#1374), and leaves existing textures
      // intact on OOM allocation failure (#792).
      const growDev = makeDevice();
      const grow = new GpuWaterTileCache(growDev.device, 2);
      if (t0 && t1 && t2) {
        const l0 = grow.upsert(t0);
        const l1 = grow.upsert(t1);
        expect(grow.resize(2)).toBe(false);
        expect(grow.resize(Number.NaN)).toBe(false);
        const oldBed = grow.surfaceBedTex;
        const oldMeta = grow.metaTex;
        expect(grow.resize(4)).toBe(true);
        expect(grow.capacity).toBe(4);
        expect(grow.surfaceBedTex).not.toBe(oldBed);
        expect(grow.metaTex).not.toBe(oldMeta);
        // Old textures stay alive until 2 frames later so in-flight GPU work finishes safely.
        expect(growDev.textures[0]?.destroyed).toBe(false);
        expect(growDev.textures[1]?.destroyed).toBe(false);
        grow.flushRetired();
        expect(growDev.textures[0]?.destroyed).toBe(false);
        expect(growDev.textures[1]?.destroyed).toBe(false);
        grow.flushRetired();
        expect(growDev.textures[0]?.destroyed).toBe(true);
        expect(growDev.textures[1]?.destroyed).toBe(true);
        expect(growDev.textures[2]?.destroyed).toBe(false);
        expect(growDev.textures[3]?.destroyed).toBe(false);
        expect(grow.resident.map((s) => s.layer)).toEqual([l0, l1]);
        expect(grow.resident[0]?.wetCount).toBe(t0.wetCount);
        const l2 = grow.upsert(t2);
        expect(l2).toBe(2);
        expect(grow.size).toBe(3);
        // Unflushed resize is drained immediately on destroy().
        expect(grow.resize(6)).toBe(true);
        expect(growDev.textures[2]?.destroyed).toBe(false);
        expect(growDev.textures[3]?.destroyed).toBe(false);
      }
      grow.destroy();
      expect(grow.resize(8)).toBe(false);
      expect(growDev.textures.every((t) => t.destroyed)).toBe(true);

      const oomGrowDev = makeDevice(4);
      const oomGrow = new GpuWaterTileCache(oomGrowDev.device, 2);
      expect(() => oomGrow.resize(4)).toThrow('oom water tex');
      expect(oomGrow.capacity).toBe(2);
      expect(oomGrowDev.textures[0]?.destroyed).toBe(false);
      expect(oomGrowDev.textures[1]?.destroyed).toBe(false);
      expect(oomGrowDev.textures[2]?.destroyed).toBe(true);
      oomGrow.destroy();
      expect(oomGrowDev.textures.every((t) => t.destroyed)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('tracks tight wet bounds, flatness, and hasAllChildren quadtree cover (#736)', () => {
    vi.stubGlobal('GPUTextureUsage', { TEXTURE_BINDING: 4, COPY_DST: 8 });
    try {
      const makeSingleCornerTile = (key: { level: number; ts: number; tu: number }) => {
        const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(10);
        const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1);
        const waterSurface = new Float32Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(
          Number.NaN,
        );
        const waterFlow = new Int8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);
        const waterKind = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(
          WATER_KIND_IDS.none,
        );
        // Only the north-east corner sample (x=64, y=64) is wet at h = 0 m.
        const last = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES - 1;
        waterKind[last] = WATER_KIND_IDS.sea;
        waterSurface[last] = 0;
        heights[(TILE_MATERIAL_SAMPLES + 1) * TILE_HEIGHT_SAMPLES - 2] = -2;
        return {
          key,
          ringKey: 'r:wetbox',
          heights,
          material,
          minH: -2,
          maxH: 10,
          waterSurface,
          waterFlow,
          waterKind,
        } satisfies TileData;
      };

      const cornerPacked = packWaterTileData(makeSingleCornerTile({ level: 3, ts: 0, tu: 0 }));
      expect(cornerPacked).not.toBeNull();
      expect(cornerPacked?.flatSurface).toBe(true);
      expect(cornerPacked?.wetS0Frac).toBeCloseTo(63 / 64, 6);
      expect(cornerPacked?.wetS1Frac).toBe(1);
      expect(cornerPacked?.wetU0Frac).toBeCloseTo(63 / 64, 6);
      expect(cornerPacked?.wetU1Frac).toBe(1);

      const dev = {
        createTexture: vi.fn(() => ({ createView: () => ({}), destroy: vi.fn() })),
        queue: { writeTexture: vi.fn() },
      } as unknown as GPUDevice;
      const cache = new GpuWaterTileCache(dev, 8);
      const parent = packWaterTileData(makeSingleCornerTile({ level: 1, ts: 0, tu: 0 }));
      expect(parent).not.toBeNull();
      if (parent) cache.upsert(parent);
      expect(cache.hasAllChildren({ level: 1, ts: 0, tu: 0 }, ring.circumferenceM)).toBe(false);
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const child = packWaterTileData(makeSingleCornerTile({ level: 0, ts: dx, tu: dy }));
          if (child) cache.upsert(child);
        }
      }
      expect(cache.hasAllChildren({ level: 1, ts: 0, tu: 0 }, ring.circumferenceM)).toBe(true);
      cache.destroy();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
