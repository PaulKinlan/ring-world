import { expect, it } from 'vitest';
import { discoverScenes } from './discover.ts';
import { journeyBudgetFailures } from './great-journey.ts';

it('discovers the weather scene and checks both planner budgets independently', async () => {
  const scene = (await discoverScenes()).find((s) => s.id === 'great-journey');
  expect(scene?.flags).toContain('weather');
  const check = (cold: number, warm: number) =>
    journeyBudgetFailures({
      'journey.cold': { p95: cold },
      'journey.warm': { p95: warm },
    });
  expect(check(299, 19)).toEqual([]);
  expect(check(301, 19)).toEqual([expect.stringContaining('journey.cold')]);
  expect(check(299, 21)).toEqual([expect.stringContaining('journey.warm')]);
  expect(journeyBudgetFailures({})).toHaveLength(2);
});
