import { describe, expect, expectTypeOf, it } from 'vitest';
import { FRAME_BUDGET_MS, GPU_PASS_BUDGETS_MS, type GpuPassBudgetsMs } from './budgets.ts';
import type { Quality } from './ids.ts';
import {
  QUALITY_LEVEL_OF,
  QUALITY_LEVELS,
  QUALITY_TIERS,
  type QualityLevel,
  type QualityTierSettings,
} from './quality.ts';

const sum = (b: Readonly<GpuPassBudgetsMs>) =>
  Object.values(b).reduce((total, ms) => total + ms, 0);

describe('quality tiers', () => {
  it('has a laptop and a hero tier', () => {
    expect([...QUALITY_LEVELS].sort()).toEqual(['hero', 'laptop']);
    expect(Object.keys(QUALITY_TIERS).sort()).toEqual(['hero', 'laptop']);
    expectTypeOf<QualityLevel>().toEqualTypeOf<'laptop' | 'hero'>();
  });

  it('maps both values of M1 Quality to a tier', () => {
    expectTypeOf(QUALITY_LEVEL_OF).toEqualTypeOf<Readonly<Record<Quality, QualityLevel>>>();
    expect(QUALITY_LEVEL_OF).toEqual({ low: 'laptop', high: 'hero' });
  });

  it('has every field for every tier', () => {
    expectTypeOf(QUALITY_TIERS.laptop).toEqualTypeOf<Readonly<QualityTierSettings>>();
    expectTypeOf(QUALITY_TIERS.hero).toEqualTypeOf<Readonly<QualityTierSettings>>();
    const fields = Object.keys(QUALITY_TIERS.laptop).sort();
    expect(fields).toHaveLength(19);
    for (const level of QUALITY_LEVELS) {
      const tier = QUALITY_TIERS[level];
      expect(Object.keys(tier).sort(), level).toEqual(fields);
      for (const [name, value] of Object.entries(tier)) {
        expect(value, `${level}.${name}`).not.toBeUndefined();
        if (typeof value === 'number')
          expect(Number.isFinite(value), `${level}.${name}`).toBe(true);
      }
    }
  });

  it('holds the table of design 34', () => {
    expect(QUALITY_TIERS.laptop).toEqual({
      outputHeightPx: 1080,
      internalScaleMin: 0.6,
      internalScaleMax: 0.75,
      taa: true,
      aerialSlices: 16,
      lightShafts: false,
      cloudScale: 0.25,
      cloudSteps: 32,
      cloudLightSteps: 3,
      cloudHistoryFrames: 16,
      shadowCascades: 2,
      shadowMapSize: 1024,
      contactShadows: false,
      gtao: false,
      ssrOpaque: false,
      reflectionScale: 0.5,
      surfaceLayers: 2,
      surfaceDetailMapSize: 1024,
      plants: 'low',
    });
    expect(QUALITY_TIERS.hero).toEqual({
      outputHeightPx: 1440,
      internalScaleMin: 0.75,
      internalScaleMax: 1,
      taa: true,
      aerialSlices: 32,
      lightShafts: true,
      cloudScale: 0.25,
      cloudSteps: 96,
      cloudLightSteps: 6,
      cloudHistoryFrames: 16,
      shadowCascades: 4,
      shadowMapSize: 2048,
      contactShadows: true,
      gtao: true,
      ssrOpaque: true,
      reflectionScale: 1,
      surfaceLayers: 4,
      surfaceDetailMapSize: 2048,
      plants: 'high',
    });
  });

  it('never asks the hero tier for less than the laptop tier', () => {
    const { laptop, hero } = QUALITY_TIERS;
    for (const level of QUALITY_LEVELS) {
      const t = QUALITY_TIERS[level];
      expect(t.internalScaleMin, level).toBeLessThanOrEqual(t.internalScaleMax);
      expect(t.internalScaleMin, level).toBeGreaterThan(0);
      expect(t.internalScaleMax, level).toBeLessThanOrEqual(1);
    }
    for (const name of Object.keys(laptop) as (keyof QualityTierSettings)[]) {
      const a = laptop[name];
      const b = hero[name];
      if (typeof a === 'number' && typeof b === 'number') {
        expect(b, name).toBeGreaterThanOrEqual(a);
      } else if (typeof a === 'boolean') {
        // Nothing is on for laptops and off for the hero tier.
        expect(a && !b, name).toBe(false);
      }
    }
  });
});

describe('GPU budgets per pass', () => {
  it('lists the same passes for both tiers', () => {
    expect(Object.keys(GPU_PASS_BUDGETS_MS).sort()).toEqual([...QUALITY_LEVELS].sort());
    expect(Object.keys(GPU_PASS_BUDGETS_MS.hero)).toEqual(Object.keys(GPU_PASS_BUDGETS_MS.laptop));
    expect(Object.keys(GPU_PASS_BUDGETS_MS.laptop)).toHaveLength(12);
  });

  it('adds up to the totals of design 34, inside the frame budgets', () => {
    expect(sum(GPU_PASS_BUDGETS_MS.laptop)).toBeCloseTo(7.8, 9);
    expect(sum(GPU_PASS_BUDGETS_MS.hero)).toBeCloseTo(12, 9);
    expect(sum(GPU_PASS_BUDGETS_MS.laptop)).toBeLessThanOrEqual(FRAME_BUDGET_MS.gpu);
    expect(sum(GPU_PASS_BUDGETS_MS.hero)).toBeLessThanOrEqual(FRAME_BUDGET_MS.gpuHero + 1e-9);
  });

  it('adds the hero GPU budget beside the laptop one, which does not change', () => {
    expect(FRAME_BUDGET_MS.gpu).toBe(8);
    expect(FRAME_BUDGET_MS.gpuHero).toBe(12);
  });

  it('spends nothing on ambient occlusion where the tier has none', () => {
    for (const level of QUALITY_LEVELS) {
      expect(GPU_PASS_BUDGETS_MS[level].ambient > 0, level).toBe(QUALITY_TIERS[level].gtao);
    }
  });
});
