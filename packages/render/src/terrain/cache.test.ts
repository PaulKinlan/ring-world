import {
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  bakeTerrainLayer,
  qualityTerrainConfig,
  TILE_UPLOAD_BYTES,
  TileLayerPool,
  UploadBudget,
  WATER_LEVEL_M,
} from './cache.ts';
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
});
