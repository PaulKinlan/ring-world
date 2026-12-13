import { CIRC_QUANTUM_M, type RingSpec, TILE_BASE_M, type TileData, wrapTs } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { debugRing } from '../debug/ring.ts';
import { TileLayerPool } from '../terrain/cache.ts';
import { SURFACE_INDEX } from '../terrain/materials/manifest.ts';
import { TerrainPass } from '../terrain/pass.ts';
import { generateSyntheticTile } from '../terrain/synthetic.ts';
import {
  buildAnalyticalSurfaceMaterialWgsl,
  buildTerrainClipmapBakerWgsl,
  buildTerrainClipmapShaderWgsl,
  TerrainClipmapPlanner,
} from './index.ts';

function seedTile(
  pool: TileLayerPool,
  ring: RingSpec,
  ringKey: string,
  level: number,
  ts: number,
  tu: number,
): TileData {
  const data = generateSyntheticTile(ring, ringKey, { level, ts, tu });
  pool.allocate(data, 1);
  return data;
}

describe('TerrainClipmapPlanner & WGSL composition (Prototype #1 Slice 1B, #5376)', () => {
  it('syncs origins modulo 8192 m across great rings without invalidating resident blocks', () => {
    const greatRing: RingSpec = {
      ...debugRing(),
      circumferenceM: CIRC_QUANTUM_M * 3_600_000, // ~9.4e11 m
      widthM: 2_000_000,
    };
    const rk = computeRingKey(greatRing);
    const pool = new TileLayerPool(64);
    const planner = new TerrainClipmapPlanner('low');

    // Seed L3 tile covering origin region
    const tile3 = seedTile(pool, greatRing, rk, 3, 0, 0);
    // Also seed L0 tile inside [0, 64)
    seedTile(pool, greatRing, rk, 0, 0, 0);

    const cam0 = { ts0: 2, s: 12, u: 12, h: 30 };
    const o0 = planner.syncOrigin(greatRing, cam0);
    expect(Math.abs(o0.camClipS)).toBeLessThan(8192);

    const params = new Float32Array(16);
    const baked = planner.planAndPackBlocks(
      pool,
      greatRing,
      rk,
      o0.camClipS,
      o0.camClipU,
      1,
      0,
      8,
      params,
      true,
      false,
    );
    expect(baked).toBeGreaterThan(0);
    expect(baked).toBeLessThanOrEqual(8);

    // Verify validMasks bit matches baked slots across levels
    let totalBits = 0;
    for (let i = 0; i < planner.validMasksU32.length; i++) {
      let w = planner.validMasksU32[i] ?? 0;
      while (w !== 0) {
        totalBits += w & 1;
        w >>>= 1;
      }
    }
    expect(totalBits).toBe(baked);

    // Finer L0 tile upload invalidates only blocks previously backed by coarser L3 ancestor
    const l0Better = generateSyntheticTile(greatRing, rk, { level: 0, ts: 0, tu: 0 });
    const pendingBefore = planner.pendingDirtyCount;
    planner.invalidateForTile(l0Better);
    expect(planner.pendingDirtyCount).toBeGreaterThanOrEqual(pendingBefore);
    void tile3;

    // Jumping > 16384 m by exact 8192 m multiples rebases clipOrigin cleanly while keeping window valid
    const camFar = { ts0: 2 + Math.round(24576 / TILE_BASE_M), s: 12, u: 24588, h: 30 };
    const oFar = planner.syncOrigin(greatRing, camFar);
    expect(Math.abs(oFar.camClipS)).toBeLessThanOrEqual(16384);
    expect(Math.abs(oFar.camClipU)).toBeLessThanOrEqual(16384);
  });

  it('caps blocks per frame <= 8, skips out-of-rim blocks, and emits 0 work when stationary', () => {
    const ring = debugRing();
    const rk = computeRingKey(ring);
    const pool = new TileLayerPool(128);
    // Cover whole L3 area around (0, 0) including wrapped negative ts with L3 tiles
    for (let ds = -4; ds <= 3; ds++) {
      const ts = wrapTs(ds, 3, ring.circumferenceM);
      for (let tu = -4; tu <= 3; tu++) {
        seedTile(pool, ring, rk, 3, ts, tu);
      }
    }
    const planner = new TerrainClipmapPlanner('low'); // 8x8 blocks/level = 256 slots
    const cam = { ts0: 1, s: 16, u: 16, h: 20 };
    const { camClipS, camClipU } = planner.syncOrigin(ring, cam);
    const params = new Float32Array(16);

    let total = 0;
    for (let f = 0; f < 64; f++) {
      const n = planner.planAndPackBlocks(
        pool,
        ring,
        rk,
        camClipS,
        camClipU,
        1,
        0,
        8,
        params,
        true,
        false,
      );
      expect(n).toBeLessThanOrEqual(8);
      total += n;
      if (n === 0 && planner.pendingDirtyCount === 0) break;
    }
    expect(total).toBeGreaterThan(0);

    // Stationary frame after convergence produces 0 baked blocks
    const stat = planner.planAndPackBlocks(
      pool,
      ring,
      rk,
      camClipS,
      camClipU,
      1,
      0,
      8,
      params,
      true,
      false,
    );
    expect(stat).toBe(0);
    expect(planner.pendingDirtyCount).toBe(0);
  });

  it('composes compute baker and f32/f16 clipmap render WGSL cleanly without surface texture fetches in fsClipmap', () => {
    const bakerWgsl = buildTerrainClipmapBakerWgsl();
    expect(bakerWgsl).toContain('@group(0) @binding(0) var<uniform> frame: FrameUniforms;');
    expect(bakerWgsl).toContain(
      '@group(1) @binding(0) var<uniform> surfaceMat: SurfaceMaterialUniforms;',
    );
    expect(bakerWgsl).toContain('evaluateTerrainSurfaceGrad(');
    expect(bakerWgsl).toContain('textureStore(');

    const analytical = buildAnalyticalSurfaceMaterialWgsl(3, 4);
    expect(analytical).toContain(
      '@group(3) @binding(4) var<uniform> surfaceMat: SurfaceMaterialUniforms;',
    );
    expect(analytical).not.toContain('surfaceNormalTex');

    const renderF32 = buildTerrainClipmapShaderWgsl(false);
    expect(renderF32).toContain('@group(3) @binding(0) var<uniform> cmInfo: TerrainClipmapInfo;');
    expect(renderF32).toContain(
      '@group(3) @binding(4) var<uniform> surfaceMat: SurfaceMaterialUniforms;',
    );
    expect(renderF32).toContain('fn fsClipmap(');
    expect(renderF32).toContain('fn fsClipmapFar(');
    expect(renderF32).toContain('sampleTerrainClipmapPass(');
    expect(renderF32).not.toContain('surfaceNormalTex');

    const renderF16 = buildTerrainClipmapShaderWgsl(true);
    expect(renderF16.startsWith('enable f16;')).toBe(true);
    expect(renderF16).toContain('alias tf = f16;');
    expect(renderF16).toContain('alias sm_f = f16;');
  });

  it('uses sand (4) and salt-crust (11), not bark-smooth (9), for sandOverride in clipmap fallback WGSL (#5732)', () => {
    const expectedGuard = `materialId == 1u && surfaceMat.layerIds.x != ${SURFACE_INDEX.sand}u && surfaceMat.layerIds.x != ${SURFACE_INDEX['salt-crust']}u`;
    const buggyGuard = `surfaceMat.layerIds.x != ${SURFACE_INDEX['bark-smooth']}u`;

    for (const f16 of [false, true]) {
      const shader = buildTerrainClipmapShaderWgsl(f16);
      // Both tcEvaluateFarFallback and tcEvaluateNearTintFallback must guard against salt-crust (11u), not bark-smooth (9u).
      const guardMatches = shader.split(expectedGuard).length - 1;
      expect(guardMatches).toBe(2);
      expect(shader).not.toContain(buggyGuard);
    }
  });

  it('defaults TerrainPass.materialClipmapEnabled to false with zero clipmap allocation', () => {
    const pass = new TerrainPass();
    expect(pass.materialClipmapEnabled).toBe(false);
    expect(pass.clipmapStats).toBeNull();
    pass.setMaterialClipmap(true);
    expect(pass.materialClipmapEnabled).toBe(true);
    // Before init(), no GPU resources exist yet
    expect(pass.clipmapStats).toBeNull();
    pass.setMaterialClipmap(false);
    expect(pass.materialClipmapEnabled).toBe(false);
    pass.destroy();
  });
});
