import { describe, expect, it } from 'vitest';
import {
  CRAFT_TIER_OPTIONS,
  craftTierHint,
  craftTierLabel,
  defaultCraftTelemetry,
  formatCraftAltitude,
  formatCraftAtmosphere,
  formatCraftEnergy,
  formatCraftGravity,
  formatCraftRoll,
  formatCraftSpeed,
  nextCraftTier,
} from './format.ts';
import { CRAFT_CSS } from './panel.ts';

describe('craft panel formatting (#331)', () => {
  it('orders tier options and cycles Foot -> Suit -> Flycycle -> Ship -> Foot', () => {
    expect(CRAFT_TIER_OPTIONS.map((o) => o.id)).toEqual(['none', 'suit', 'flycycle', 'ship']);
    expect(craftTierLabel('none')).toBe('Foot');
    expect(craftTierLabel('suit')).toBe('Suit');
    expect(craftTierLabel('flycycle')).toBe('Flycycle');
    expect(craftTierLabel('ship')).toBe('Ship');

    expect(nextCraftTier('none')).toBe('suit');
    expect(nextCraftTier('suit')).toBe('flycycle');
    expect(nextCraftTier('flycycle')).toBe('ship');
    expect(nextCraftTier('ship')).toBe('none');
    expect(nextCraftTier('unknown' as 'none')).toBe('suit');
  });

  it('formats speed with spinward / anti-spin indicator and guards non-finite numbers', () => {
    expect(formatCraftSpeed({ speedMps: 0, velS: 0 })).toBe('0 m/s');
    expect(formatCraftSpeed({ speedMps: 35, velS: 34.8 })).toBe('35 m/s · +s Spin');
    expect(formatCraftSpeed({ speedMps: 1400, velS: -1395 })).toBe('1.4 km/s · -s Anti');
    expect(formatCraftSpeed({ speedMps: 18, velS: 0.1 })).toBe('18 m/s');
    expect(formatCraftSpeed({ speedMps: Number.NaN, velS: Number.POSITIVE_INFINITY })).toBe(
      '0 m/s',
    );
  });

  it('formats altitude AGL vs surface water skim cleanly', () => {
    expect(formatCraftAltitude({ altAglM: 1.8, overWater: true })).toBe('2 m · Water');
    expect(formatCraftAltitude({ altAglM: 420, overWater: false })).toBe('420 m AGL');
    expect(formatCraftAltitude({ altAglM: 24_500, overWater: false })).toBe('24.5 km AGL');
    expect(formatCraftAltitude({ altAglM: Number.NaN, overWater: false })).toBe('0 m AGL');
  });

  it('formats apparent gravity with orbital-float highlight when anti-spin cancels spin', () => {
    expect(formatCraftGravity({ effectiveG: 0.74, mounted: false })).toBe('0.74 g');
    expect(formatCraftGravity({ effectiveG: 0.02, mounted: true })).toBe('0.00 g · Orbital float');
    expect(formatCraftGravity({ effectiveG: 0.02, mounted: false })).toBe('0.02 g');
    expect(formatCraftGravity({ effectiveG: Number.NaN, mounted: true })).toBe('1.00 g');
  });

  it('formats air density from sea-level to thin air and vacuum ballistic', () => {
    expect(formatCraftAtmosphere(1)).toBe('1.00 atm');
    expect(formatCraftAtmosphere(0.12)).toBe('0.12 atm · Thin air');
    expect(formatCraftAtmosphere(0)).toBe('Vacuum · Ballistic');
    expect(formatCraftAtmosphere(0.0005)).toBe('Vacuum · Ballistic');
    expect(formatCraftAtmosphere(Number.NaN)).toBe('1.00 atm');
  });

  it('formats boost capacitor percentages, statuses, and comfort roll readouts', () => {
    expect(formatCraftEnergy(1, false)).toEqual({
      pct: 100,
      text: '100% · Ready',
      status: 'Ready',
    });
    expect(formatCraftEnergy(0.64, true)).toEqual({
      pct: 64,
      text: '64% · Boosting',
      status: 'Boosting',
    });
    expect(formatCraftEnergy(0.2, false)).toEqual({ pct: 20, text: '20% · Low', status: 'Low' });
    expect(formatCraftEnergy(0.5, false)).toEqual({
      pct: 50,
      text: '50% · Recharging',
      status: 'Recharging',
    });
    expect(formatCraftEnergy(Number.NaN, false).pct).toBe(100);

    expect(formatCraftRoll(0, false)).toBe('0° level');
    expect(formatCraftRoll((10 * Math.PI) / 180, false)).toBe('+10°');
    expect(formatCraftRoll((-8 * Math.PI) / 180, true)).toBe('-8° calm');
    expect(formatCraftRoll(Number.NaN, false)).toBe('0° level');

    const fallback = defaultCraftTelemetry('suit', true);
    expect(fallback.tier).toBe('suit');
    expect(fallback.mounted).toBe(false);
    expect(fallback.reducedMotion).toBe(true);
  });

  it('rejects prototype-pollution tier keys and guards formatCraftRoll degree overflow (#1040)', () => {
    for (const key of ['toString', 'constructor', '__proto__', 'valueOf']) {
      expect(defaultCraftTelemetry(key as 'none').tier).toBe('none');
      expect(craftTierLabel(key as 'none')).toBe('Foot');
      expect(craftTierHint(key as 'none')).toContain('On foot');
    }
    expect(formatCraftRoll(1e308, false)).toBe('0° level');
    expect(formatCraftRoll(-1e308, true)).toBe('0° level');
    expect(formatCraftSpeed(null as unknown as { speedMps: number; velS: number })).toBe('0 m/s');
    expect(formatCraftAltitude(null as unknown as { altAglM: number; overWater: boolean })).toBe(
      '0 m AGL',
    );
    expect(formatCraftGravity(null as unknown as { effectiveG: number; mounted: boolean })).toBe(
      '1.00 g',
    );
    expect(formatCraftGravity({ effectiveG: 1e25, mounted: false })).not.toContain('e+');
    expect(formatCraftAtmosphere(1e25)).not.toContain('e+');
  });

  it('ships Clean View, focus-visible & forced-colors ButtonFace/Highlight/meter CSS', () => {
    expect(CRAFT_CSS).not.toContain('!important');
    expect(CRAFT_CSS).toContain('body.aw-clean .aw-panel.aw-p-craft');
    expect(CRAFT_CSS).toContain('.aw-clean .aw-panel.aw-p-craft');
    expect(CRAFT_CSS).toContain('.aw-p-craft button:focus-visible');
    const fcBlock = CRAFT_CSS.slice(CRAFT_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('.aw-p-craft .aw-craft-fill[data-boost="true"]');
    expect(fcBlock).toContain('.aw-p-craft .aw-craft-fill[data-low="true"]');
    expect(fcBlock).toContain('.aw-p-craft button:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-p-craft button[aria-pressed="true"]:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-p-craft button:disabled');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('background: ButtonFace;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');

    // Prototype-only and array craft telemetry inputs fall back cleanly.
    const protoSpeed = Object.create({ speedMps: 90, velS: 90 }) as {
      speedMps: number;
      velS: number;
    };
    expect(formatCraftSpeed(protoSpeed)).toBe('0 m/s');
    expect(formatCraftSpeed([] as unknown as { speedMps: number; velS: number })).toBe('0 m/s');
    const protoAlt = Object.create({ altAglM: 120, overWater: true }) as {
      altAglM: number;
      overWater: boolean;
    };
    expect(formatCraftAltitude(protoAlt)).toBe('0 m AGL');
    const protoGrav = Object.create({ effectiveG: 0.01, mounted: true }) as {
      effectiveG: number;
      mounted: boolean;
    };
    expect(formatCraftGravity(protoGrav)).toBe('1.00 g');
  });
});
