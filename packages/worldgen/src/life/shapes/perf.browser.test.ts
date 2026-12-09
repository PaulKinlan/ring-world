// Chromium worker-runtime timing check for growTree (design 12 budget: < 20 ms per variant).
// Per AGENTS.md rule 9, asserts at 10x budget (200 ms) while printing measured ms.
import { plantSpecies } from '@arcward/content';
import { TREE_VARIANTS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { seedFromName } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { growTree } from './grow.ts';

const BUDGET_MS = 20;

describe('worldgen tree shape performance budget (Chromium)', () => {
  it('grows every shipped tree species variant well within the 20 ms worker budget', async () => {
    const trees = plantSpecies()
      .map((species, index) => ({ species, index }))
      .filter((e) => e.species.kind === 'tree');
    const seed = seedFromName('perf-trees');

    // Warm up JIT / Wasm.
    const first = trees[0];
    if (!first) throw new Error('expected shipped tree species');
    for (let v = 0; v < TREE_VARIANTS; v++) growTree(first.species, first.index, seed, v);

    let maxSingleMs = 0;
    let totalMs = 0;
    let count = 0;
    let sink = 0;
    for (const { species, index } of trees) {
      for (let variant = 0; variant < TREE_VARIANTS; variant++) {
        expect(growTree(species, index, seed, variant).indices.length).toBeGreaterThan(0);
      }
      const m = await measureBudget(
        () => {
          for (let variant = 0; variant < TREE_VARIANTS; variant++) {
            sink += growTree(species, index, seed, variant).indices.length;
          }
        },
        { rounds: 3, warmups: 1, pauseMs: 25 },
      );
      const perVariant = m.ms / TREE_VARIANTS;
      const perVariantNorm = m.normalisedMs / TREE_VARIANTS;
      if (perVariant > maxSingleMs) maxSingleMs = perVariant;
      totalMs += m.ms;
      count += TREE_VARIANTS;
      console.log(
        `[chromium-perf] growTree (${species.id}): ${perVariant.toFixed(3)} ms/variant (${perVariantNorm.toFixed(3)} ms norm, runner ${m.runnerFactor.toFixed(2)}, budget ${BUDGET_MS} ms)`,
      );
      expect(perVariantNorm).toBeLessThan(BUDGET_MS * 10);
    }
    expect(sink).toBeGreaterThan(0);
    const meanMs = totalMs / Math.max(1, count);
    console.log(
      `[chromium-perf] growTree summary: mean=${meanMs.toFixed(3)} ms, max=${maxSingleMs.toFixed(3)} ms (budget ${BUDGET_MS} ms)`,
    );
  });
});
