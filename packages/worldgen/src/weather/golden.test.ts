import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/weather.json' with { type: 'json' };
import { goldenWeatherCases } from './golden-cases.ts';

const here = dirname(fileURLToPath(import.meta.url));
const goldenPath = resolve(here, '../../golden/1-dev/weather.json');

describe('weather golden fingerprints (Node)', () => {
  it('match golden/1-dev/weather.json across all presets', () => {
    const actual = goldenWeatherCases();
    if (process.env.GOLDEN_UPDATE === '1') {
      writeFileSync(goldenPath, `${JSON.stringify(actual, null, 2)}\n`);
      return;
    }
    expect(actual).toEqual(golden);
  });
});
