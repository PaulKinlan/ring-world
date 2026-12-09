// Same weather fingerprints in Chromium: shared world links must produce identical weather everywhere.
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/weather.json' with { type: 'json' };
import { goldenWeatherCases } from './golden-cases.ts';

describe('weather golden fingerprints (Chromium)', () => {
  it('match golden/1-dev/weather.json bit for bit', () => {
    expect(goldenWeatherCases()).toEqual(golden);
  });
});
