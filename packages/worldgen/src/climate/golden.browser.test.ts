// Same climate fingerprints in Chromium: shared world links must give the same rivers everywhere.
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/climate.json' with { type: 'json' };
import { goldenClimateCases } from './golden-cases.ts';

describe('climate golden fingerprints (Chromium)', () => {
  it('match golden/1-dev/climate.json bit for bit', () => {
    expect(goldenClimateCases()).toEqual(golden);
  });
});
