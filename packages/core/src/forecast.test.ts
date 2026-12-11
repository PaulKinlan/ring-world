import { describe, expect, it } from 'vitest';
import {
  type ForecastPlace,
  MAX_FORECAST_PASSINGS_PER_PLACE,
  MAX_FORECAST_PLACES,
  type MigrationForecastResult,
} from './forecast.ts';
import { isMessage, type MainToSim, PROTOCOL_VERSION, type SimToMain } from './messages.ts';

function place(i: number): ForecastPlace {
  return { id: `spot:${i}`, pos: { ts0: i, s: 12.5 + i, u: -3.25, h: 40 } };
}

describe('migration forecast contract (#5053)', () => {
  it('carries the request to the sim and survives the port (structured clone)', () => {
    const msg: MainToSim = {
      v: PROTOCOL_VERSION,
      type: 'forecastMigrations',
      id: 7,
      places: [place(0), place(1)],
      fromS: 1_000,
      toS: 260_200,
      maxPerPlace: 2,
    };
    expect(isMessage(msg)).toBe(true);
    const copy = structuredClone(msg);
    expect(copy).toEqual(msg);
    expect(isMessage(copy)).toBe(true);
  });

  it('carries the answer back with the same id, including the no-ecology case', () => {
    const result: MigrationForecastResult = {
      id: 7,
      available: true,
      places: [
        {
          id: 'spot:0',
          passings: [{ startS: 4_000, endS: 9_500, strength: 0.62, speciesId: 'grazer-03' }],
        },
        { id: 'spot:1', passings: [] },
      ],
    };
    const reply: SimToMain = { v: PROTOCOL_VERSION, type: 'migrationForecast', ...result };
    expect(isMessage(reply)).toBe(true);
    expect(structuredClone(reply)).toEqual(reply);

    const off: Extract<SimToMain, { type: 'migrationForecast' }> = {
      v: PROTOCOL_VERSION,
      type: 'migrationForecast',
      id: 8,
      available: false,
      places: [],
    };
    expect(isMessage(off)).toBe(true);
  });

  it('bounds the work a page can ask of the sim', () => {
    expect(MAX_FORECAST_PLACES).toBe(16);
    expect(MAX_FORECAST_PASSINGS_PER_PLACE).toBe(8);
  });
});
