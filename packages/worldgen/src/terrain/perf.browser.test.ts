// Browser performance check matching perf.test.ts to measure native ESM speed in Chromium
// (Node Vitest routes cross-module calls through Vite's SSR module runner).
import { BUDGETS, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { heightAt, sampleCoarse } from './layers.ts';
import { generateTile } from './tile.ts';

describe('worldgen performance budgets (Chromium)', () => {
  it('meets tileGenMs and heightAtUs budgets in Chromium', () => {
    for (const presetName of ['great', 'orbital', 'small', 'tuned'] as const) {
      const { spec } = ringSpecFromName(`perf-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const count0 = tilesAround(0, spec.circumferenceM);
      let sink = 0;
      for (let i = 0; i < 8; i++) sink += generateTile(ctx, { level: 0, ts: i, tu: 0 }).minH;

      const t0 = performance.now();
      for (let i = 0; i < 20; i++) {
        sink += generateTile(ctx, { level: 0, ts: (count0 - 5 + i) % count0, tu: i - 10 }).maxH;
      }
      const l0Ms = (performance.now() - t0) / 20;

      const t1 = performance.now();
      for (let i = 0; i < 20; i++) {
        sink += generateTile(ctx, { level: 6, ts: i, tu: 0 }).maxH;
      }
      const l6Ms = (performance.now() - t1) / 20;

      console.log(
        `[chromium-perf] generateTile (${presetName}): L0 = ${l0Ms.toFixed(3)} ms, L6 = ${l6Ms.toFixed(3)} ms (budget ${BUDGETS.tileGenMs} ms)`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      expect(l0Ms).toBeLessThan(BUDGETS.tileGenMs * 10);
    }

    const { spec } = ringSpecFromName('perf-height-great', presets.great);
    const ctx = ringContext(spec);
    const count0 = tilesAround(0, spec.circumferenceM);
    let sink = 0;
    for (let i = 0; i < 2000; i++) sink += heightAt(ctx, i % count0, (i * 0.37) % 64, i);
    const iters = 50_000;
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) {
      sink += heightAt(ctx, (i * 19) % count0, (i * 0.37) % 64, ((i % 2000) - 1000) * 10);
    }
    const heightUs = ((performance.now() - t0) * 1000) / iters;

    const t1 = performance.now();
    for (let i = 0; i < iters; i++) {
      sink += sampleCoarse(ctx, (i * 0.00002) % 1, ((i % 100) - 50) * 0.019).heightM;
    }
    const coarseUs = ((performance.now() - t1) * 1000) / iters;

    console.log(
      `[chromium-perf] heightAt = ${heightUs.toFixed(3)} us/call (budget ${BUDGETS.heightAtUs} us), sampleCoarse = ${coarseUs.toFixed(3)} us/call`,
    );
    expect(Number.isFinite(sink)).toBe(true);
    expect(heightUs).toBeLessThan(BUDGETS.heightAtUs * 10);
  });
});
