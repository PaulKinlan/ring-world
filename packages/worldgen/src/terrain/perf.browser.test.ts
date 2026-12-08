// Budget timing tests in Chromium (native ESM, matching the dedicated Web Worker runtime).
// Per AGENTS.md rule 9, assertions fail only at 10x budget so shared CI runners never flake,
// while printing actual measured ms/us against the real budgets in @arcward/core.
import { BUDGETS, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt, sampleCoarse } from './layers.ts';
import { generateTile } from './tile.ts';

async function bestOf(runs: number, fn: () => number, pauseMs = 100): Promise<number> {
  let best = Number.POSITIVE_INFINITY;
  for (let r = 0; r < runs; r++) {
    if (r > 0 && pauseMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    const v = fn();
    if (v < best) best = v;
  }
  return best;
}

describe('worldgen performance budgets (Chromium)', () => {
  it('meets 10x tileGenMs and heightAtUs budgets in Chromium (real budgets 4 ms / 5 us)', async () => {
    for (const presetName of ['great', 'orbital', 'small', 'tuned'] as const) {
      const { spec } = ringSpecFromName(`perf-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const count0 = tilesAround(0, spec.circumferenceM);
      let sink = 0;
      for (let i = 0; i < 6; i++) {
        sink += generateTile(ctx, { level: 0, ts: i, tu: 0 }).minH;
        // Also warm the timed wrap tiles so lazy province water-network prep runs before timing.
        sink += generateTile(ctx, { level: 0, ts: (count0 - 3 + i) % count0, tu: i - 3 }).minH;
      }

      // Six spaced rounds (6 tiles each, spanning >500 ms) let at least one measurement land
      // outside concurrent 2-core CI water/overview bursts without weakening the 10x cap.
      const l0Ms = await bestOf(6, () => {
        const t0 = performance.now();
        for (let i = 0; i < 6; i++) {
          sink += generateTile(ctx, { level: 0, ts: (count0 - 3 + i) % count0, tu: i - 3 }).maxH;
        }
        return (performance.now() - t0) / 6;
      });

      const l6Ms = await bestOf(
        3,
        () => {
          const t1 = performance.now();
          for (let i = 0; i < 6; i++) {
            sink += generateTile(ctx, { level: 6, ts: i, tu: 0 }).maxH;
          }
          return (performance.now() - t1) / 6;
        },
        0,
      );

      console.log(
        `[chromium-perf] generateTile (${presetName}): L0 = ${l0Ms.toFixed(3)} ms, L6 = ${l6Ms.toFixed(3)} ms (budget ${BUDGETS.tileGenMs} ms)`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      // Real budget: BUDGETS.tileGenMs (4 ms); test limit: 10x = 40 ms (AGENTS.md rule 9).
      expect(l0Ms).toBeLessThan(BUDGETS.tileGenMs * 10);
    }

    const { spec } = ringSpecFromName('perf-height-great', presets.great);
    const ctx = ringContext(spec);
    const count0 = tilesAround(0, spec.circumferenceM);
    let sink = 0;
    for (let i = 0; i < 2000; i++) {
      sink += heightAt(ctx, (i * 19) % count0, (i * 0.37) % 64, ((i % 2000) - 1000) * 10);
    }
    const iters = 15_000;
    const heightUs = await bestOf(6, () => {
      const t0 = performance.now();
      for (let i = 0; i < iters; i++) {
        sink += heightAt(ctx, (i * 19) % count0, (i * 0.37) % 64, ((i % 2000) - 1000) * 10);
      }
      return ((performance.now() - t0) * 1000) / iters;
    });

    const coarseUs = await bestOf(
      3,
      () => {
        const t1 = performance.now();
        for (let i = 0; i < iters; i++) {
          sink += sampleCoarse(ctx, (i * 0.00002) % 1, ((i % 100) - 50) * 0.019).heightM;
        }
        return ((performance.now() - t1) * 1000) / iters;
      },
      0,
    );

    console.log(
      `[chromium-perf] heightAt = ${heightUs.toFixed(3)} us/call (budget ${BUDGETS.heightAtUs} us), sampleCoarse = ${coarseUs.toFixed(3)} us/call`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: BUDGETS.heightAtUs (5 us); test limit: 10x = 50 us (AGENTS.md rule 9).
    expect(heightUs).toBeLessThan(BUDGETS.heightAtUs * 10);
  });
});
