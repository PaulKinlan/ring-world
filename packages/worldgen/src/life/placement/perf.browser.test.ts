// Chromium performance budget test for `placePlants` (AGENTS.md rule 9: 2 ms budget, fail at 10x = 20 ms).
// CI runners share their CPU and run 6-10x slower than a desk machine, so the limit is scaled
// by how far this runner's uncarved terrain for one 64 m tile is over its own 4 ms budget
// (1 on a desk machine), as in water/carve/perf.browser.test.ts.
import { BUDGETS, floorMod, PLANT_TILE_LEVEL, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext, TERRAIN_OCTAVES } from '../../context/ring-context.ts';
import { evalBaseHeightNormalised } from '../../terrain/layers.ts';
import { placePlants } from './place.ts';

async function bestOf(runs: number, fn: () => number, pauseMs = 25): Promise<number> {
  let best = Number.POSITIVE_INFINITY;
  for (let r = 0; r < runs; r++) {
    if (r > 0 && pauseMs > 0) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    const v = fn();
    if (v < best) best = v;
  }
  return best;
}

describe('plant placement performance budgets (Chromium)', () => {
  it('places a 256 m forested tile well within 10x of the 2 ms budget', async () => {
    const budgetMs = 2;
    for (const presetName of ['great', 'orbital', 'small', 'tuned'] as const) {
      const { spec } = ringSpecFromName(`plant-perf-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const count2 = tilesAround(PLANT_TILE_LEVEL, spec.circumferenceM);

      // Find 4 populated land tiles (so we benchmark real work, not empty sea or lake tiles),
      // spread around the whole ring: on the great ring the first thousands of km are a lake.
      const keys: Array<{ level: number; ts: number; tu: number }> = [];
      for (let i = 0; i < 600 && keys.length < 4; i++) {
        const key = {
          level: PLANT_TILE_LEVEL,
          ts: floorMod(Math.floor((i * 0.618034 * count2) % count2), count2),
          tu: (i % 5) - 2,
        };
        if (placePlants(ctx, key).count >= 40) keys.push(key);
      }
      if (keys.length === 0) keys.push({ level: PLANT_TILE_LEVEL, ts: 0, tu: 0 });

      // Warm up JIT across all 4 tiles so V8 TurboFan stabilizes before measuring.
      let sink = 0;
      for (let w = 0; w < 4; w++) {
        for (let i = 0; i < 4; i++) {
          sink += placePlants(ctx, keys[i % keys.length] as (typeof keys)[number]).count;
        }
      }

      const perTileMs = await bestOf(5, () => {
        const t0 = performance.now();
        for (let i = 0; i < 4; i++) {
          sink += placePlants(ctx, keys[i % keys.length] as (typeof keys)[number]).count;
        }
        return (performance.now() - t0) / 4;
      });

      // This runner's speed: the uncarved height for one 64 m tile's samples.
      const k0 = keys[0] as (typeof keys)[number];
      const baseTileMs = await bestOf(3, () => {
        const t0 = performance.now();
        for (let j = 0; j < 66 * 66; j++) {
          sink += evalBaseHeightNormalised(
            ctx,
            k0.ts * 4,
            j % 64,
            k0.tu * 256 + Math.floor(j / 66),
            TERRAIN_OCTAVES,
          );
        }
        return performance.now() - t0;
      });
      const slow = Math.max(1, baseTileMs / BUDGETS.tileGenMs);

      console.log(
        `[chromium-plants] placePlants (${presetName}): ${perTileMs.toFixed(3)} ms/tile (budget ${budgetMs} ms; ${keys.length} tiles; runner factor ${slow.toFixed(2)})`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      // Real budget: 2 ms/tile (12, performance table); fail only at 10x = 20 ms (AGENTS.md rule 9),
      // scaled up on a runner where the uncarved terrain alone is over budget.
      expect(perTileMs).toBeLessThan(budgetMs * 10 * slow);
    }
  });
});
