import { BUDGET_BUILDING_TICK_MS } from '@arcward/sim';
import { expect, it, vi } from 'vitest';
import { assess, build, layout, p95 } from './build.ts';
import { runBuildBench } from './index.ts';

it('refuses to start without both flags or with an explicit opt-out', async () => {
  try {
    for (const search of [
      '',
      '?flags=sidekick',
      '?flags=sidekick-build',
      '?flags=sidekick,sidekick-build,no-sidekick',
    ]) {
      vi.stubGlobal('location', { search });
      await expect(runBuildBench()).rejects.toThrow('Open ?flags=sidekick,sidekick-build');
    }
  } finally {
    vi.unstubAllGlobals();
  }
});

it('places the entire layout in 64 eight-part sim ticks', () => {
  const result = build(layout());
  expect(result.parts).toBe(512);
  expect(result.ticks).toHaveLength(64);
  expect(() => build({ ...layout(), parts: [] })).toThrow();
});

it('takes nearest-rank p95 and refuses missing or invalid samples', () => {
  expect(p95([50, ...Array<number>(19).fill(16)])).toBe(16);
  expect(() => p95([])).toThrow();
  expect(() => p95([Number.NaN])).toThrow();
});

it('checks both paired frame deltas and the actual sim and validation budgets', () => {
  const ok = { tick: BUDGET_BUILDING_TICK_MS, validation: 1.99, idle: 16, stream: 17, sandbox: 17 };
  expect(assess(ok)).toEqual([]);
  expect(assess({ ...ok, stream: 17.01 })).toEqual(['stream']);
  expect(assess({ ...ok, sandbox: 17.01 })).toEqual(['sandbox']);
  expect(assess({ ...ok, validation: 2, tick: ok.tick + 0.01 })).toEqual(['tick', 'validation']);
});
