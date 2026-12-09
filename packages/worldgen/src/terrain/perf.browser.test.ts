// Budget timing tests in Chromium (native ESM, matching the dedicated Web Worker runtime).
// Per AGENTS.md rule 9, assertions fail only at 10x budget so shared CI runners never flake,
// while printing actual measured ms/us against the real budgets in @arcward/core.
import { BUDGETS, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt, sampleCoarse } from './layers.ts';
import { generateTile } from './tile.ts';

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

      const l0 = await measureBudget(
        () => {
          for (let i = 0; i < 6; i++) {
            sink += generateTile(ctx, { level: 0, ts: (count0 - 3 + i) % count0, tu: i - 3 }).maxH;
          }
        },
        { rounds: 5, warmups: 1 },
      );
      const l0Ms = l0.ms / 6;
      const l0NormMs = l0.normalisedMs / 6;

      const l6 = await measureBudget(
        () => {
          for (let i = 0; i < 6; i++) {
            sink += generateTile(ctx, { level: 6, ts: i, tu: 0 }).maxH;
          }
        },
        { rounds: 3, warmups: 1, pauseMs: 0 },
      );
      const l6Ms = l6.ms / 6;

      console.log(
        `[chromium-perf] generateTile (${presetName}): L0 = ${l0Ms.toFixed(3)} ms (${l0NormMs.toFixed(3)} ms norm, runner ${l0.runnerFactor.toFixed(2)}), L6 = ${l6Ms.toFixed(3)} ms (budget ${BUDGETS.tileGenMs} ms)`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      // Real budget: BUDGETS.tileGenMs (4 ms); test limit: 10x = 40 ms (AGENTS.md rule 9).
      expect(l0NormMs).toBeLessThan(BUDGETS.tileGenMs * 10);
    }

    const { spec } = ringSpecFromName('perf-height-great', presets.great);
    const ctx = ringContext(spec);
    const count0 = tilesAround(0, spec.circumferenceM);
    let sink = 0;
    for (let i = 0; i < 2000; i++) {
      sink += heightAt(ctx, (i * 19) % count0, (i * 0.37) % 64, ((i % 2000) - 1000) * 10);
    }
    const iters = 15_000;
    const height = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          sink += heightAt(ctx, (i * 19) % count0, (i * 0.37) % 64, ((i % 2000) - 1000) * 10);
        }
      },
      { rounds: 5, warmups: 1 },
    );
    const heightUs = (height.ms * 1000) / iters;
    const heightNormUs = (height.normalisedMs * 1000) / iters;

    const coarse = await measureBudget(
      () => {
        for (let i = 0; i < iters; i++) {
          sink += sampleCoarse(ctx, (i * 0.00002) % 1, ((i % 100) - 50) * 0.019).heightM;
        }
      },
      { rounds: 3, warmups: 1, pauseMs: 0 },
    );
    const coarseUs = (coarse.ms * 1000) / iters;

    console.log(
      `[chromium-perf] heightAt = ${heightUs.toFixed(3)} us/call (${heightNormUs.toFixed(3)} us norm, runner ${height.runnerFactor.toFixed(2)}, budget ${BUDGETS.heightAtUs} us), sampleCoarse = ${coarseUs.toFixed(3)} us/call`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    // Real budget: BUDGETS.heightAtUs (5 us); test limit: 10x = 50 us (AGENTS.md rule 9).
    expect(heightNormUs).toBeLessThan(BUDGETS.heightAtUs * 10);
  });
});
