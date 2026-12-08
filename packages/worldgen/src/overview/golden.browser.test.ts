// Same overview golden fingerprints in Chromium: the arch must match across engines.
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/overview.json' with { type: 'json' };
import { goldenOverviewCases } from './golden-cases.ts';

describe('worldgen overview golden fingerprints (Chromium)', () => {
  it('match golden/1-dev/overview.json bit for bit', () => {
    expect(goldenOverviewCases()).toEqual(golden);
  });
});
