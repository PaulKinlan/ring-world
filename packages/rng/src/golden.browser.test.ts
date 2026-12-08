// The same golden vectors in Chromium: shared links must reproduce worlds in every engine.
import { describe, expect, it } from 'vitest';
import golden from '../golden/rng.json' with { type: 'json' };
import { goldenCases } from './golden-cases.ts';

describe('golden vectors (Chromium)', () => {
  it('match golden/rng.json', () => {
    expect(goldenCases()).toEqual(golden);
  });
});
