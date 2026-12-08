import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { computePlantGoldenReport, PLANT_GOLDEN_CASES } from './golden-cases.ts';
import goldenData from './golden-data.json' with { type: 'json' };

describe('plant placement golden fingerprints (Node)', () => {
  it('matches golden-data.json across 3 tiles per preset (15 tiles total)', () => {
    const actual = computePlantGoldenReport();
    expect(actual.cases).toHaveLength(PLANT_GOLDEN_CASES.length);
    for (const entry of actual.cases) {
      expect(entry.count).toBeGreaterThan(0);
    }
    if (process.env.GOLDEN_UPDATE === '1') {
      const outPath = resolve(dirname(fileURLToPath(import.meta.url)), 'golden-data.json');
      writeFileSync(outPath, `${JSON.stringify(actual, null, 2)}\n`, 'utf8');
      return;
    }
    expect(actual).toEqual(goldenData);
  });
});
