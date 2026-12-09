// Chromium budget test for `modelSitesFor` (task worldgen-model-sites): BUDGETS.modelSitesMs
// is 1 ms a tile; AGENTS.md rule 9 fails only at 10x. `measureBudget` divides out a busy
// shared CI runner round by round.
import { floorMod, tilesAround } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { MODEL_SITES_BUDGET_MS } from './contract.ts';
import { MODEL_SITE_TILE_LEVEL, modelSitesFor } from './sites.ts';

describe('model site placement performance budget (Chromium)', () => {
  it('places a 256 m tile well within 10x of BUDGETS.modelSitesMs', async () => {
    const budgetMs = MODEL_SITES_BUDGET_MS;
    for (const presetName of ['great', 'orbital', 'small', 'bishop'] as const) {
      const { spec } = ringSpecFromName(`model-sites-perf-${presetName}`, presets[presetName]);
      // Wrecked is the densest condition, so the worst case.
      const ctx = ringContext({ ...spec, condition: 'wrecked' });
      const n = tilesAround(MODEL_SITE_TILE_LEVEL, spec.circumferenceM);

      // Tiles that hold sites (real terrain work), spread round the ring.
      const keys: Array<{ level: number; ts: number; tu: number }> = [];
      for (let i = 0; i < 20000 && keys.length < 8; i++) {
        const key = {
          level: MODEL_SITE_TILE_LEVEL,
          ts: floorMod(Math.floor((i * 0.618034 * n) % n), n),
          tu: (i % 16) - 8,
        };
        if (modelSitesFor(ctx, key).sites.length > 0) keys.push(key);
      }
      expect(keys.length, presetName).toBeGreaterThan(0);

      let sink = 0;
      for (let w = 0; w < 4; w++) {
        for (const key of keys) sink += modelSitesFor(ctx, key).sites.length;
      }
      const m = await measureBudget(
        () => {
          for (const key of keys) sink += modelSitesFor(ctx, key).sites.length;
        },
        { rounds: 6, warmups: 0, pauseMs: 100 },
      );
      const perTileMs = m.normalisedMs / keys.length;
      console.log(
        `[chromium-model-sites] modelSitesFor (${presetName}): best ${(m.ms / keys.length).toFixed(3)} ms/tile, ${perTileMs.toFixed(3)} after runner factor ${m.runnerFactor.toFixed(2)} (budget ${budgetMs} ms; ${keys.length} populated tiles)`,
      );
      expect(Number.isFinite(sink)).toBe(true);
      // Real budget: 1 ms/tile (BUDGETS.modelSitesMs); fail only at 10x (AGENTS.md rule 9).
      expect(perTileMs).toBeLessThan(budgetMs * 10);
    }
  });
});
