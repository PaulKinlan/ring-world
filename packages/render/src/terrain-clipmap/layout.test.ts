import { describe, expect, it } from 'vitest';
import {
  CLIPMAP_BAKE_PARAMS_BYTES,
  CLIPMAP_BAKE_PARAMS_FLOATS,
  CLIPMAP_BLOCK_TEXELS,
  CLIPMAP_FADE_END,
  CLIPMAP_FADE_START,
  CLIPMAP_HIGH_SIZE,
  CLIPMAP_LEVEL_COUNT,
  CLIPMAP_LOW_SIZE,
  CLIPMAP_SAMPLE_INFO_BYTES,
  CLIPMAP_TEXEL_METRES,
  clipmapSizeForTier,
  computeToroidalUvCpu,
  createClipmapPlannerState,
  DEFAULT_MAX_BLOCKS_PER_FRAME,
  evalClipmapTerrainCpu,
  packClipmapBakeParams,
  packClipmapSampleInfo,
  planClipmapUpdate,
  resetClipmapPlannerState,
  selectClipmapLevelCpu,
  TERRAIN_CLIPMAP_BAKER_WGSL,
  TERRAIN_CLIPMAP_SAMPLE_WGSL,
  TerrainMaterialClipmap,
  wrapToroidalIndex,
} from './index.ts';

describe('TerrainMaterialClipmap toroidal layout & amortization (#5376, #5374)', () => {
  it('computes wrap-safe toroidal coordinates across positive and negative boundaries', () => {
    expect(clipmapSizeForTier('high')).toBe(CLIPMAP_HIGH_SIZE);
    expect(clipmapSizeForTier('low')).toBe(CLIPMAP_LOW_SIZE);
    expect(CLIPMAP_LEVEL_COUNT).toBe(4);
    expect(CLIPMAP_TEXEL_METRES).toEqual([0.125, 0.5, 2.0, 8.0]);
    expect(CLIPMAP_BLOCK_TEXELS).toBe(64);
    expect(CLIPMAP_BAKE_PARAMS_BYTES).toBe(CLIPMAP_BAKE_PARAMS_FLOATS * 4);
    expect(CLIPMAP_SAMPLE_INFO_BYTES).toBe(80);

    expect(wrapToroidalIndex(-1, 16)).toBe(15);
    expect(wrapToroidalIndex(16, 16)).toBe(0);
    expect(wrapToroidalIndex(33, 16)).toBe(1);

    const [uNeg, vNeg] = computeToroidalUvCpu(-0.125, -0.5, 128);
    expect(uNeg).toBeCloseTo(127.875 / 128, 6);
    expect(vNeg).toBeCloseTo(127.5 / 128, 6);
    const [uZero] = computeToroidalUvCpu(128.0, 0, 128);
    expect(uZero).toBe(0);
  });

  it('enforces maxBlocksPerFrame amortization across teleport & 150 m/s flight, then drops to 0 when stationary', () => {
    const state = createClipmapPlannerState('low'); // 512x512 = 8x8 blocks * 4 levels = 256 blocks total
    let totalBaked = 0;
    let frames = 0;

    // Initial convergence from cold start must strictly obey <= 8 blocks/frame
    while (frames < 100) {
      const plan = planClipmapUpdate(state, 100, 200, DEFAULT_MAX_BLOCKS_PER_FRAME);
      expect(plan.dirtyBlocks.length).toBeLessThanOrEqual(DEFAULT_MAX_BLOCKS_PER_FRAME);
      totalBaked += plan.dirtyBlocks.length;
      frames++;
      if (plan.pendingDirtyCount === 0) break;
    }
    expect(totalBaked).toBe(256);

    // Coarsest fallback level (L=3) converges first
    const cold = createClipmapPlannerState('low');
    const firstBatch = planClipmapUpdate(cold, 0, 0, 8);
    expect(firstBatch.dirtyBlocks.every((b) => b.level === 3)).toBe(true);

    // Subsequent stationary frames execute ZERO block updates
    const stat1 = planClipmapUpdate(state, 100, 200, DEFAULT_MAX_BLOCKS_PER_FRAME);
    const stat2 = planClipmapUpdate(state, 100.1, 200.1, DEFAULT_MAX_BLOCKS_PER_FRAME);
    expect(stat1.dirtyBlocks).toHaveLength(0);
    expect(stat1.stationary).toBe(true);
    expect(stat2.dirtyBlocks).toHaveLength(0);
    expect(stat2.stationary).toBe(true);

    // 150 m/s flight (2.5 m/frame @ 60 Hz) never exceeds maxBlocksPerFrame
    let s = 100;
    let peakBatch = 0;
    for (let f = 0; f < 40; f++) {
      s += 2.5;
      const p = planClipmapUpdate(state, s, 200, DEFAULT_MAX_BLOCKS_PER_FRAME);
      expect(p.dirtyBlocks.length).toBeLessThanOrEqual(DEFAULT_MAX_BLOCKS_PER_FRAME);
      peakBatch = Math.max(peakBatch, p.dirtyBlocks.length);
    }
    expect(peakBatch).toBeGreaterThan(0);

    // Reset + resize to High swaps cleanly back to full pending count
    resetClipmapPlannerState(state, 'high');
    expect(state.size).toBe(1024);
    expect(state.pendingDirtyCount).toBe(16 * 16 * 4);
  });

  it('selects levels monotonically with smooth outer fade [0.80, 0.95] and packs valid uniforms', () => {
    const state = createClipmapPlannerState('low');
    for (let i = 0; i < 40; i++) {
      planClipmapUpdate(state, 0, 0, 8);
    }
    const summary = planClipmapUpdate(state, 0, 0, 8);
    const nearSel = selectClipmapLevelCpu(summary.levels, 5, 5);
    expect(nearSel.level).toBe(0);
    expect(nearSel.blendT).toBe(0);

    // Near outer edge of level 0 (halfExtent = 32 m): at 28.0 m normDist = 28/32 = 0.875 in (0.80, 0.95)
    const edgeSel = selectClipmapLevelCpu(
      summary.levels,
      28.0,
      0,
      CLIPMAP_FADE_START,
      CLIPMAP_FADE_END,
    );
    expect(edgeSel.level).toBe(0);
    expect(edgeSel.blendLevel).toBe(1);
    expect(edgeSel.blendT).toBeGreaterThan(0.1);
    expect(edgeSel.blendT).toBeLessThan(0.9);

    const midSel = selectClipmapLevelCpu(summary.levels, 90, 0);
    expect(midSel.level).toBe(1);

    const farSel = selectClipmapLevelCpu(summary.levels, 10000, 0);
    expect(farSel.level).toBe(3);
    expect(farSel.blendT).toBe(0);

    const f32 = new Float32Array(CLIPMAP_BAKE_PARAMS_FLOATS);
    const u32 = new Uint32Array(f32.buffer);
    const cold = createClipmapPlannerState('low');
    const bPlan = planClipmapUpdate(cold, 0, 0, 4);
    const packed = packClipmapBakeParams(f32, u32, bPlan.dirtyBlocks, {
      waterLevelM: 0,
      circumferenceM: 0,
      seed: 1,
    });
    expect(packed).toBe(4);
    const infoOut = new Float32Array(CLIPMAP_SAMPLE_INFO_BYTES / 4);
    packClipmapSampleInfo(infoOut, summary.levels);
    expect(infoOut[16]).toBeCloseTo(CLIPMAP_FADE_START, 5);
    expect(infoOut[17]).toBeCloseTo(CLIPMAP_FADE_END, 5);
    expect(infoOut[18]).toBe(4);
  });

  it('exposes clean WGSL snippets, CPU terrain parity evaluator, and uninitialized lifecycle guards', () => {
    expect(TERRAIN_CLIPMAP_BAKER_WGSL).toContain('@workgroup_size(8, 8, 1)');
    expect(TERRAIN_CLIPMAP_SAMPLE_WGSL).toContain('sampleTerrainClipmap');
    expect(TERRAIN_CLIPMAP_SAMPLE_WGSL).toContain('textureSampleGrad');
    const sampleTerrain = evalClipmapTerrainCpu(18.5, -11.25, 0, 0, 0);
    expect(sampleTerrain.normal[2]).toBeGreaterThan(0.1);
    expect(sampleTerrain.roughness).toBeGreaterThanOrEqual(0.05);

    const cm = new TerrainMaterialClipmap({ tier: 'low', maxBlocksPerFrame: 4 });
    expect(cm.tier).toBe('low');
    expect(cm.size).toBe(512);
    expect(cm.ready).toBe(false);
    expect(cm.stats().gpuBytes).toBe(512 * 512 * 4 * 4 * 2);
    cm.destroy();
  });
});
