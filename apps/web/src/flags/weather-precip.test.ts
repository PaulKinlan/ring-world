import { discoverPasses } from '@arcward/render';
import { describe, expect, it } from 'vitest';
import { allFlags } from '../skeleton/flags.ts';
import weatherPrecipFlag, { WEATHER_PRECIP_FLAG } from './weather-precip.ts';

describe('?flags=weather-precip (#1298)', () => {
  it('registers uniquely in allFlags() and gates auto-discovered WeatherPass', () => {
    expect(WEATHER_PRECIP_FLAG).toBe('weather-precip');
    expect(weatherPrecipFlag.name).toBe(WEATHER_PRECIP_FLAG);
    expect(weatherPrecipFlag.task).toBe('render-weather');

    const matches = allFlags().filter((f) => f.name === WEATHER_PRECIP_FLAG);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.task).toBe('render-weather');

    const entry = discoverPasses().find((p) => p.id === 'weather');
    expect(entry).toBeDefined();
    expect(entry?.module.flag).toBe(WEATHER_PRECIP_FLAG);
  });
});
