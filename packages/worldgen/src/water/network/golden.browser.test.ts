// The same golden water networks in Chromium: every machine grows the same rivers.
import { describe, expect, it } from 'vitest';
import golden from './golden.json' with { type: 'json' };
import { goldenWaterCases } from './golden-cases.ts';

describe('water network golden fingerprints (Chromium)', () => {
  it('match golden.json bit for bit', () => {
    expect(goldenWaterCases()).toEqual(golden);
  }, 120_000);
});
