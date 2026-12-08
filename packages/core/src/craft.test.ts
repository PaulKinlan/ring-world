import { describe, expect, it } from 'vitest';
import {
  CRAFT_FLAG,
  CRAFT_TIERS,
  type CraftTelemetry,
  type CraftTier,
  isCraftTier,
  type MountedCraftTier,
} from './craft.ts';

describe('craft contracts (#331)', () => {
  it('defines the stable flag token and ordered craft tier table', () => {
    expect(CRAFT_FLAG).toBe('craft');
    expect(CRAFT_TIERS).toEqual(['none', 'suit', 'flycycle', 'ship']);
    const mounted: MountedCraftTier = 'flycycle';
    expect(CRAFT_TIERS).toContain(mounted);
  });

  it('validates craft tier strings safely with isCraftTier', () => {
    for (const tier of CRAFT_TIERS) {
      const checked: CraftTier = tier;
      expect(isCraftTier(checked)).toBe(true);
    }
    for (const invalid of ['', 'walk', 'fly', 'NONE', null, undefined, 0, {}]) {
      expect(isCraftTier(invalid)).toBe(false);
    }
  });

  it('matches the readonly CraftTelemetry wire shape', () => {
    const sample: CraftTelemetry = {
      tier: 'ship',
      mounted: true,
      speedMps: 250,
      velS: 250,
      velU: 0,
      velH: 12,
      altAglM: 1200,
      energy: 0.75,
      boostActive: false,
      overWater: true,
      grounded: false,
      airDensity: 0.82,
      effectiveG: 0.99,
      rollRad: 0.04,
      reducedMotion: false,
    };
    expect(sample.tier).toBe('ship');
    expect(sample.mounted).toBe(true);
  });
});
