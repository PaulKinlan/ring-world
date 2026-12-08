// The settings this task keeps for itself must agree with the shared tiers in `@arcward/core`.
import { ART_DIAL_DEFAULTS, QUALITY_TIERS, type QualityLevel } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { DEFAULT_HIFI_ART_DIALS, HIFI_ATMOS_QUALITY_SETTINGS } from './tiers.ts';

const LEVELS: readonly QualityLevel[] = ['laptop', 'hero'];

describe('render-atmosphere-hifi tier settings', () => {
  it('takes slice counts and light shafts from the shared quality tiers', () => {
    for (const level of LEVELS) {
      const cfg = HIFI_ATMOS_QUALITY_SETTINGS[level];
      expect(cfg.tier).toBe(level);
      expect(cfg.froxelSlices).toBe(QUALITY_TIERS[level].aerialSlices);
      expect(cfg.lightShafts).toBe(QUALITY_TIERS[level].lightShafts);
      expect(cfg.shaftSteps > 0).toBe(cfg.lightShafts);
    }
  });

  it('renders each tier at an internal scale the tier allows', () => {
    for (const level of LEVELS) {
      const { internalScale } = HIFI_ATMOS_QUALITY_SETTINGS[level];
      expect(internalScale).toBeGreaterThanOrEqual(QUALITY_TIERS[level].internalScaleMin);
      expect(internalScale).toBeLessThanOrEqual(QUALITY_TIERS[level].internalScaleMax);
    }
  });

  it('starts both art dials at the shared defaults', () => {
    expect(DEFAULT_HIFI_ART_DIALS.hazeScale).toBe(ART_DIAL_DEFAULTS[0]);
    expect(DEFAULT_HIFI_ART_DIALS.archBrightness).toBe(ART_DIAL_DEFAULTS[1]);
  });
});
