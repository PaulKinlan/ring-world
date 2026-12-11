// Node tests for the season channel blends (#4949).
import { describe, expect, it } from 'vitest';
import type { WeatherRenderSample } from '../weather/types.ts';
import { blendEcologySeasonState, blendWeatherSeasonSample } from './channel.ts';

const wx = (over: Partial<WeatherRenderSample>): WeatherRenderSample => ({
  precipKind: 'none',
  precipRate: 0,
  windS_mps: 0,
  windU_mps: 0,
  cloudCover: 0,
  visibilityM: 10_000,
  stormCellDistM: 1e6,
  seasonPhase: 0,
  tempC: 10,
  airDensity: 1,
  ...over,
});

describe('season channel blends', () => {
  it('ecology: numbers fade, the phase takes the short way round', () => {
    const out = blendEcologySeasonState(
      { growthScale: 1, seasonPhaseDeg: 350, damage: 0 },
      { growthScale: 2, seasonPhaseDeg: 10, damage: 1 },
      0.25,
      {},
    );
    expect(out.growthScale).toBeCloseTo(1.25, 9);
    expect(out.damage).toBeCloseTo(0.25, 9);
    expect(out.seasonPhaseDeg).toBeCloseTo(355, 9);
  });

  it('ecology: a field only one side has comes from the nearer side, then leaves', () => {
    const half = blendEcologySeasonState({ totalProducer: 0.4 }, {}, 0.3, {});
    expect(half.totalProducer).toBe(0.4);
    const out = blendEcologySeasonState({ totalProducer: 0.4 }, {}, 0.7, half);
    expect(out.totalProducer).toBeUndefined();
  });

  it('weather: rain turns to snow through a dry moment, never a jump at full strength', () => {
    const rain = wx({ precipKind: 'rain', precipRate: 0.6 });
    const snow = wx({ precipKind: 'snow', precipRate: 0.8 });
    const out = wx({});
    expect(blendWeatherSeasonSample(rain, snow, 0.25, out)).toMatchObject({ precipKind: 'rain' });
    expect(out.precipRate).toBeCloseTo(0.3, 9);
    blendWeatherSeasonSample(rain, snow, 0.5, out);
    expect(out.precipRate).toBe(0);
    blendWeatherSeasonSample(rain, snow, 0.75, out);
    expect(out.precipKind).toBe('snow');
    expect(out.precipRate).toBeCloseTo(0.4, 9);
  });

  it('weather: same kind fades the rate straight across; phase wraps', () => {
    const a = wx({ precipKind: 'rain', precipRate: 0.2, seasonPhase: 0.95, tempC: 0 });
    const b = wx({ precipKind: 'rain', precipRate: 0.6, seasonPhase: 0.05, tempC: 10 });
    const out = blendWeatherSeasonSample(a, b, 0.5, wx({}));
    expect(out.precipRate).toBeCloseTo(0.4, 9);
    expect(out.tempC).toBeCloseTo(5, 9);
    expect(out.seasonPhase).toBeCloseTo(0, 9);
  });

  it('weather: from dry to rain uses the wet side kind all the way', () => {
    const out = blendWeatherSeasonSample(
      wx({}),
      wx({ precipKind: 'rain', precipRate: 1 }),
      0.1,
      wx({}),
    );
    expect(out.precipKind).toBe('rain');
    expect(out.precipRate).toBeCloseTo(0.1, 9);
  });

  it('never lets a bad number through', () => {
    const out = blendWeatherSeasonSample(
      wx({ tempC: Number.NaN }),
      wx({ tempC: 20 }),
      Number.NaN,
      wx({}),
    );
    expect(Number.isFinite(out.tempC)).toBe(true);
  });
});
