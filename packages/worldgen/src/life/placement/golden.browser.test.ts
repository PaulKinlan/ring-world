import { describe, expect, it } from 'vitest';
import { computePlantGoldenReport, PLANT_GOLDEN_CASES } from './golden-cases.ts';
import goldenData from './golden-data.json' with { type: 'json' };

describe('plant placement golden fingerprints (Chromium)', () => {
  it('matches Node golden-data.json bit for bit in Chromium', () => {
    const actual = computePlantGoldenReport();
    expect(actual.cases).toHaveLength(PLANT_GOLDEN_CASES.length);
    expect(actual).toEqual(goldenData);
  });
});
