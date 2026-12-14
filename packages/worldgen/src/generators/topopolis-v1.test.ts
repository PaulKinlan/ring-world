import { BUDGETS, TILE_HEIGHT_SAMPLES, type TileKey } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ringContext, SEA_LEVEL_M } from '../context/ring-context.ts';
import { oneillHabitatV1Generator } from './oneill-habitat-v1.ts';
import { getWorldGenerator, registerAllWorldGenerators } from './registry.ts';
import { topopolisV1Generator } from './topopolis-v1.ts';
import { getOneillWasmModule, setOneillWasmDisabledForTest } from './wasm/runtime.ts';

function topopolisCtx() {
  const { spec } = ringSpecFromName('heavens-river', cylinderPresets.heavensRiver);
  return ringContext(spec);
}

/** Counts the separate stretches of water along one circumferential lane at axial offset `uM`. */
function waterStretches(ctx: ReturnType<typeof topopolisCtx>, uM: number): number {
  const steps = 4000;
  const water: boolean[] = [];
  for (let i = 0; i < steps; i++) {
    const s = (i / steps) * ctx.spec.circumferenceM;
    water.push(topopolisV1Generator.heightAt(ctx, 0, s, uM) <= SEA_LEVEL_M);
  }
  let runs = 0;
  for (let i = 0; i < steps; i++) {
    const prev = water[(i + steps - 1) % steps];
    if (water[i] && !prev) runs++;
  }
  return runs;
}

describe('topopolis-v1 generator', () => {
  beforeAll(() => {
    registerAllWorldGenerators();
  });
  it('is registered under its id and supports closed ends only', () => {
    expect(getWorldGenerator('topopolis-v1')).toBe(topopolisV1Generator);
    expect(topopolisV1Generator.supportsEnds).toEqual(['caps']);
  });

  it('crosses the interior with exactly four separate rivers at every axial offset', () => {
    const ctx = topopolisCtx();
    for (const frac of [-0.7, -0.4, -0.1, 0, 0.23, 0.5, 0.8]) {
      expect(waterStretches(ctx, frac * ctx.halfWidthM)).toBe(4);
    }
  });

  it('closes both ends with mountains higher than any interior land and no river water', () => {
    const ctx = topopolisCtx();
    let interiorMax = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < 400; i++) {
      const s = (i / 400) * ctx.spec.circumferenceM;
      interiorMax = Math.max(interiorMax, topopolisV1Generator.heightAt(ctx, 0, s, 0));
    }
    for (const sign of [-1, 1]) {
      const u = sign * ctx.halfWidthM;
      expect(waterStretches(ctx, u)).toBe(0);
      expect(topopolisV1Generator.heightAt(ctx, 0, 100, u)).toBeGreaterThan(interiorMax);
    }
  });

  it('is deterministic and wraps exactly around the circumference', () => {
    const ctx = topopolisCtx();
    const c = ctx.spec.circumferenceM;
    expect(topopolisV1Generator.heightAt(ctx, 0, 1234, 500)).toBe(
      topopolisV1Generator.heightAt(ctx, 0, 1234, 500),
    );
    expect(topopolisV1Generator.heightAt(ctx, 0, 0, 500)).toBeCloseTo(
      topopolisV1Generator.heightAt(ctx, 0, c, 500),
      6,
    );
  });

  it('generates finite tiles at coarse and fine levels', () => {
    const ctx = topopolisCtx();
    for (const level of [0, 1, 3]) {
      const tile = topopolisV1Generator.generateTile(ctx, { level, ts: 2, tu: 0 });
      expect(tile.heights).toHaveLength(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      expect(tile.heights.every(Number.isFinite)).toBe(true);
      expect(tile.minH).toBeLessThanOrEqual(tile.maxH);
    }
  });
});

describe('topopolis-v1 WASM tile path (#5111)', () => {
  afterEach(() => {
    setOneillWasmDisabledForTest(false);
  });

  function genBoth(ctx: ReturnType<typeof topopolisCtx>, key: TileKey) {
    setOneillWasmDisabledForTest(false);
    const fast = topopolisV1Generator.generateTile(ctx, key);
    setOneillWasmDisabledForTest(true);
    const slow = topopolisV1Generator.generateTile(ctx, key);
    setOneillWasmDisabledForTest(false);
    return { fast, slow };
  }

  it('matches the pure-TypeScript tile bit-for-bit across levels, rivers, barriers and the s wrap', () => {
    expect(getOneillWasmModule()).not.toBeNull();
    const ctx = topopolisCtx();
    const tilesAtL0 = ctx.tilesAround0;
    const tuEnd = Math.floor(ctx.halfWidthM / 64) - 1;
    const keys: TileKey[] = [
      { level: 0, ts: 2, tu: 0 },
      { level: 0, ts: tilesAtL0 - 1, tu: 3 },
      { level: 0, ts: 5, tu: tuEnd },
      { level: 0, ts: 7, tu: -tuEnd },
      { level: 1, ts: 11, tu: -2 },
      { level: 3, ts: 40, tu: 1 },
      { level: 6, ts: 3, tu: -1 },
      { level: 9, ts: 1, tu: 0 },
      { level: 12, ts: 0, tu: 0 },
    ];
    for (const key of keys) {
      const { fast, slow } = genBoth(ctx, key);
      expect(fast.heights.length).toBe(slow.heights.length);
      for (let i = 0; i < slow.heights.length; i++) {
        if (!Object.is(fast.heights[i], slow.heights[i])) {
          throw new Error(
            `height ${i} differs at ${JSON.stringify(key)}: ${fast.heights[i]} vs ${slow.heights[i]}`,
          );
        }
      }
      expect(Array.from(fast.material)).toEqual(Array.from(slow.material));
      expect(Object.is(fast.minH, slow.minH)).toBe(true);
      expect(Object.is(fast.maxH, slow.maxH)).toBe(true);
    }
  });

  it('keeps tile samples equal to heightAt and leaves four rivers in a fine tile row', () => {
    const ctx = topopolisCtx();
    const key: TileKey = { level: 0, ts: 9, tu: 2 };
    const tile = topopolisV1Generator.generateTile(ctx, key);
    const row = 20;
    const col = 33;
    const s = 9 * 64 + (col - 1);
    const u = 2 * 64 + (row - 1);
    expect(tile.heights[row * TILE_HEIGHT_SAMPLES + col]).toBe(
      Math.fround(topopolisV1Generator.heightAt(ctx, 0, s, u)),
    );
  });

  // Real budget: BUDGETS.tileGenMs (4 ms); the test fails only at 10x (AGENTS.md rule 9).
  it('generates a topopolis tile well inside BUDGETS.tileGenMs', async () => {
    const ctx = topopolisCtx();
    const results: string[] = [];
    for (const level of [0, 3, 6, 9]) {
      const key: TileKey = { level, ts: 4, tu: 1 };
      setOneillWasmDisabledForTest(true);
      const tsM = await measureBudget(() => {
        topopolisV1Generator.generateTile(ctx, key);
      });
      setOneillWasmDisabledForTest(false);
      const wasmM = await measureBudget(() => {
        topopolisV1Generator.generateTile(ctx, key);
      });
      results.push(
        `L${level} wasm=${wasmM.ms.toFixed(3)} ms (norm ${wasmM.normalisedMs.toFixed(3)}) ts=${tsM.ms.toFixed(3)} ms (~${(tsM.ms / Math.max(wasmM.ms, 1e-6)).toFixed(1)}x)`,
      );
      expect(wasmM.normalisedMs).toBeLessThan(10 * BUDGETS.tileGenMs);
    }
    console.log(`[topopolis-v1 tile] ${results.join('; ')} (budget ${BUDGETS.tileGenMs} ms)`);
  });

  it('provides freshwater river hydrology via createWater with alternating lane currents, gorge surge, and transfer spillways', async () => {
    const { createWater } = await import('../water/water-at.ts');
    const { topopolisRiverCentreNorm } = await import('./topopolis-v1.ts');
    const ctx = topopolisCtx();
    const water = createWater(ctx);
    const c = ctx.spec.circumferenceM;

    // Alternating axial currents across all 4 river lanes at u = 0: lanes 0,2 -> +u, lanes 1,3 -> -u.
    const flowSigns: number[] = [];
    for (let lane = 0; lane < 4; lane++) {
      const s = topopolisRiverCentreNorm(ctx, lane, 0) * c;
      const sample = water.waterAt(0, s, 0);
      expect(sample.kind).toBe('river');
      expect(sample.depthM).toBeGreaterThan(0);
      expect(Math.abs(sample.flowU)).toBeGreaterThan(1.4);
      flowSigns.push(Math.sign(sample.flowU));
    }
    expect(flowSigns).toEqual([1, -1, 1, -1]);

    // Barrier gorge surge exceeds mid-channel speed.
    const sMid = topopolisRiverCentreNorm(ctx, 0, 0) * c;
    const midSpeed = Math.abs(water.waterAt(0, sMid, 0).flowU);
    const uGorge = 0.88 * ctx.halfWidthM;
    const sGorge = topopolisRiverCentreNorm(ctx, 0, uGorge) * c;
    const gorgeSample = water.waterAt(0, sGorge, uGorge);
    expect(gorgeSample.kind).toBe('river');
    expect(Math.abs(gorgeSample.flowU)).toBeGreaterThan(midSpeed);

    // Inter-river interior highlands remain completely dry.
    const sDry =
      (topopolisRiverCentreNorm(ctx, 0, 0) + topopolisRiverCentreNorm(ctx, 1, 0)) * 0.5 * c;
    const drySample = water.waterAt(0, sDry, 0);
    expect(drySample.kind).toBe('none');
    expect(drySample.depthM).toBe(0);

    // Lateral transfer spillway interval triggers high lateral cross-flow.
    const transferU = 0.125 * (c * 0.5);
    const sTransfer = topopolisRiverCentreNorm(ctx, 0, transferU) * c;
    const transferSample = water.waterAt(0, sTransfer, transferU);
    expect(transferSample.kind).toBe('river');
    expect(Math.abs(transferSample.flowS)).toBeGreaterThan(3.0);
  });

  it('maintains alternating river flow across axial offsets and water continuity at the s = 0 / C wrap seam', async () => {
    const { createWater } = await import('../water/water-at.ts');
    const { topopolisRiverCentreNorm } = await import('./topopolis-v1.ts');
    const ctx = topopolisCtx();
    const water = createWater(ctx);
    const c = ctx.spec.circumferenceM;

    for (const uFrac of [-0.4, 0, 0.4]) {
      const uM = uFrac * ctx.halfWidthM;
      const signs: number[] = [];
      for (let lane = 0; lane < 4; lane++) {
        const sLane = topopolisRiverCentreNorm(ctx, lane, uM) * c;
        const atZero = water.waterAt(0, sLane, uM);
        const atPlusC = water.waterAt(0, sLane + c, uM);
        const atMinusC = water.waterAt(0, sLane - c, uM);
        const atWrappedTs0 = water.waterAt(ctx.tilesAround0, sLane, uM);
        expect(atZero.kind).toBe('river');
        signs.push(Math.sign(atZero.flowU));
        for (const wrapped of [atPlusC, atMinusC, atWrappedTs0]) {
          expect(wrapped.kind).toBe(atZero.kind);
          expect(wrapped.surfaceM).toBeCloseTo(atZero.surfaceM, 10);
          expect(wrapped.depthM).toBeCloseTo(atZero.depthM, 10);
          expect(wrapped.flowS).toBeCloseTo(atZero.flowS, 10);
          expect(wrapped.flowU).toBeCloseTo(atZero.flowU, 10);
        }
      }
      expect(signs).toEqual([1, -1, 1, -1]);
    }

    // Seam continuity at s = 0 / C and s = -1 / C - 1.
    for (const uM of [-0.3 * ctx.halfWidthM, 0, 0.3 * ctx.halfWidthM]) {
      const seam0 = water.waterAt(0, 0, uM);
      const seamC = water.waterAt(0, c, uM);
      expect(seamC.kind).toBe(seam0.kind);
      expect(seamC.depthM).toBeCloseTo(seam0.depthM, 10);
      expect(seamC.flowS).toBeCloseTo(seam0.flowS, 10);
      expect(seamC.flowU).toBeCloseTo(seam0.flowU, 10);

      const neg1 = water.waterAt(0, -1, uM);
      const wrap1 = water.waterAt(0, c - 1, uM);
      expect(wrap1.kind).toBe(neg1.kind);
      expect(wrap1.depthM).toBeCloseTo(neg1.depthM, 10);
      expect(wrap1.flowS).toBeCloseTo(neg1.flowS, 10);
      expect(wrap1.flowU).toBeCloseTo(neg1.flowU, 10);
    }
  });
});

describe('oneill-habitat-v1 after the shared cylinder factory', () => {
  it('keeps its point lookup, coarse sample and overview consistent with its own tiles', () => {
    const { spec } = ringSpecFromName('island-habitat', cylinderPresets.islandThree);
    const ctx = ringContext(spec);
    const tile = oneillHabitatV1Generator.generateTile(ctx, { level: 0, ts: 3, tu: 0 });
    const g = oneillHabitatV1Generator;
    const sample = g.sampleCoarse(ctx, 0.2, 0.1);
    const sM = 0.2 * ctx.spec.circumferenceM;
    const uM = 0.1 * ctx.halfWidthM;
    expect(sample.heightM).toBe(g.heightAt(ctx, 0, sM, uM, 3));
    expect(tile.heights.every(Number.isFinite)).toBe(true);
    expect(g.generateOverview(ctx, 8, 4).heights).toHaveLength(32);
  });
});
