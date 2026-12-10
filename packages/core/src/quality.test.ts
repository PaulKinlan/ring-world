import { describe, expect, expectTypeOf, it } from 'vitest';
import { FRAME_BUDGET_MS, GPU_PASS_BUDGETS_MS, type GpuPassBudgetsMs } from './budgets.ts';
import type { Quality } from './ids.ts';
import {
  isQualityPreset,
  QUALITY_LEVEL_OF,
  QUALITY_LEVELS,
  QUALITY_PRESET_BASE,
  QUALITY_PRESET_MAX_DPR,
  QUALITY_PRESET_SETTINGS,
  QUALITY_PRESETS,
  QUALITY_TIERS,
  type QualityLevel,
  type QualityPreset,
  type QualityTierSettings,
  qualityPresetFromLegacy,
  resolveQualityPreset,
  stepDownQualityPreset,
  stepUpQualityPreset,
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

describe('four-tier QualityPreset contract (#4603)', () => {
  it('defines ordered presets, legacy base mapping, DPR caps, and runtime guard', () => {
    expect(QUALITY_PRESETS).toEqual(['low', 'medium', 'high', 'ultra']);
    expectTypeOf<QualityPreset>().toEqualTypeOf<'low' | 'medium' | 'high' | 'ultra'>();
    expect(QUALITY_PRESET_BASE).toEqual({
      low: 'low',
      medium: 'low',
      high: 'high',
      ultra: 'high',
    });
    expect(QUALITY_PRESET_MAX_DPR).toEqual({
      low: 1.5,
      medium: 1.5,
      high: 2,
      ultra: 2,
    });

    for (const preset of QUALITY_PRESETS) {
      expect(isQualityPreset(preset)).toBe(true);
    }
    for (const invalid of ['auto', 'laptop', 'hero', '', null, undefined, 42, {}]) {
      expect(isQualityPreset(invalid)).toBe(false);
    }
  });

  it('aligns low/high with QUALITY_TIERS, completes all 19 fields, and steps monotonically', () => {
    expect(QUALITY_PRESET_SETTINGS.low).toEqual(QUALITY_TIERS.laptop);
    expect(QUALITY_PRESET_SETTINGS.high).toEqual(QUALITY_TIERS.hero);
    expect(QUALITY_PRESET_SETTINGS.medium).toEqual({
      outputHeightPx: 1080,
      internalScaleMin: 0.65,
      internalScaleMax: 0.85,
      taa: true,
      aerialSlices: 24,
      lightShafts: true,
      cloudScale: 0.25,
      cloudSteps: 48,
      cloudLightSteps: 4,
      cloudHistoryFrames: 16,
      shadowCascades: 3,
      shadowMapSize: 1024,
      contactShadows: false,
      gtao: false,
      ssrOpaque: false,
      reflectionScale: 0.5,
      surfaceLayers: 3,
      surfaceDetailMapSize: 1024,
      plants: 'low',
    });
    expect(QUALITY_PRESET_SETTINGS.ultra).toEqual({
      outputHeightPx: 2160,
      internalScaleMin: 0.85,
      internalScaleMax: 1,
      taa: true,
      aerialSlices: 32,
      lightShafts: true,
      cloudScale: 0.35,
      cloudSteps: 128,
      cloudLightSteps: 6,
      cloudHistoryFrames: 12,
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

    const expectedFields = Object.keys(QUALITY_TIERS.laptop).sort();
    for (const preset of QUALITY_PRESETS) {
      const settings = QUALITY_PRESET_SETTINGS[preset];
      expectTypeOf(settings).toEqualTypeOf<Readonly<QualityTierSettings>>();
      expect(Object.keys(settings).sort(), preset).toEqual(expectedFields);
      expect(settings.internalScaleMin, preset).toBeGreaterThan(0);
      expect(settings.internalScaleMin, preset).toBeLessThanOrEqual(settings.internalScaleMax);
      expect(settings.internalScaleMax, preset).toBeLessThanOrEqual(1);
      for (const [k, v] of Object.entries(settings)) {
        if (typeof v === 'number') expect(Number.isFinite(v), `${preset}.${k}`).toBe(true);
      }
    }

    const monotonicFields = [
      'outputHeightPx',
      'internalScaleMin',
      'internalScaleMax',
      'aerialSlices',
      'cloudScale',
      'cloudSteps',
      'cloudLightSteps',
      'shadowCascades',
      'shadowMapSize',
      'reflectionScale',
      'surfaceLayers',
      'surfaceDetailMapSize',
    ] as const;

    for (let i = 1; i < QUALITY_PRESETS.length; i++) {
      const prev = QUALITY_PRESET_SETTINGS[QUALITY_PRESETS[i - 1] as QualityPreset];
      const next = QUALITY_PRESET_SETTINGS[QUALITY_PRESETS[i] as QualityPreset];
      for (const key of monotonicFields) {
        expect(next[key], `${QUALITY_PRESETS[i]}.${key}`).toBeGreaterThanOrEqual(prev[key]);
      }
      for (const key of ['taa', 'lightShafts', 'contactShadows', 'gtao', 'ssrOpaque'] as const) {
        expect(prev[key] && !next[key], `${QUALITY_PRESETS[i]}.${key}`).toBe(false);
      }
    }
  });

  it('steps presets up/down cleanly and resolves optional presets with legacy fallback', () => {
    expect(stepDownQualityPreset('ultra')).toBe('high');
    expect(stepDownQualityPreset('high')).toBe('medium');
    expect(stepDownQualityPreset('medium')).toBe('low');
    expect(stepDownQualityPreset('low')).toBeNull();
    expect(stepDownQualityPreset('bogus' as QualityPreset)).toBeNull();

    expect(stepUpQualityPreset('low')).toBe('medium');
    expect(stepUpQualityPreset('medium')).toBe('high');
    expect(stepUpQualityPreset('high')).toBe('ultra');
    expect(stepUpQualityPreset('ultra')).toBeNull();
    expect(stepUpQualityPreset('bogus' as QualityPreset)).toBeNull();

    expect(qualityPresetFromLegacy('low')).toBe('low');
    expect(qualityPresetFromLegacy('high')).toBe('high');

    expect(resolveQualityPreset('low')).toBe('low');
    expect(resolveQualityPreset('high')).toBe('high');
    expect(resolveQualityPreset('low', 'medium')).toBe('medium');
    expect(resolveQualityPreset('high', 'ultra')).toBe('ultra');
    expect(resolveQualityPreset('low', 'bogus' as QualityPreset)).toBe('low');
    expect(resolveQualityPreset('high', undefined)).toBe('high');
  });
});
