// Chromium golden fingerprint parity check for `worldgen-caves`.
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/caves.json' with { type: 'json' };
import { computeCaveGoldenReport } from './golden-cases.ts';

describe('worldgen caves golden fingerprints (Chromium)', () => {
  it('matches golden/1-dev/caves.json bit for bit', () => {
    expect(computeCaveGoldenReport()).toEqual(golden);
  });
});
