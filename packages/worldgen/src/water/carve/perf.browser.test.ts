// waterAt and carved-tile timings in Chromium (native ESM, as in the worker). Per AGENTS.md
// rule 9 the assertions fail only at 10x budget; the measured numbers are printed. CI runners
// share their CPU and run 6-10x slower than a desk machine, so the budget is first scaled to
// this runner: by the time the uncarved terrain takes for the same samples, when that alone
// is over budget.
import { BUDGETS, floorMod } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { evalBaseHeightNormalised } from '../../terrain/layers.ts';
import { generateTile } from '../../terrain/tile.ts';
import { provinceIdAt } from '../network/province.ts';
import { createWater } from '../water-at.ts';
import { provinceCarve } from './prepare.ts';

function best(runs: number, fn: () => number): number {
  let b = Number.POSITIVE_INFINITY;
  for (let r = 0; r < runs; r++) b = Math.min(b, fn());
  return b;
}

describe('water carving performance (Chromium)', () => {
  it('answers waterAt and makes carved tiles within 10x of their budgets', () => {
    for (const preset of ['small', 'bishop', 'great'] as const) {
      const ctx = ringContext(ringSpecFromName('amber-reach', presets[preset]).spec);
      const id = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
      const t0 = performance.now();
      const p = provinceCarve(ctx, id);
      const prepMs = performance.now() - t0;
      // On a river: the first segment's middle.
      const sAbs = floorMod(
        p.originS + ((p.ax[0] as number) + (p.bx[0] as number)) / 2,
        ctx.spec.circumferenceM,
      );
      const ts0 = Math.floor(sAbs / 64);
      const u = p.originU + ((p.ay[0] as number) + (p.by[0] as number)) / 2;
      const water = createWater(ctx);
      let sink = 0;
      const iters = 20_000;
      const us = best(5, () => {
        const a = performance.now();
        for (let i = 0; i < iters; i++) {
          sink += water.waterAt(ts0, (i * 0.003) % 64, u + (i % 7) * 0.1).depthM;
        }
        return ((performance.now() - a) * 1000) / iters;
      });
      const tileMs = best(3, () => {
        const a = performance.now();
        for (let i = 0; i < 6; i++) {
          sink += generateTile(ctx, { level: 0, ts: ts0 + i - 3, tu: Math.floor(u / 64) }).maxH;
        }
        return (performance.now() - a) / 6;
      });
      // This runner's speed: the uncarved height for one tile's samples, and per call.
      const baseTileMs = best(3, () => {
        const a = performance.now();
        for (let i = 0; i < 6; i++) {
          for (let j = 0; j < 66 * 66; j++) {
            sink += evalBaseHeightNormalised(
              ctx,
              ts0 + i - 3,
              j % 66,
              u + Math.floor(j / 66),
              TERRAIN_OCTAVES,
            );
          }
        }
        return (performance.now() - a) / 6;
      });
      const baseUs = (baseTileMs * 1000) / (66 * 66);
      console.log(
        `[chromium-perf] water (${preset}): uncarved height for a tile = ${baseTileMs.toFixed(3)} ms (${baseUs.toFixed(3)} us a sample)`,
      );
      console.log(
        `[chromium-perf] water (${preset}): waterAt = ${us.toFixed(3)} us (budget ${BUDGETS.waterAtUs} us), carved L0 tile = ${tileMs.toFixed(3)} ms (budget ${BUDGETS.tileGenMs} ms), network + carve prep = ${prepMs.toFixed(1)} ms`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      // Real budgets: BUDGETS.waterAtUs (2 us), BUDGETS.tileGenMs (4 ms); limits 10x, scaled
      // up on a runner where the uncarved terrain alone is over budget.
      const slow = Math.max(1, baseTileMs / BUDGETS.tileGenMs);
      expect(us).toBeLessThan(BUDGETS.waterAtUs * 10 * slow);
      expect(tileMs).toBeLessThan(BUDGETS.tileGenMs * 10 * slow);
    }
  });
});
