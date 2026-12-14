// Unit tests for curvature-biased CDLOD refinement, tile curvature baking, and C1 slope WGSL (#5857).
import {
  CIRC_QUANTUM_M,
  deltaPosS,
  type RingPos,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_LEVELS,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  tileEdgeM,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { TileLayerPool } from './cache.ts';
import { CurvatureBiasScratch, computeTileGeometricCurvatureM } from './curvature-cdlod.ts';
import { TERRAIN_SHADER_F16_WGSL, TERRAIN_SHADER_WGSL } from './pass.ts';
import {
  createSelectScratch,
  type SelectedTile,
  type SelectParams,
  selectTilesInto,
} from './select.ts';

function sharesEdge(a: TileKey, b: TileKey, circumferenceM: number): boolean {
  const ea = tileEdgeM(a.level);
  const eb = tileEdgeM(b.level);
  const au0 = a.tu * ea;
  const au1 = au0 + ea;
  const bu0 = b.tu * eb;
  const bu1 = bu0 + eb;
  const posA: RingPos = { ts0: a.ts * (1 << a.level), s: 0, u: 0, h: 0 };
  const posB: RingPos = { ts0: b.ts * (1 << b.level), s: 0, u: 0, h: 0 };
  const ds = deltaPosS(posA, posB, circumferenceM);
  const touchS =
    Math.abs(ds - ea) < 1e-6 ||
    Math.abs(ds + eb) < 1e-6 ||
    Math.abs(ds - ea + circumferenceM) < 1e-6 ||
    Math.abs(ds + eb - circumferenceM) < 1e-6;
  const overlapS = Math.min(ea, ds + eb) - Math.max(0, ds) > 1e-6;
  const touchU = Math.abs(bu0 - au1) < 1e-6 || Math.abs(bu1 - au0) < 1e-6;
  const overlapU = Math.min(au1, bu1) - Math.max(au0, bu0) > 1e-6;
  return (touchS && overlapU) || (touchU && overlapS);
}

function assertAllCdlodInvariants(tiles: readonly SelectedTile[], params: SelectParams): void {
  const C = params.ring.circumferenceM;
  const dz = params.cam.h - params.refH;
  for (const a of tiles) {
    expect(a.morphStart).toBeGreaterThan(0);
    expect(a.morphEnd).toBeGreaterThan(a.morphStart);
    expect(a.morph).toBeGreaterThanOrEqual(0);
    expect(a.morph).toBeLessThanOrEqual(1);
  }
  for (let i = 0; i < tiles.length; i++) {
    for (let j = i + 1; j < tiles.length; j++) {
      const t1 = tiles[i] as SelectedTile;
      const t2 = tiles[j] as SelectedTile;
      if (!sharesEdge(t1.key, t2.key, C)) continue;
      const dLvl = Math.abs(t1.key.level - t2.key.level);
      expect(dLvl).toBeLessThanOrEqual(1);
      if (dLvl === 1) {
        const fine = t1.key.level < t2.key.level ? t1 : t2;
        const coarse = t1.key.level < t2.key.level ? t2 : t1;
        expect(coarse.distanceM).toBeGreaterThanOrEqual(fine.morphEnd - 1e-6);
        const ef = tileEdgeM(fine.key.level);
        const posF: RingPos = { ts0: fine.key.ts * (1 << fine.key.level), s: 0, u: 0, h: 0 };
        const ds0 = deltaPosS(params.cam, posF, C);
        const du0 = fine.key.tu * ef - params.cam.u;
        const maxCornerDist = Math.max(
          Math.hypot(ds0, du0, dz),
          Math.hypot(ds0 + ef, du0, dz),
          Math.hypot(ds0, du0 + ef, dz),
          Math.hypot(ds0 + ef, du0 + ef, dz),
        );
        expect(maxCornerDist).toBeLessThanOrEqual(coarse.morphStart + 1e-3);
      }
    }
  }
}

function makeFakeTile(key: TileKey, fn: (x: number, y: number) => number): TileData {
  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (let y = 0; y < TILE_HEIGHT_SAMPLES; y++) {
    for (let x = 0; x < TILE_HEIGHT_SAMPLES; x++) {
      const h = fn(x - 1, y - 1);
      heights[y * TILE_HEIGHT_SAMPLES + x] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
    }
  }
  return {
    key,
    ringKey: 'test-ring',
    heights,
    material: new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES).fill(1),
    minH,
    maxH,
  };
}

describe('curvature-biased CDLOD & C1 slope filtering (#5857)', () => {
  it('computes 0 curvature on flat/linear planes and positive deviation on curved ridges', () => {
    const flat = makeFakeTile({ level: 2, ts: 0, tu: 0 }, () => 12.5);
    expect(computeTileGeometricCurvatureM(flat.heights, flat.minH, flat.maxH)).toBe(0);

    const tilted = makeFakeTile({ level: 2, ts: 0, tu: 0 }, (x, y) => 4.2 * x + 1.7 * y);
    expect(computeTileGeometricCurvatureM(tilted.heights, tilted.minH, tilted.maxH)).toBeLessThan(
      1e-4,
    );

    const ridge = makeFakeTile(
      { level: 2, ts: 0, tu: 0 },
      (x, y) => 200 * Math.exp(-((x - 31) ** 2 + (y - 31) ** 2) / 6),
    );
    expect(computeTileGeometricCurvatureM(ridge.heights, ridge.minH, ridge.maxH)).toBeGreaterThan(
      5.0,
    );
  });

  it('caches tile curvature in TileLayerPool and remembers it across LRU eviction', () => {
    const pool = new TileLayerPool(2);
    const t0 = makeFakeTile(
      { level: 2, ts: 1, tu: 0 },
      (x, y) => 120 * Math.sin(x * 0.45) * Math.cos(y * 0.45),
    );
    const t1 = makeFakeTile({ level: 2, ts: 2, tu: 0 }, () => 0);
    const t2 = makeFakeTile({ level: 2, ts: 3, tu: 0 }, () => 5);
    pool.allocate(t0, 1);
    pool.allocate(t1, 2);
    pool.allocate(t2, 3); // evicts t0 from GPU layer, bounds + curvature remain remembered
    expect(pool.getKnownCurvatureByCoords(2, 1, 0, 'test-ring')).toBeGreaterThan(1.0);
    expect(pool.getKnownCurvatureByCoords(2, 2, 0, 'test-ring')).toBe(0);
  });

  it('coarsens flat oceans/plains and refines curved mountain ridges while preserving all CDLOD invariants', () => {
    const ring = debugRing(4 * CIRC_QUANTUM_M);
    const baseParams: SelectParams = {
      ring,
      cam: { ts0: 200, s: 10, u: 50, h: 45 },
      yaw: 0,
      pitch: -0.1,
      fovRad: 0.9,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: 'high',
      refH: 0,
      frustumCull: false,
      maxTiles: 512,
    };

    const scratchBase = createSelectScratch();
    const baseCount = selectTilesInto(baseParams, scratchBase);

    const scratchFlat = createSelectScratch();
    scratchFlat.curvature = new CurvatureBiasScratch();
    const flatCount = selectTilesInto({ ...baseParams, tileCurvature: () => 0 }, scratchFlat);
    expect(flatCount).toBeLessThan(baseCount);
    assertAllCdlodInvariants(scratchFlat.tiles.slice(0, flatCount), baseParams);

    const scratchRidge = createSelectScratch();
    const ridgeCount = selectTilesInto(
      {
        ...baseParams,
        tileCurvature: (level, ts) => (level >= 1 && (ts & 1) === 0 ? 18.0 : 0.0),
      },
      scratchRidge,
    );
    expect(ridgeCount).toBeLessThanOrEqual(512);
    assertAllCdlodInvariants(scratchRidge.tiles.slice(0, ridgeCount), baseParams);
  });

  it('maintains 2:1 balance, s-wrap continuity, and cap bounds across diverse heights and tight caps', () => {
    const ring = debugRing(4 * CIRC_QUANTUM_M);
    const tiles0 = ring.circumferenceM / TILE_BASE_M;
    const scratch = createSelectScratch();
    for (const h of [2, 120, 2400]) {
      for (const camTs of [0, tiles0 - 1, 100]) {
        const params: SelectParams = {
          ring,
          cam: { ts0: camTs, s: 18, u: -120, h },
          yaw: 0.3,
          pitch: -0.2,
          fovRad: 1.0,
          aspect: 16 / 9,
          viewportHeight: 1080,
          quality: 'high',
          refH: 0,
          frustumCull: true,
          maxTiles: 160,
          tileCurvature: (level, _ts, tu) =>
            level <= TILE_LEVELS - 2 ? (tu === 0 ? 14.0 : 0.0) : 0.0,
        };
        const n = selectTilesInto(params, scratch);
        expect(n).toBeGreaterThan(0);
        expect(n).toBeLessThanOrEqual(160);
        assertAllCdlodInvariants(scratch.tiles.slice(0, n), params);
      }
    }

    // Halfway round a 9.6e11 m Great Ring (`ts > 2^31`) must match `ts = 0` without 32-bit shift overflow.
    const greatRing = debugRing(9.6e11);
    const halfRingTs = Math.floor(greatRing.circumferenceM / TILE_BASE_M / 2);
    const greatScratch0 = createSelectScratch();
    const greatScratchHalf = createSelectScratch();
    const greatBase: Omit<SelectParams, 'cam'> = {
      ring: greatRing,
      yaw: 0,
      pitch: -0.45,
      fovRad: 1.1,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: 'high',
      refH: 0,
      frustumCull: true,
      maxTiles: 256,
      tileCurvature: (level, ts, tu) => ((ts + tu) % 4 === 0 && level >= 2 ? 12.0 : 0.0),
    };
    const n0 = selectTilesInto({ ...greatBase, cam: { ts0: 0, s: 2, u: 0, h: 90 } }, greatScratch0);
    const nHalf = selectTilesInto(
      { ...greatBase, cam: { ts0: halfRingTs, s: 2, u: 0, h: 90 } },
      greatScratchHalf,
    );
    expect(nHalf).toBe(n0);
    assertAllCdlodInvariants(greatScratchHalf.tiles.slice(0, nHalf), {
      ...greatBase,
      cam: { ts0: halfRingTs, s: 2, u: 0, h: 90 },
    });
  });

  it('includes C1 cubic slope filtering in both f32 and f16 terrain shaders with border pinning', () => {
    for (const wgsl of [TERRAIN_SHADER_WGSL, TERRAIN_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn sampleSlopeSmoothC1(');
      expect(wgsl).toContain('let edgePin = clamp(');
      expect(wgsl).toContain('slope = sampleSlopeSmoothC1(');
    }
  });

  it('includes apron-safe vertex cusp/spike smoothing and calm distant specular in terrain WGSL (#6183)', () => {
    for (const wgsl of [TERRAIN_SHADER_WGSL, TERRAIN_SHADER_F16_WGSL]) {
      expect(wgsl).toContain('fn loadSmoothTerrainHeight(');
      expect(wgsl).toContain('let farSpecCalm =');
      expect(wgsl).not.toContain('textureLoad(heightTex, vec2<i32>(ix0, iy0), l, 0).r');
    }
  });
});
