// Same golden fingerprints in Chromium: shared world links must produce identical tiles everywhere.
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/terrain.json' with { type: 'json' };
import { goldenTerrainCases } from './golden-cases.ts';

describe('worldgen golden fingerprints (Chromium)', () => {
  it('match golden/1-dev/terrain.json bit for bit', () => {
    expect(goldenTerrainCases()).toEqual(golden);
  });
});
