// Lore golden fingerprints in Chromium: must agree bit for bit with golden/1-dev/lore.json.
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/lore.json' with { type: 'json' };
import { goldenLoreCases } from './golden-cases.ts';

describe('lore golden fingerprints (Chromium)', () => {
  it('match golden/1-dev/lore.json', () => {
    expect(goldenLoreCases()).toEqual(golden);
  });
});
