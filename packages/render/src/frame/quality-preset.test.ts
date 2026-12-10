import { FRAME_BUDGET_MS } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { hifiAtmosSettingsForTier } from '../atmosphere-hifi/tiers.ts';
import { ResolvePass } from '../resolve/pass.ts';
import { baseGpuBudgetForQuality } from '../worker.ts';
import { clampInternalScale, internalPixelBudget, resolveInternalSize } from './hifi-hooks.ts';
import {
  QUALITY_PRESET_SETTINGS,
  QUALITY_PRESETS,
  resolveQualityPreset,
  stepDownQualityPreset,
  stepUpQualityPreset,
} from './quality-preset.ts';

describe('4-tier QualityPreset render engine wiring (#4603)', () => {
  it('resolves pixel budgets, internal sizes, and atmosphere froxel slices cleanly across low/medium/high/ultra', () => {
    expect(QUALITY_PRESETS).toEqual(['low', 'medium', 'high', 'ultra']);
    expect(resolveQualityPreset('low', 'medium')).toBe('medium');
    expect(resolveQualityPreset('high', 'ultra')).toBe('ultra');
    expect(resolveQualityPreset('high', undefined)).toBe('high');
    expect(stepDownQualityPreset('ultra')).toBe('high');
    expect(stepUpQualityPreset('low')).toBe('medium');

    const low = QUALITY_PRESET_SETTINGS.low;
    const med = QUALITY_PRESET_SETTINGS.medium;
    const high = QUALITY_PRESET_SETTINGS.high;
    const ultra = QUALITY_PRESET_SETTINGS.ultra;

    expect(internalPixelBudget('laptop', low)).toBe(1440 * 810);
    expect(internalPixelBudget('laptop', med)).toBe(
      Math.round((1080 * 0.85 * 16) / 9) * (1080 * 0.85),
    );
    expect(internalPixelBudget('hero', high)).toBe(2560 * 1440);
    expect(internalPixelBudget('hero', ultra)).toBe(3840 * 2160);

    expect(clampInternalScale('laptop', 0.85, med)).toBe(0.85);
    expect(clampInternalScale('hero', 0.8, ultra)).toBe(0.85);

    const out = new Int32Array(2);
    resolveInternalSize(
      2880,
      1800,
      'laptop',
      { internalScale: () => 0.85 },
      16.67,
      8192,
      out,
      true,
      med,
    );
    expect(out[0]).toBeLessThan(2880);
    expect(out[0]).toBeGreaterThan(1440);

    const medAtmos = hifiAtmosSettingsForTier('laptop', med);
    expect(medAtmos.froxelSlices).toBe(24);
    expect(medAtmos.lightShafts).toBe(true);
    expect(medAtmos.shaftSteps).toBe(8);
  });

  it('wires preset budgets & DynamicResolution bounds through ResolvePass.frameHooks and worker', () => {
    expect(baseGpuBudgetForQuality('low', 'low')).toBe(FRAME_BUDGET_MS.gpu);
    expect(baseGpuBudgetForQuality('low', 'medium')).toBe(10);
    expect(baseGpuBudgetForQuality('high', 'high')).toBe(FRAME_BUDGET_MS.gpuHero);
    expect(baseGpuBudgetForQuality('high', 'ultra')).toBe(FRAME_BUDGET_MS.gpuHero);

    const resolve = new ResolvePass();
    resolve.frameHooks.setQualityPreset?.('medium');
    expect(resolve.frameHooks.internalScale('laptop', 16.67)).toBe(0.85);
    expect(resolve.dynamicResolution?.tier).toBe('medium');
    expect(resolve.dynamicResolution?.min).toBe(0.65);
    expect(resolve.dynamicResolution?.max).toBe(0.85);
    expect(resolve.dynamicResolution?.budgetMs).toBe(10);

    resolve.frameHooks.setQualityPreset?.('ultra');
    expect(resolve.frameHooks.internalScale('hero', 16.67)).toBe(1.0);
    expect(resolve.dynamicResolution?.tier).toBe('ultra');
    expect(resolve.dynamicResolution?.min).toBe(0.85);
    expect(resolve.dynamicResolution?.budgetMs).toBe(FRAME_BUDGET_MS.gpuHero);
  });
});
