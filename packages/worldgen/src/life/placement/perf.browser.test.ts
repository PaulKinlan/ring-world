// Chromium performance budget test for `placePlants` (AGENTS.md rule 9: 2 ms budget, fail at 10x = 20 ms).
// Per terrain/perf.browser.test.ts (#588), the 10x cap is scaled on slow/contended CI runners
// against an independent pure-JS CPU loop (zero worldgen calls) paired across spaced rounds so
// brief CI preemption bursts do not flake the check and a real plant/terrain regression cannot
// mask itself behind an internal worldgen baseline.

import { floorMod, PLANT_TILE_LEVEL, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { placePlants } from './place.ts';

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

      // Six spaced rounds of 4 tiles each. Each round is paired with a reference loop run
      // straight after it, so a busy shared CI runner is divided out round by round and a
      // real placement or terrain regression still fails (issue #1035).
      const m = await measureBudget(
        () => {
          for (let i = 0; i < 4; i++) {
            sink += placePlants(ctx, keys[i % keys.length] as (typeof keys)[number]).count;
          }
        },
        { rounds: 6, warmups: 0, pauseMs: 100 },
      );
      const perTileMs = m.normalisedMs / 4;

      console.log(
        `[chromium-plants] placePlants (${presetName}): best ${(m.ms / 4).toFixed(3)} ms/tile, ${perTileMs.toFixed(3)} after runner factor ${m.runnerFactor.toFixed(2)} (budget ${budgetMs} ms; ${keys.length} tiles)`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      // Real budget: 2 ms/tile (12, performance table); fail only at 10x = 20 ms (AGENTS.md rule 9).
      expect(perTileMs).toBeLessThan(budgetMs * 10);
    }
  });
});
