import { describe, expect, it } from 'vitest';
import {
  CYLINDER_GPU_BUDGETS_MS,
  cylinderFrameGpuBudgetsMs,
  FRAME_BUDGET_MS,
  GPU_PASS_BUDGETS_MS,
} from './budgets.ts';
import { QUALITY_LEVELS } from './quality.ts';

const tierBudget = { laptop: FRAME_BUDGET_MS.gpu, hero: FRAME_BUDGET_MS.gpuHero } as const;
const sum = (o: Readonly<Record<string, number>>): number =>
  Object.values(o).reduce((a, b) => a + b, 0);

describe('closed cylinder GPU budgets (design 36)', () => {
  it('has a line for every quality tier', () => {
    expect(Object.keys(CYLINDER_GPU_BUDGETS_MS).sort()).toEqual([...QUALITY_LEVELS].sort());
  });

  it('keeps every cylinder frame inside its tier GPU budget', () => {
    for (const tier of QUALITY_LEVELS) {
      const frame = cylinderFrameGpuBudgetsMs(tier);
      expect(sum(frame)).toBeLessThanOrEqual(tierBudget[tier] + 1e-9);
      for (const v of Object.values(frame)) expect(v).toBeGreaterThanOrEqual(0);
    }
  });

  it('fits end caps and window strips inside the groups they share', () => {
    for (const tier of QUALITY_LEVELS) {
      const cyl = CYLINDER_GPU_BUDGETS_MS[tier];
      const base = GPU_PASS_BUDGETS_MS[tier];
      expect(cyl.endCapSky).toBeLessThanOrEqual(base.sky);
      expect(cyl.windowStrips).toBeLessThanOrEqual(base.terrain);
      expect(cyl.effects).toBeGreaterThan(0);
    }
  });

  it('leaves the ring frame budgets untouched', () => {
    const frame = cylinderFrameGpuBudgetsMs('hero');
    expect(frame.clouds).toBeCloseTo(GPU_PASS_BUDGETS_MS.hero.clouds - 0.4, 9);
    expect(GPU_PASS_BUDGETS_MS.hero.clouds).toBe(1.4);
    expect(cylinderFrameGpuBudgetsMs('laptop').clouds).toBe(GPU_PASS_BUDGETS_MS.laptop.clouds);
  });
});
