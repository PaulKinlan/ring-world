// Budget timing tests (AGENTS.md rule 9): fail only at 10x budget so shared CI machines
// never flake, while printing actual measured numbers against the real budgets in core.
import { BUDGETS, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt, sampleCoarse } from './layers.ts';
import { generateTile } from './tile.ts';

describe('worldgen performance budgets', () => {
  it('generates tiles well within 10x tileGenMs budget (real budget 4 ms)', () => {
    const presetNames = ['great', 'orbital', 'small', 'tuned'] as const;
    for (const presetName of presetNames) {
      const { spec } = ringSpecFromName(`perf-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const count0 = tilesAround(0, spec.circumferenceM);

      // Warm up JIT.
      let sink = 0;
      for (let i = 0; i < 8; i++) {
        sink += generateTile(ctx, { level: 0, ts: i % count0, tu: 0 }).minH;
      }

      // Measure worst-case level-0 tiles (all 13 octaves) and mid-LOD level-6 tiles.
      const l0Count = 20;
      const t0 = performance.now();
      for (let i = 0; i < l0Count; i++) {
        const tile = generateTile(ctx, { level: 0, ts: (count0 - 5 + i) % count0, tu: i - 10 });
        sink += tile.maxH;
      }
      const l0Ms = (performance.now() - t0) / l0Count;

      const l6Count = 20;
      const t1 = performance.now();
      for (let i = 0; i < l6Count; i++) {
        const tile = generateTile(ctx, { level: 6, ts: i, tu: 0 });
        sink += tile.maxH;
      }
      const l6Ms = (performance.now() - t1) / l6Count;

      console.log(
        `[perf] generateTile (${presetName}): L0 = ${l0Ms.toFixed(3)} ms, L6 = ${l6Ms.toFixed(3)} ms (budget ${BUDGETS.tileGenMs} ms)`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      // Real budget: BUDGETS.tileGenMs (4 ms); test limit: 10x = 40 ms (AGENTS.md rule 9).
      expect(l0Ms).toBeLessThan(BUDGETS.tileGenMs * 10);
    }
  });

  it('evaluates heightAt well within 10x heightAtUs budget (real budget 5 us)', () => {
    const { spec } = ringSpecFromName('perf-height-great', presets.great);
    const ctx = ringContext(spec);
    const count0 = tilesAround(0, spec.circumferenceM);

    let sink = 0;
    for (let i = 0; i < 2000; i++) {
      sink += heightAt(ctx, i % count0, (i * 0.37) % 64, ((i % 200) - 100) * 5);
    }

    const iters = 50_000;
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) {
      sink += heightAt(ctx, (i * 19) % count0, (i * 0.37) % 64, ((i % 2000) - 1000) * 10);
    }
    const heightUs = ((performance.now() - t0) * 1000) / iters;

    const cIters = 50_000;
    const t1 = performance.now();
    for (let i = 0; i < cIters; i++) {
      sink += sampleCoarse(ctx, (i * 0.00002) % 1, ((i % 100) - 50) * 0.019).heightM;
    }
    const coarseUs = ((performance.now() - t1) * 1000) / cIters;

    console.log(
      `[perf] heightAt = ${heightUs.toFixed(3)} us/call (budget ${BUDGETS.heightAtUs} us), sampleCoarse = ${coarseUs.toFixed(3)} us/call`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: BUDGETS.heightAtUs (5 us); test limit: 10x = 50 us (AGENTS.md rule 9).
    expect(heightUs).toBeLessThan(BUDGETS.heightAtUs * 10);
  });
});
