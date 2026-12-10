import { describe, expect, it } from 'vitest';
import { FOUR_TIER_QUALITY_FLAG, fourTierQualityUiBridge } from './ui-onboarding-and-privacy.ts';

describe('ui-onboarding-and-privacy four-tier quality bridge (#4603)', () => {
  it('omits setQualityPreset and initialQualityPreset when four-tier-quality flag is absent', () => {
    const app = {
      flags: ['render-sky', 'ui-onboarding-and-privacy'],
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      qualityPreset: 'medium',
      setQualityPreset: () => {},
      setQuality: () => {},
    };
    const res = fourTierQualityUiBridge(app);
    expect(res.isActive).toBe(false);
    expect(res.initialQualityPreset).toBeUndefined();
    expect(res.api.setQualityPreset).toBeUndefined();
  });

  it('wires setQualityPreset cleanly onto app.setQualityPreset or falls back to app.setQuality when active', () => {
    const presetCalls: string[] = [];
    const legacyCalls: string[] = [];

    const withPresetApp = {
      flags: [FOUR_TIER_QUALITY_FLAG],
      qualityPreset: 'medium',
      setQualityPreset: (p: string) => presetCalls.push(p),
      setQuality: (q: string) => legacyCalls.push(q),
    };
    const res1 = fourTierQualityUiBridge(withPresetApp);
    expect(res1.isActive).toBe(true);
    expect(res1.initialQualityPreset).toBe('medium');
    res1.api.setQualityPreset?.('ultra');
    res1.api.setQualityPreset?.('invalid' as never);
    expect(presetCalls).toEqual(['ultra']);
    expect(legacyCalls).toEqual([]);

    const fallbackOnlyApp = {
      address: { ring: 'amber-hollow', overrides: {}, flags: [FOUR_TIER_QUALITY_FLAG] },
      setQuality: (q: string) => legacyCalls.push(q),
    };
    const res2 = fourTierQualityUiBridge(fallbackOnlyApp);
    expect(res2.isActive).toBe(true);
    expect(res2.initialQualityPreset).toBeUndefined();
    res2.api.setQualityPreset?.('medium');
    res2.api.setQualityPreset?.('ultra');
    expect(legacyCalls).toEqual(['low', 'high']);
  });
});
