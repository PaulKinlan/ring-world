// waterAt and carved-tile timings in Chromium (native ESM, as in the worker). Per AGENTS.md
// rule 9 the assertions fail only at 10x budget; the measured numbers are printed.
import { BUDGETS, floorMod } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { generateTile } from '../../terrain/tile.ts';
import { provinceIdAt } from '../network/province.ts';
import { createWater } from '../water-at.ts';
import { provinceCarve } from './prepare.ts';

describe('water carving performance (Chromium)', () => {
  it('answers waterAt and makes carved tiles within 10x of their budgets', async () => {
    for (const preset of ['small', 'bishop', 'great'] as const) {
      const ctx = ringContext(ringSpecFromName('amber-reach', presets[preset]).spec);
      const id = provinceIdAt(ctx, Math.floor(ctx.tilesAround0 / 3), 0, ctx.halfWidthM * 0.15);
      const prepStart = Date.now();
      const p = provinceCarve(ctx, id);
      const prepMs = Date.now() - prepStart;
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
      const waterM = await measureBudget(
        () => {
          for (let i = 0; i < iters; i++) {
            sink += water.waterAt(ts0, (i * 0.003) % 64, u + (i % 7) * 0.1).depthM;
          }
        },
        { rounds: 5, warmups: 1 },
      );
      const us = (waterM.ms * 1000) / iters;
      const normUs = (waterM.normalisedMs * 1000) / iters;

      const tileM = await measureBudget(
        () => {
          for (let i = 0; i < 6; i++) {
            sink += generateTile(ctx, { level: 0, ts: ts0 + i - 3, tu: Math.floor(u / 64) }).maxH;
          }
        },
        { rounds: 3, warmups: 1 },
      );
      const tileMs = tileM.ms / 6;
      const tileNormMs = tileM.normalisedMs / 6;

      console.log(
        `[chromium-perf] water (${preset}): waterAt = ${us.toFixed(3)} us (${normUs.toFixed(3)} us norm, runner ${waterM.runnerFactor.toFixed(2)}, budget ${BUDGETS.waterAtUs} us), carved L0 tile = ${tileMs.toFixed(3)} ms (${tileNormMs.toFixed(3)} ms norm, runner ${tileM.runnerFactor.toFixed(2)}, budget ${BUDGETS.tileGenMs} ms), network + carve prep = ${prepMs.toFixed(1)} ms`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      // Real budgets: BUDGETS.waterAtUs (2 us), BUDGETS.tileGenMs (4 ms); limits 10x (AGENTS.md rule 9).
      expect(normUs).toBeLessThan(BUDGETS.waterAtUs * 10);
      expect(tileNormMs).toBeLessThan(BUDGETS.tileGenMs * 10);
    }
  });
});
