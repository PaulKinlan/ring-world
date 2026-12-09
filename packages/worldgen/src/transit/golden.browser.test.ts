// Same transit fingerprints in Chromium: shared world seeds must give the same network everywhere.
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/transit.json' with { type: 'json' };
import { goldenTransitCases } from './golden-cases.ts';

describe('transit golden fingerprints (Chromium)', () => {
  it('match golden/1-dev/transit.json bit for bit', () => {
    expect(goldenTransitCases()).toEqual(golden);
  });
});
