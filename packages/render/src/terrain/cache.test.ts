import {
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import {
  bakeTerrainLayer,
  GpuTileCache,
  qualityTerrainConfig,
  syncSoftenedLayerSlopes,
  TILE_UPLOAD_BYTES,
  TileLayerPool,
  UploadBudget,
  WATER_LEVEL_M,
} from './cache.ts';
import { softenPointyRenderHeights } from './height-soften.ts';
import {
  DEFAULT_TERRAIN_MATERIALS,
  linearToSrgbByte,
  MAX_TERRAIN_MATERIALS,
  packTerrainMaterials,
  packTerrainMaterialsRgba8Srgb,
} from './materials.ts';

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

  it('retains known height bounds after GPU eviction and resets on clear or ring switch (#341)', () => {
    const pool = new TileLayerPool(2);
    const k0: TileKey = { level: 3, ts: 10, tu: -2 };
    const k1: TileKey = { level: 3, ts: 11, tu: -2 };
    const k2: TileKey = { level: 3, ts: 12, tu: -2 };
    const t0 = { ...fakeTile(k0, 'ring-a', 5), minH: -40, maxH: 185 };
    const t1 = { ...fakeTile(k1, 'ring-a', 5), minH: 0, maxH: 420 };
    const t2 = { ...fakeTile(k2, 'ring-a', 5), minH: 10, maxH: 90 };

    pool.allocate(t0, 1);
    pool.allocate(t1, 2);
    // Evicts k0 from the 2-slot GPU pool while keeping its lightweight height bounds.
    pool.allocate(t2, 3);
    expect(pool.get(k0, 'ring-a')).toBeNull();

    const out: [number, number] = [0, 0];
    expect(pool.getKnownHeightBounds(k0, 'ring-a', out)).toBe(true);
    expect(out).toEqual([-40, 185]);
    expect(pool.getKnownHeightBoundsByCoords(3, 10, -2, 'ring-a', out)).toBe(true);
    expect(out).toEqual([-40, 185]);

    // Wrong ringKey returns false without polluting existing entries.
    expect(pool.getKnownHeightBounds(k0, 'ring-b', out)).toBe(false);

    // Switching ring on allocate clears previous ring's bounds.
    pool.allocate(fakeTile(k0, 'ring-b', 77), 4);
    expect(pool.getKnownHeightBounds(k1, 'ring-a', out)).toBe(false);
    expect(pool.getKnownHeightBounds(k0, 'ring-b', out)).toBe(true);
    expect(out).toEqual([77, 77]);

    // clear() wipes retained bounds cleanly.
    pool.clear();
    expect(pool.getKnownHeightBounds(k0, 'ring-b', out)).toBe(false);

    // Resident coarse tile stays in the known-bounds index even after >4096 other allocations.
    const rootKey: TileKey = { level: 12, ts: 0, tu: 0 };
    pool.allocate({ ...fakeTile(rootKey, 'ring-c', 12), minH: -5, maxH: 950 }, 1);
    for (let i = 1; i <= 4200; i++) {
      pool.touch(rootKey, 'ring-c', i + 1);
      pool.allocate(fakeTile({ level: 0, ts: i, tu: 0 }, 'ring-c', i), i + 1);
    }
    expect(pool.get(rootKey, 'ring-c')).not.toBeNull();
    expect(pool.getKnownHeightBoundsByCoords(12, 0, 0, 'ring-c', out)).toBe(true);
    expect(out).toEqual([-5, 950]);

    // Regression: when bounds history wraps and evicts the sole entry in a (level, tu) row that
    // matches the incoming tile's (level, tu), the incoming tile must remain discoverable.
    pool.clear();
    const sharedKey0: TileKey = { level: 2, ts: 0, tu: 77 };
    pool.allocate({ ...fakeTile(sharedKey0, 'ring-d', 1), minH: 1, maxH: 2 }, 1);
    for (let i = 1; i < 4096; i++) {
      pool.allocate(fakeTile({ level: 0, ts: i, tu: 0 }, 'ring-d', i), i + 1);
    }
    // 4097th unique key evicts slot 0 (sharedKey0, sole entry in level=2, tu=77) while inserting
    // into that exact same (level=2, tu=77) row.
    const sharedKey1: TileKey = { level: 2, ts: 1, tu: 77 };
    pool.allocate({ ...fakeTile(sharedKey1, 'ring-d', 3), minH: 33, maxH: 44 }, 5000);
    expect(pool.getKnownHeightBoundsByCoords(2, 0, 77, 'ring-d', out)).toBe(false);
    expect(pool.getKnownHeightBoundsByCoords(2, 1, 77, 'ring-d', out)).toBe(true);
    expect(out).toEqual([33, 44]);
  });
});

describe('terrain water surface baking (bakeTerrainLayer)', () => {
  const linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
  const paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
  const paletteU32 = new Uint32Array(paletteBytes.buffer);
  packTerrainMaterials(DEFAULT_TERRAIN_MATERIALS, linearPalette);
  packTerrainMaterialsRgba8Srgb(DEFAULT_TERRAIN_MATERIALS, paletteBytes);

  function makeBuffers() {
    const heightScratch = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const slopeScratch = new Uint16Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);
    const materialScratch = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4);
    const materialScratchU32 = new Uint32Array(materialScratch.buffer);
    return { heightScratch, slopeScratch, materialScratch, materialScratchU32 };
  }

  it('flattens pure ocean seabed tiles to water level with zero slope', () => {
    const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        heights[gy * TILE_HEIGHT_SAMPLES + gx] = -300 + 180 * Math.sin(gx * 0.25 + gy * 0.2);
      }
    }
    const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0);
    const bufs = makeBuffers();
    const outH = bakeTerrainLayer(
      { key: { level: 3, ts: 0, tu: 0 }, ringKey: 'r', heights, material, minH: -480, maxH: -120 },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      bufs.heightScratch,
      bufs.slopeScratch,
      bufs.materialScratch,
      bufs.materialScratchU32,
    );

    for (let i = 0; i < outH.length; i++) {
      expect(outH[i]).toBeLessThan(WATER_LEVEL_M);
    }
    for (let i = 0; i < bufs.slopeScratch.length; i++) {
      expect(bufs.slopeScratch[i]).toBe(0);
    }
  });

  it('zeroes water slopes and removes coastal water bleed without altering dry h=0 grass', () => {
    // Left half ix <= 31: deep seabed (-200 m, water=0); right half ix >= 32: +120 m cliff (rock=3).
    const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        heights[gy * TILE_HEIGHT_SAMPLES + gx] = gx <= 32 ? -200 : 120;
      }
    }
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        material[iy * TILE_MATERIAL_SAMPLES + ix] = ix <= 31 ? 0 : 3;
      }
    }
    const bufs = makeBuffers();
    const outH = bakeTerrainLayer(
      { key: { level: 6, ts: 0, tu: 0 }, ringKey: 'r', heights, material, minH: -200, maxH: 120 },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      bufs.heightScratch,
      bufs.slopeScratch,
      bufs.materialScratch,
      bufs.materialScratchU32,
    );

    // Interior ocean texel (0, 32): zero slope and pure water material.
    expect(bufs.slopeScratch[(32 * TILE_MATERIAL_SAMPLES + 0) * 2]).toBe(0);
    expect(bufs.slopeScratch[(32 * TILE_MATERIAL_SAMPLES + 0) * 2 + 1]).toBe(0);
    expect(bufs.materialScratch[(32 * TILE_MATERIAL_SAMPLES + 0) * 4]).toBe(paletteBytes[0]);

    // Shore-adjacent water texels across a 5-texel radius (columns 27..31) all get rock color
    // so both stride-1 and stride-2 (level >= 3) anisotropic footprint filters shed water blue
    // above sea level, while deep interior water (col 0..26) keeps pure water color.
    expect(outH[33 * TILE_HEIGHT_SAMPLES + 32]).toBeLessThan(WATER_LEVEL_M);
    expect(bufs.slopeScratch[(32 * TILE_MATERIAL_SAMPLES + 31) * 2]).toBe(0);
    const rockR = linearToSrgbByte(linearPalette[3 * 4] ?? 0);
    const rockB = linearToSrgbByte(linearPalette[3 * 4 + 2] ?? 0);
    for (const col of [27, 28, 29, 30, 31]) {
      expect(bufs.materialScratch[(32 * TILE_MATERIAL_SAMPLES + col) * 4]).toBe(rockR);
      expect(bufs.materialScratch[(32 * TILE_MATERIAL_SAMPLES + col) * 4 + 2]).toBe(rockB);
    }
    expect(bufs.materialScratch[(32 * TILE_MATERIAL_SAMPLES + 26) * 4]).toBe(paletteBytes[0]);

    // Adjacent coastal tiles share bit-for-bit identical edge colors & roughness even when one tile
    // has sand inward (westTile col 63) and rock along the shared edge (col 64 == eastTile col 0).
    const westH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(-50);
    const eastH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(-50);
    const westM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0);
    const eastM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0);
    // Shared edge (west col 64 === east col 0): row 10 is water, row 11 is rock (+20 m).
    westM[11 * TILE_MATERIAL_SAMPLES + 64] = 3;
    eastM[11 * TILE_MATERIAL_SAMPLES + 0] = 3;
    westH[12 * TILE_HEIGHT_SAMPLES + 65] = 20;
    eastH[12 * TILE_HEIGHT_SAMPLES + 1] = 20;
    // Tile-private inward neighbor ONLY in westTile (sand at col 63, row 10).
    westM[10 * TILE_MATERIAL_SAMPLES + 63] = 1;
    westH[11 * TILE_HEIGHT_SAMPLES + 64] = 5;

    const westBufs = makeBuffers();
    const eastBufs = makeBuffers();
    bakeTerrainLayer(
      {
        key: { level: 3, ts: 0, tu: 0 },
        ringKey: 'r',
        heights: westH,
        material: westM,
        minH: -50,
        maxH: 20,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      westBufs.heightScratch,
      westBufs.slopeScratch,
      westBufs.materialScratch,
      westBufs.materialScratchU32,
    );
    bakeTerrainLayer(
      {
        key: { level: 3, ts: 1, tu: 0 },
        ringKey: 'r',
        heights: eastH,
        material: eastM,
        minH: -50,
        maxH: 20,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      eastBufs.heightScratch,
      eastBufs.slopeScratch,
      eastBufs.materialScratch,
      eastBufs.materialScratchU32,
    );
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      const wOff = (iy * TILE_MATERIAL_SAMPLES + 64) * 4;
      const eOff = (iy * TILE_MATERIAL_SAMPLES + 0) * 4;
      for (let c = 0; c < 4; c++) {
        expect(westBufs.materialScratch[wOff + c]).toBe(eastBufs.materialScratch[eOff + c]);
      }
    }

    // Dry tile at h = 0 with grass (2) remains untouched (not flagged as water).
    const dryH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(0);
    const dryM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2);
    const dryBufs = makeBuffers();
    const dryOut = bakeTerrainLayer(
      {
        key: { level: 0, ts: 0, tu: 0 },
        ringKey: 'r',
        heights: dryH,
        material: dryM,
        minH: 0,
        maxH: 0,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      dryBufs.heightScratch,
      dryBufs.slopeScratch,
      dryBufs.materialScratch,
      dryBufs.materialScratchU32,
    );
    expect(dryOut[TILE_HEIGHT_SAMPLES + 1]).toBe(0);
    expect(dryBufs.materialScratch[1]).toBe(paletteBytes[2 * 4 + 1]);
  });

  it('feathers mixed dry transitions across multi-texel bands with bit-exact shared edges', () => {
    // Left half ix <= 31: sand (1); right half ix >= 32: grass (2).
    const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        heights[gy * TILE_HEIGHT_SAMPLES + gx] = gx <= 32 ? 12 : 24;
      }
    }
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        material[iy * TILE_MATERIAL_SAMPLES + ix] = ix <= 31 ? 1 : 2;
      }
    }
    const bufs = makeBuffers();
    bakeTerrainLayer(
      { key: { level: 4, ts: 0, tu: 0 }, ringKey: 'r', heights, material, minH: 12, maxH: 24 },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      bufs.heightScratch,
      bufs.slopeScratch,
      bufs.materialScratch,
      bufs.materialScratchU32,
    );

    const row = 32 * TILE_MATERIAL_SAMPLES;
    const sandR = paletteBytes[1 * 4] ?? 0;
    const grassR = paletteBytes[2 * 4] ?? 0;
    // Far from boundary keeps pure sand/grass; transition columns form a monotonic gradient.
    expect(bufs.materialScratch[(row + 0) * 4]).toBe(sandR);
    expect(bufs.materialScratch[(row + 64) * 4]).toBe(grassR);
    const r30 = bufs.materialScratch[(row + 30) * 4] ?? 0;
    const r31 = bufs.materialScratch[(row + 31) * 4] ?? 0;
    const r32 = bufs.materialScratch[(row + 32) * 4] ?? 0;
    const r33 = bufs.materialScratch[(row + 33) * 4] ?? 0;
    expect(sandR).toBeGreaterThan(r30);
    expect(r30).toBeGreaterThan(r31);
    expect(r31).toBeGreaterThan(r32);
    expect(r32).toBeGreaterThan(r33);
    expect(r33).toBeGreaterThan(grassR);

    // Adjacent tiles with differing private interior dry materials agree bit-for-bit on shared edge.
    const westM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1);
    const eastM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1);
    const flatH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(15);
    westM[20 * TILE_MATERIAL_SAMPLES + 64] = 2;
    eastM[20 * TILE_MATERIAL_SAMPLES + 0] = 2;
    westM[20 * TILE_MATERIAL_SAMPLES + 63] = 3; // private interior rock only in west
    const wBufs = makeBuffers();
    const eBufs = makeBuffers();
    bakeTerrainLayer(
      {
        key: { level: 3, ts: 0, tu: 0 },
        ringKey: 'r',
        heights: flatH,
        material: westM,
        minH: 15,
        maxH: 15,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      wBufs.heightScratch,
      wBufs.slopeScratch,
      wBufs.materialScratch,
      wBufs.materialScratchU32,
    );
    bakeTerrainLayer(
      {
        key: { level: 3, ts: 1, tu: 0 },
        ringKey: 'r',
        heights: flatH,
        material: eastM,
        minH: 15,
        maxH: 15,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      eBufs.heightScratch,
      eBufs.slopeScratch,
      eBufs.materialScratch,
      eBufs.materialScratchU32,
    );
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      const wOff = (iy * TILE_MATERIAL_SAMPLES + 64) * 4;
      const eOff = (iy * TILE_MATERIAL_SAMPLES + 0) * 4;
      for (let c = 0; c < 4; c++) {
        expect(wBufs.materialScratch[wOff + c]).toBe(eBufs.materialScratch[eOff + c]);
      }
    }
  });

  it('preserves carved negative seabed heights, slopes, and sandy fallback only when preserveSeabed is true (#413)', () => {
    const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    for (let iy = 0; iy < TILE_HEIGHT_SAMPLES; iy++) {
      for (let ix = 0; ix < TILE_HEIGHT_SAMPLES; ix++) {
        // Sloped ocean bed descending from -2 m to -15.2 m below waterLevelM = 0.
        heights[iy * TILE_HEIGHT_SAMPLES + ix] = -2 - ix * 0.2;
      }
    }
    const allWater = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0);
    const tile = {
      key: { level: 0, ts: 0, tu: 0 },
      ringKey: 'r',
      heights,
      material: allWater,
      minH: -15.2,
      maxH: -2,
    };

    // Default M1 mode clamps all-water tiles to sentinelM (-0.001 m) with zero slope and water colour.
    const clampedBufs = makeBuffers();
    const clampedH = bakeTerrainLayer(
      tile,
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      clampedBufs.heightScratch,
      clampedBufs.slopeScratch,
      clampedBufs.materialScratch,
      clampedBufs.materialScratchU32,
      0,
      1,
    );
    const centerHIdx = 33 * TILE_HEIGHT_SAMPLES + 33;
    const centerSIdx = (32 * TILE_MATERIAL_SAMPLES + 32) * 2;
    const centerMIdx = (32 * TILE_MATERIAL_SAMPLES + 32) * 4;
    expect(clampedH[centerHIdx]).toBeCloseTo(-0.001, 5);
    expect(clampedBufs.slopeScratch[centerSIdx]).toBe(0);
    expect(clampedBufs.materialScratch[centerMIdx]).toBe(paletteBytes[0]);

    // Seabed-preserving mode retains raw negative depths and non-zero seabed slopes while keeping
    // the raw waterMaterial palette tag intact so terrain.wgsl pIsWater morph detection still works.
    const bedBufs = makeBuffers();
    const bedH = bakeTerrainLayer(
      tile,
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      bedBufs.heightScratch,
      bedBufs.slopeScratch,
      bedBufs.materialScratch,
      bedBufs.materialScratchU32,
      0,
      1,
      true,
    );
    expect(bedH[centerHIdx]).toBeCloseTo(-2 - 33 * 0.2, 5);
    expect(bedBufs.slopeScratch[centerSIdx]).not.toBe(0);
    expect(bedBufs.materialScratch[centerMIdx]).toBe(paletteBytes[0]);

    // Adjacent mixed tile (private inland rock 1..4 texels inward) and all-water tile match
    // bit-for-bit on their shared submerged edge when preserveSeabed skips the tile-private fallback.
    const mixedEdgeM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(0);
    const mixedEdgeH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(-6);
    for (let iy = 10; iy < 54; iy++) {
      for (let ix = 58; ix <= 63; ix++) {
        mixedEdgeM[iy * TILE_MATERIAL_SAMPLES + ix] = 3; // inland rock adjacent to submerged ix=64 edge
        mixedEdgeH[(iy + 1) * TILE_HEIGHT_SAMPLES + (ix + 1)] = 12;
      }
    }
    const mixedEdgeBufs = makeBuffers();
    const waterEdgeBufs = makeBuffers();
    bakeTerrainLayer(
      {
        key: { level: 0, ts: 0, tu: 0 },
        ringKey: 'r',
        heights: mixedEdgeH,
        material: mixedEdgeM,
        minH: -6,
        maxH: 12,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      mixedEdgeBufs.heightScratch,
      mixedEdgeBufs.slopeScratch,
      mixedEdgeBufs.materialScratch,
      mixedEdgeBufs.materialScratchU32,
      0,
      1,
      true,
    );
    bakeTerrainLayer(
      {
        key: { level: 0, ts: 1, tu: 0 },
        ringKey: 'r',
        heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(-6),
        material: allWater,
        minH: -6,
        maxH: -6,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      waterEdgeBufs.heightScratch,
      waterEdgeBufs.slopeScratch,
      waterEdgeBufs.materialScratch,
      waterEdgeBufs.materialScratchU32,
      0,
      1,
      true,
    );
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      const wOff = (iy * TILE_MATERIAL_SAMPLES + 64) * 4;
      const eOff = (iy * TILE_MATERIAL_SAMPLES + 0) * 4;
      for (let c = 0; c < 4; c++) {
        expect(mixedEdgeBufs.materialScratch[wOff + c]).toBe(
          waterEdgeBufs.materialScratch[eOff + c],
        );
      }
    }

    // Mixed tile: exact 0.0 m water texel stays strictly < 0 (sentinelM), deep bed stays intact,
    // and an elevated (> 0 m) vertex tagged with waterId is not pulled down to sea level.
    const mixedH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(6);
    const mixedM = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2);
    mixedH[11 * TILE_HEIGHT_SAMPLES + 11] = -9.5;
    mixedM[10 * TILE_MATERIAL_SAMPLES + 10] = 0;
    mixedH[12 * TILE_HEIGHT_SAMPLES + 12] = 0.0;
    mixedM[11 * TILE_MATERIAL_SAMPLES + 11] = 0;
    mixedH[13 * TILE_HEIGHT_SAMPLES + 13] = 18.0;
    mixedM[12 * TILE_MATERIAL_SAMPLES + 12] = 0;
    const mixBufs = makeBuffers();
    const outMix = bakeTerrainLayer(
      {
        key: { level: 0, ts: 1, tu: 0 },
        ringKey: 'r',
        heights: mixedH,
        material: mixedM,
        minH: -9.5,
        maxH: 18,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      mixBufs.heightScratch,
      mixBufs.slopeScratch,
      mixBufs.materialScratch,
      mixBufs.materialScratchU32,
      0,
      1,
      true,
    );
    expect(outMix[11 * TILE_HEIGHT_SAMPLES + 11]).toBeCloseTo(-9.5, 5);
    expect(outMix[12 * TILE_HEIGHT_SAMPLES + 12]).toBeCloseTo(-0.001, 5);
    expect(outMix[13 * TILE_HEIGHT_SAMPLES + 13]).toBeCloseTo(18.0, 5);
  });

  it('matches full-grid dry blending, clamps extreme half slopes finite, and keeps corner fallback symmetric (#341)', async () => {
    const n = TILE_MATERIAL_SAMPLES;
    // Extreme cliff height step (> 65504 slope) must clamp to finite IEEE-754 half max (0x7bff / 0xfbff).
    const cliffH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(0);
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 33; gx < TILE_HEIGHT_SAMPLES; gx++) {
        cliffH[gy * TILE_HEIGHT_SAMPLES + gx] = 1e6;
      }
    }
    const patchM = new Uint8Array(n * n).fill(2); // grass
    for (let iy = 20; iy <= 26; iy++) {
      for (let ix = 38; ix <= 44; ix++) {
        patchM[iy * n + ix] = 3; // rock island inside grass
      }
    }
    // Poison module-level `_dry*` scratch buffers with a full-tile bright snow/sand mix first so
    // any uninitialized halo row (`vy0 - 1`, `vy1 + 1`) on the next internal-patch bake would show
    // up immediately as a bright band.
    const poisonM = new Uint8Array(n * n).fill(4); // snow
    poisonM[0] = 1; // sand corner forces full-tile mixed-dry blend
    const poisonBufs = makeBuffers();
    bakeTerrainLayer(
      {
        key: { level: 0, ts: 9, tu: 9 },
        ringKey: 'r',
        heights: new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(20),
        material: poisonM,
        minH: 20,
        maxH: 20,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      poisonBufs.heightScratch,
      poisonBufs.slopeScratch,
      poisonBufs.materialScratch,
      poisonBufs.materialScratchU32,
    );

    const bufs = makeBuffers();
    bakeTerrainLayer(
      {
        key: { level: 0, ts: 0, tu: 0 },
        ringKey: 'r',
        heights: cliffH,
        material: patchM,
        minH: 0,
        maxH: 1e6,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      bufs.heightScratch,
      bufs.slopeScratch,
      bufs.materialScratch,
      bufs.materialScratchU32,
    );

    // Slope half-floats must never overflow to +-Infinity (0x7c00 / 0xfc00) or NaN.
    for (let i = 0; i < bufs.slopeScratch.length; i++) {
      const hBits = bufs.slopeScratch[i] as number;
      expect(hBits & 0x7c00).not.toBe(0x7c00);
    }

    // Far-from-patch grass texel (5, 5) AND the halo rows right outside the expanded transition
    // box (iy = 15 and iy = 31) must match exact grass palette bytes with zero stale `_dry*` bleed.
    for (const [tx, ty] of [
      [5, 5],
      [41, 15],
      [41, 31],
    ] as const) {
      const off = (ty * n + tx) * 4;
      expect(bufs.materialScratch[off]).toBe(paletteBytes[2 * 4]);
      expect(bufs.materialScratch[off + 1]).toBe(paletteBytes[2 * 4 + 1]);
      expect(bufs.materialScratch[off + 2]).toBe(paletteBytes[2 * 4 + 2]);
      expect(bufs.materialScratch[off + 3]).toBe(paletteBytes[2 * 4 + 3]);
    }
    const borderOff = (23 * n + 38) * 4;
    const grassR = paletteBytes[2 * 4] as number;
    const rockR = paletteBytes[3 * 4] as number;
    const loR = Math.min(grassR, rockR);
    const hiR = Math.max(grassR, rockR);
    expect(bufs.materialScratch[borderOff]).toBeGreaterThan(loR);
    expect(bufs.materialScratch[borderOff]).toBeLessThan(hiR);

    // 4-corner symmetry when diagonal interior land sits 1 texel inside each corner.
    const cornerM = new Uint8Array(n * n).fill(0);
    const cornerH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(-10);
    for (const [cx, cy] of [
      [1, 1],
      [n - 2, 1],
      [1, n - 2],
      [n - 2, n - 2],
    ] as const) {
      cornerM[cy * n + cx] = 2;
      cornerH[(cy + 1) * TILE_HEIGHT_SAMPLES + (cx + 1)] = 5;
    }
    const cBufs = makeBuffers();
    bakeTerrainLayer(
      {
        key: { level: 1, ts: 0, tu: 0 },
        ringKey: 'r',
        heights: cornerH,
        material: cornerM,
        minH: -10,
        maxH: 5,
      },
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      cBufs.heightScratch,
      cBufs.slopeScratch,
      cBufs.materialScratch,
      cBufs.materialScratchU32,
    );
    const c00 = (0 * n + 0) * 4;
    for (const [cx, cy] of [
      [n - 1, 0],
      [0, n - 1],
      [n - 1, n - 1],
    ] as const) {
      const cOff = (cy * n + cx) * 4;
      for (let ch = 0; ch < 4; ch++) {
        expect(cBufs.materialScratch[cOff + ch]).toBe(cBufs.materialScratch[c00 + ch]);
      }
    }

    // Timing sanity (AGENTS.md rule 9: real budget <= 1.0 ms per mixed coastal tile bake so
    // steady-state uploads fit inside the 3.0 ms render.frame CPU budget; measureBudget corrects
    // for busy CI runners and fails at 10x budget = 10 ms per #1035 / #1039).
    const coastM = new Uint8Array(n * n);
    const coastH = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    for (let iy = 0; iy < n; iy++) {
      for (let ix = 0; ix < n; ix++) {
        coastM[iy * n + ix] = ix < 24 ? 0 : ix < 40 ? 1 : 2;
      }
    }
    for (let gy = 0; gy < TILE_HEIGHT_SAMPLES; gy++) {
      for (let gx = 0; gx < TILE_HEIGHT_SAMPLES; gx++) {
        coastH[gy * TILE_HEIGHT_SAMPLES + gx] = gx < 25 ? -30 : (gx - 25) * 2;
      }
    }
    const coastTile: TileData = {
      key: { level: 2, ts: 0, tu: 0 },
      ringKey: 'r',
      heights: coastH,
      material: coastM,
      minH: -30,
      maxH: 84,
    };
    const tBufs = makeBuffers();
    const m = await measureBudget(
      () =>
        bakeTerrainLayer(
          coastTile,
          0,
          linearPalette,
          paletteBytes,
          paletteU32,
          tBufs.heightScratch,
          tBufs.slopeScratch,
          tBufs.materialScratch,
          tBufs.materialScratchU32,
        ),
      { warmups: 2 },
    );
    console.log(
      `[cache.test] mixed coastal tile bake: best=${m.ms.toFixed(3)} ms, ${m.normalisedMs.toFixed(3)} ms after runner factor ${m.runnerFactor.toFixed(2)} (real budget 1.0 ms)`,
    );
    expect(m.normalisedMs).toBeLessThan(10);
  });

  it('guards UploadBudget, TileLayerPool, GpuTileCache, and slope baking against non-finite inputs (#691)', () => {
    // UploadBudget rejects NaN/negative bytes and non-finite limits without disabling the cap.
    const budget = new UploadBudget(Number.NaN);
    expect(budget.limitBytes).toBe(0);
    budget.setLimit(1024);
    expect(budget.canConsume(Number.NaN)).toBe(false);
    expect(budget.tryConsume(Number.NaN)).toBe(false);
    expect(budget.tryConsume(-500)).toBe(false);
    expect(budget.usedBytes).toBe(0);
    expect(budget.tryConsume(512)).toBe(true);
    expect(budget.tryConsume(600)).toBe(false);
    expect(budget.usedBytes).toBe(512);

    // qualityTerrainConfig & TileLayerPool sanitize non-finite capacity and frames.
    expect(qualityTerrainConfig('high', Number.NaN).capacity).toBe(256);
    const pool = new TileLayerPool(Number.NaN);
    expect(pool.capacity).toBe(1);
    const t0 = fakeTile({ level: 0, ts: 0, tu: 0 });
    expect(pool.allocate(t0, Number.NaN)).toBeNull();
    const s0 = pool.allocate(t0, 1);
    expect(s0).not.toBeNull();
    // Touching with NaN must not permanently pin the slot.
    pool.touch(t0.key, t0.ringKey, Number.NaN);
    expect(s0?.lastUsedFrame).toBe(1);
    const s1 = pool.allocate(fakeTile({ level: 0, ts: 1, tu: 0 }), 2);
    expect(s1).not.toBeNull();
    // Non-finite minH/maxH must not poison known bounds cache.
    const badH = fakeTile({ level: 0, ts: 2, tu: 0 });
    badH.minH = Number.NaN;
    badH.maxH = Number.POSITIVE_INFINITY;
    const s2 = pool.allocate(badH, 3);
    expect(s2?.minH).toBe(0);
    expect(s2?.maxH).toBe(0);
    const outBounds: [number, number] = [0, 0];
    expect(pool.getKnownHeightBounds(badH.key, badH.ringKey, outBounds)).toBe(false);

    // GpuTileCache destroys already-created textures on partial creation failure & validates layer.
    const origTexUsage = (
      globalThis as { GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number } }
    ).GPUTextureUsage;
    (
      globalThis as { GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number } }
    ).GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2 };
    try {
      const destroyed: string[] = [];
      let failOnThird = true;
      let createCalls = 0;
      const mockDevice = {
        limits: { maxTextureArrayLayers: 64 },
        queue: { writeTexture: () => {} },
        createTexture(desc: { label?: string }) {
          createCalls++;
          if (failOnThird && createCalls === 3) {
            throw new Error('simulated OOM');
          }
          const label = desc.label ?? `tex-${createCalls}`;
          return {
            createView: () => ({}),
            destroy: () => destroyed.push(label),
          };
        },
      } as unknown as GPUDevice;

      expect(
        () =>
          new GpuTileCache(mockDevice, {
            capacity: 4,
            uploadBytesPerFrame: 1024,
          }),
      ).toThrow('simulated OOM');
      expect(destroyed).toEqual(['terrain heights', 'terrain slopes']);

      failOnThird = false;
      const cache = new GpuTileCache(mockDevice, {
        capacity: 4.9,
        uploadBytesPerFrame: 1024,
      });
      expect(cache.capacity).toBe(4);
      expect(() => cache.uploadLayer(-1, t0)).toThrow(RangeError);
      expect(() => cache.uploadLayer(4, t0)).toThrow(RangeError);
      expect(() => cache.uploadLayer(1.5, t0)).toThrow(RangeError);
      cache.destroy();
    } finally {
      (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = origTexUsage;
    }

    // NaN heights clamp to finite zero slopes instead of encoding half-NaN.
    const nanTile = fakeTile({ level: 0, ts: 0, tu: 0 }, 'r', 10);
    nanTile.heights[TILE_HEIGHT_SAMPLES + 1] = Number.NaN;
    const linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteU32 = new Uint32Array(paletteBytes.buffer);
    packTerrainMaterials(DEFAULT_TERRAIN_MATERIALS, linearPalette);
    packTerrainMaterialsRgba8Srgb(DEFAULT_TERRAIN_MATERIALS, paletteBytes);
    const heightScratch = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const slopeScratch = new Uint16Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);
    const materialScratch = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4);
    const materialScratchU32 = new Uint32Array(materialScratch.buffer);
    bakeTerrainLayer(
      nanTile,
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      heightScratch,
      slopeScratch,
      materialScratch,
      materialScratchU32,
      WATER_LEVEL_M,
      1,
      true,
    );
    // IEEE-754 fp16 NaN has exponent 0x7c00 and non-zero mantissa.
    for (let i = 0; i < slopeScratch.length; i++) {
      const bits = slopeScratch[i] as number;
      expect((bits & 0x7c00) === 0x7c00 && (bits & 0x03ff) !== 0).toBe(false);
    }
  });

  it('preserves submerged coastal depths on mixed M1 tiles while clamping elevated water texels to sentinelM (#1055)', () => {
    const linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
    const paletteU32 = new Uint32Array(paletteBytes.buffer);
    packTerrainMaterials(DEFAULT_TERRAIN_MATERIALS, linearPalette);
    packTerrainMaterialsRgba8Srgb(DEFAULT_TERRAIN_MATERIALS, paletteBytes);

    const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(20);
    const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(2);
    // Submerged ocean texel at (10, 10) -> rawH = -24 m; elevated river texel at (20, 20) -> rawH = +300 m.
    heights[11 * TILE_HEIGHT_SAMPLES + 11] = -24;
    material[10 * TILE_MATERIAL_SAMPLES + 10] = 0;
    heights[21 * TILE_HEIGHT_SAMPLES + 21] = 300;
    material[20 * TILE_MATERIAL_SAMPLES + 20] = 0;

    const tile: TileData = {
      key: { level: 0, ts: 0, tu: 0 },
      ringKey: 'r',
      heights,
      material,
      minH: -24,
      maxH: 300,
    };
    const heightScratch = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const slopeScratch = new Uint16Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);
    const materialScratch = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4);
    const materialScratchU32 = new Uint32Array(materialScratch.buffer);

    const baked = bakeTerrainLayer(
      tile,
      0,
      linearPalette,
      paletteBytes,
      paletteU32,
      heightScratch,
      slopeScratch,
      materialScratch,
      materialScratchU32,
      WATER_LEVEL_M,
      1,
      false,
    );
    expect(baked[11 * TILE_HEIGHT_SAMPLES + 11]).toBeCloseTo(-24, 5);
    expect(baked[21 * TILE_HEIGHT_SAMPLES + 21]).toBeCloseTo(-0.001, 5);
    expect(baked[5 * TILE_HEIGHT_SAMPLES + 5]).toBeCloseTo(20, 5);
  });

  it('defers texture-array destruction across two frames on reconfigure() and flushes cleanly on destroy() (#1241)', () => {
    const origTexUsage = (
      globalThis as { GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number } }
    ).GPUTextureUsage;
    (
      globalThis as { GPUTextureUsage?: { TEXTURE_BINDING: number; COPY_DST: number } }
    ).GPUTextureUsage = { TEXTURE_BINDING: 4, COPY_DST: 2 };
    try {
      const destroyed: string[] = [];
      let batch = 0;
      let texInBatch = 0;
      let failNext = false;
      const mockDevice = {
        limits: { maxTextureArrayLayers: 256 },
        queue: { writeTexture: () => {} },
        createTexture(desc: { label?: string }) {
          if (failNext) {
            throw new Error('reconfigure OOM');
          }
          if (texInBatch === 3) {
            batch++;
            texInBatch = 0;
          }
          texInBatch++;
          const id = `${desc.label ?? 'tex'}#${batch}`;
          return {
            createView: () => ({ id }),
            destroy: () => destroyed.push(id),
          };
        },
      } as unknown as GPUDevice;

      const enc1 = { id: 'enc1' } as unknown as GPUCommandEncoder;
      const enc2 = { id: 'enc2' } as unknown as GPUCommandEncoder;
      const enc3 = { id: 'enc3' } as unknown as GPUCommandEncoder;
      const enc4 = { id: 'enc4' } as unknown as GPUCommandEncoder;

      const cache = new GpuTileCache(mockDevice, { capacity: 16, uploadBytesPerFrame: 1024 });
      expect(cache.generation).toBe(0);
      expect(cache.retiredTextureCount).toBe(0);

      // Frame 1 (enc1): flushRetired runs first, then quality toggle reconfigures capacity 16 -> 8.
      // Batch #0 textures must NOT be destroyed mid-encoder while enc1 is still recording.
      cache.flushRetired(enc1);
      cache.reconfigure({ capacity: 8, uploadBytesPerFrame: 1024 });
      expect(cache.capacity).toBe(8);
      expect(cache.generation).toBe(1);
      expect(destroyed).toEqual([]);
      expect(cache.retiredTextureCount).toBe(3);

      // Same-encoder duplicate flush is a no-op so batch #0 stays alive through enc1 submit.
      cache.flushRetired(enc1);
      expect(destroyed).toEqual([]);
      expect(cache.retiredTextureCount).toBe(3);

      // Frame 2 (enc2): promotes batch #0 to prev slot (still alive); back-to-back toggle 8 -> 16
      // retires batch #1 into now slot while keeping both batch #0 and batch #1 alive for enc2.
      cache.flushRetired(enc2);
      expect(destroyed).toEqual([]);
      expect(cache.retiredTextureCount).toBe(3);
      cache.reconfigure({ capacity: 16, uploadBytesPerFrame: 1024 });
      expect(cache.generation).toBe(2);
      expect(destroyed).toEqual([]);
      expect(cache.retiredTextureCount).toBe(6);

      // Frame 3 (enc3): batch #0 is destroyed after surviving two encoders; batch #1 moves to prev.
      cache.flushRetired(enc3);
      expect(destroyed).toEqual(['terrain heights#0', 'terrain slopes#0', 'terrain materials#0']);
      expect(cache.retiredTextureCount).toBe(3);

      // OOM during reconfigure() must leave active batch #2 and retired batch #1 untouched.
      failNext = true;
      expect(() => cache.reconfigure({ capacity: 4, uploadBytesPerFrame: 1024 })).toThrow(
        'reconfigure OOM',
      );
      failNext = false;
      expect(cache.capacity).toBe(16);
      expect(cache.generation).toBe(2);
      expect(cache.retiredTextureCount).toBe(3);

      // Frame 4 (enc4): drains batch #1.
      cache.flushRetired(enc4);
      expect(destroyed).toEqual([
        'terrain heights#0',
        'terrain slopes#0',
        'terrain materials#0',
        'terrain heights#1',
        'terrain slopes#1',
        'terrain materials#1',
      ]);
      expect(cache.retiredTextureCount).toBe(0);

      // Queue one more retirement and verify destroy() flushes active + retired and is idempotent.
      cache.reconfigure({ capacity: 8, uploadBytesPerFrame: 1024 });
      expect(cache.retiredTextureCount).toBe(3);
      cache.destroy();
      cache.destroy();
      expect(cache.retiredTextureCount).toBe(0);
      expect(destroyed).toContain('terrain heights#2');
      expect(destroyed).toContain('terrain heights#3');
      expect(destroyed).toHaveLength(12);
    } finally {
      (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = origTexUsage;
    }
  });

  it('caches and bilinearly interpolates uploaded CPU terrain heights and resets on clear/reconfigure/destroy (#3153)', () => {
    const origTexUsage = (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage;
    (
      globalThis as { GPUTextureUsage: { TEXTURE_BINDING: number; COPY_DST: number } }
    ).GPUTextureUsage = {
      TEXTURE_BINDING: 4,
      COPY_DST: 2,
    };
    try {
      const mockDevice = {
        limits: { maxTextureArrayLayers: 16 },
        queue: { writeTexture: () => {} },
        createTexture: () => ({ createView: () => ({}), destroy: () => {} }),
      } as unknown as GPUDevice;
      const cache = new GpuTileCache(mockDevice, { capacity: 4, uploadBytesPerFrame: 1024 });

      // Before upload, every layer returns null cleanly.
      expect(cache.sampleLayerHeight(0, 0.5, 0.5)).toBeNull();
      expect(cache.sampleLayerHeight(-1, 0.5, 0.5)).toBeNull();
      expect(cache.sampleLayerHeight(4, 0.5, 0.5)).toBeNull();

      // Upload a sloped tile h(ix, iy) = 10 + ix * 2 + iy * 4 across interior [1..65].
      const tile = fakeTile({ level: 0, ts: 0, tu: 0 }, 'ring-1', 0);
      for (let iy = 0; iy < TILE_HEIGHT_SAMPLES; iy++) {
        for (let ix = 0; ix < TILE_HEIGHT_SAMPLES; ix++) {
          tile.heights[iy * TILE_HEIGHT_SAMPLES + ix] = 10 + (ix - 1) * 2 + (iy - 1) * 4;
        }
      }
      tile.minH = 10;
      tile.maxH = 400;
      const slot = cache.pool.allocate(tile, 1);
      expect(slot).not.toBeNull();
      if (!slot) throw new Error('expected allocated slot');
      cache.uploadLayer(slot.layer, tile);

      // Exact bilinear interpolation matching terrain.wgsl (1..65 interior grid):
      // normS = 0.25 -> gx = 17 -> ix = 16; normU = 0.5 -> gy = 33 -> iy = 32 -> 10 + 16*2 + 32*4 = 170
      expect(cache.sampleLayerHeight(slot.layer, 0.25, 0.5)).toBeCloseTo(170, 4);
      // Fractional midpoint sample (normS = 0.5 / 64 -> x = 0.5, normU = 0.5 / 64 -> y = 0.5 -> 13.0)
      expect(cache.sampleLayerHeight(slot.layer, 0.5 / 64, 0.5 / 64)).toBeCloseTo(13, 4);
      expect(cache.sampleLayerHeight(slot.layer, Number.NaN, 0.5)).toBeNull();

      cache.clear();
      expect(cache.sampleLayerHeight(slot.layer, 0.25, 0.5)).toBeNull();

      cache.uploadLayer(0, tile);
      expect(cache.sampleLayerHeight(0, 0.25, 0.5)).toBeCloseTo(170, 4);
      cache.reconfigure({ capacity: 8, uploadBytesPerFrame: 1024 });
      expect(cache.sampleLayerHeight(0, 0.25, 0.5)).toBeNull();

      cache.uploadLayer(0, tile);
      cache.destroy();
      expect(cache.sampleLayerHeight(0, 0.25, 0.5)).toBeNull();
    } finally {
      (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = origTexUsage;
    }
  });

  it('softens isolated 1-texel spikes cleanly while preserving tile-edge seams, ocean/shore, and planar slopes (#6183)', () => {
    const src = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    const dst = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);

    // 1. Planar tilted slope has zero cusp excess -> returns src directly with zero modification.
    for (let iy = 0; iy < TILE_HEIGHT_SAMPLES; iy++) {
      for (let ix = 0; ix < TILE_HEIGHT_SAMPLES; ix++) {
        src[iy * TILE_HEIGHT_SAMPLES + ix] = 10 + ix * 1.5 + iy * 0.75;
      }
    }
    expect(softenPointyRenderHeights(src, dst, 4, WATER_LEVEL_M)).toBe(src);

    // 2. Sharp +40 m 1-texel spike at interior (33, 33) and shared border vertex (ix=65 / neighbor ix=1).
    src.fill(20);
    src[33 * TILE_HEIGHT_SAMPLES + 33] = 60;
    // Place an identical ridge spike straddling tile boundary: east tile edge ix=65 of left tile === ix=1 of right tile.
    src[20 * TILE_HEIGHT_SAMPLES + 65] = 44;
    const rightTile = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES).fill(20);
    const rightDst = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
    rightTile[20 * TILE_HEIGHT_SAMPLES + 1] = 44;

    const leftOut = softenPointyRenderHeights(src, dst, 4, WATER_LEVEL_M);
    const rightOut = softenPointyRenderHeights(rightTile, rightDst, 4, WATER_LEVEL_M);
    expect(leftOut).toBe(dst);
    expect(leftOut[33 * TILE_HEIGHT_SAMPLES + 33]).toBeLessThan(30);
    expect(leftOut[33 * TILE_HEIGHT_SAMPLES + 33]).toBeGreaterThanOrEqual(20);
    // Bit-exact seam match across tile edge (left ix=65 === right ix=1) without mutating caller src.
    expect(leftOut[20 * TILE_HEIGHT_SAMPLES + 65]).toBe(rightOut[20 * TILE_HEIGHT_SAMPLES + 1]);
    expect(src[33 * TILE_HEIGHT_SAMPLES + 33]).toBe(60);
  });

  it('re-syncs slopeTex with softened render heights on crest-modified tiles (#6383)', () => {
    const decodeHalf = (h: number): number => {
      const sign = (h & 0x8000) !== 0 ? -1 : 1;
      const exp = (h >>> 10) & 0x1f;
      const mant = h & 0x03ff;
      if (exp === 0) return sign * (mant / 1024) * 2 ** -14;
      if (exp === 0x1f) return mant === 0 ? sign * Number.POSITIVE_INFINITY : Number.NaN;
      return sign * (1 + mant / 1024) * 2 ** (exp - 15);
    };

    const origTexUsage = (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage;
    (
      globalThis as { GPUTextureUsage: { TEXTURE_BINDING: number; COPY_DST: number } }
    ).GPUTextureUsage = {
      TEXTURE_BINDING: 4,
      COPY_DST: 2,
    };
    try {
      let uploadedSlopeCopy: Uint16Array | null = null;
      let uploadedHeightCopy: Float32Array | null = null;

      const mockDevice = {
        limits: { maxTextureArrayLayers: 16 },
        queue: {
          writeTexture: (
            dest: { texture: { format?: string } },
            data: ArrayBuffer,
            layout: { offset?: number },
          ) => {
            const off = layout.offset ?? 0;
            if (dest.texture.format === 'rg16float') {
              uploadedSlopeCopy = new Uint16Array(
                data.slice(off, off + TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4),
              );
            } else if (dest.texture.format === 'r32float') {
              uploadedHeightCopy = new Float32Array(
                data.slice(off, off + TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES * 4),
              );
            }
          },
        },
        createTexture: (desc: { format?: string }) => ({
          format: desc.format,
          createView: () => ({}),
          destroy: () => {},
        }),
      } as unknown as GPUDevice;

      // Mixed coastal tile with a sharp +40 m 1-texel spike at (ix=33, iy=33) surrounded by flat 20 m
      // dry rock and submerged water texels along the west edge (ix=0..10).
      const tile = fakeTile({ level: 0, ts: 0, tu: 0 }, 'ring-sync', 20);
      tile.material.fill(3);
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        for (let ix = 0; ix < 10; ix++) {
          tile.material[iy * TILE_MATERIAL_SAMPLES + ix] = 0;
          tile.heights[(iy + 1) * TILE_HEIGHT_SAMPLES + (ix + 1)] = -6;
        }
      }
      tile.heights[33 * TILE_HEIGHT_SAMPLES + 33] = 60;
      tile.minH = -6;
      tile.maxH = 60;

      const cache = new GpuTileCache(mockDevice, { capacity: 4, uploadBytesPerFrame: 1024 });
      cache.uploadLayer(0, tile);

      expect(uploadedHeightCopy).not.toBeNull();
      expect(uploadedSlopeCopy).not.toBeNull();
      if (!uploadedHeightCopy || !uploadedSlopeCopy) throw new Error('missing uploads');

      const softenedPeakH = uploadedHeightCopy[33 * TILE_HEIGHT_SAMPLES + 33] as number;
      expect(softenedPeakH).toBeLessThan(30);

      // Neighbor slope texel directly west of the softened peak (`slopeTex` ix=31, iy=32 -> `heights` ix=32, iy=33)
      // must reflect the softened peak height `(softenedPeakH - 20) / (2 * stepM)` rather than raw `(60 - 20) / 2 = 20`.
      const westNeighborSlopeIdx = (32 * TILE_MATERIAL_SAMPLES + 31) * 2;
      const uploadedDhDs = decodeHalf(uploadedSlopeCopy[westNeighborSlopeIdx] as number);
      expect(uploadedDhDs).toBeCloseTo((softenedPeakH - 20) * 0.5, 2);
      expect(uploadedDhDs).toBeLessThan(5);

      // Submerged water texels stay at (0, 0) slope in default !preserveSeabed mode.
      const waterTexelIdx = (32 * TILE_MATERIAL_SAMPLES + 2) * 2;
      expect(uploadedSlopeCopy[waterTexelIdx]).toBe(0);
      expect(uploadedSlopeCopy[waterTexelIdx + 1]).toBe(0);

      // Elevated waterfall river texels (h=+300 m tagged waterId=0) preserve original bank slopes without cliff artifacts.
      const riverBankTile = fakeTile({ level: 0, ts: 1, tu: 0 }, 'ring-sync-river', 300);
      riverBankTile.material.fill(3);
      for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
        for (let ix = 0; ix < 10; ix++) {
          riverBankTile.material[iy * TILE_MATERIAL_SAMPLES + ix] = 0;
        }
      }
      riverBankTile.heights[33 * TILE_HEIGHT_SAMPLES + 33] = 340;
      riverBankTile.minH = 300;
      riverBankTile.maxH = 340;
      uploadedSlopeCopy = null;
      cache.uploadLayer(1, riverBankTile);
      if (!uploadedSlopeCopy) throw new Error('missing riverBank upload');
      const bankNextToRiverIdx = (32 * TILE_MATERIAL_SAMPLES + 10) * 2;
      expect(decodeHalf(uploadedSlopeCopy[bankNextToRiverIdx] as number)).toBeCloseTo(0, 4);

      // Unchanged planar height buffer short-circuits syncSoftenedLayerSlopes without touching slopeScratch.
      const slopeScratch = new Uint16Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);
      expect(
        syncSoftenedLayerSlopes(tile.heights, tile.heights, tile, 0, false, true, slopeScratch),
      ).toBe(false);
    } finally {
      (globalThis as { GPUTextureUsage?: unknown }).GPUTextureUsage = origTexUsage;
    }
  });
});
