// Chromium performance budget test for `placePlants` (AGENTS.md rule 9: 2 ms budget, fail at 10x = 20 ms).
import { floorMod, PLANT_TILE_LEVEL, tilesAround } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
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

      // Find 4 populated land tiles (so we benchmark real work, not empty ocean tiles).
      const keys: Array<{ level: number; ts: number; tu: number }> = [];
      for (let i = 0; i < 600 && keys.length < 4; i++) {
        const key = {
          level: PLANT_TILE_LEVEL,
          ts: floorMod(i * 17, count2),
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

      console.log(
        `[chromium-plants] placePlants (${presetName}): ${perTileMs.toFixed(3)} ms/tile (budget ${budgetMs} ms)`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      // Real budget: 2 ms/tile (12, performance table); fail only at 10x = 20 ms (AGENTS.md rule 9).
      expect(perTileMs).toBeLessThan(budgetMs * 10);
    }
  });
});
