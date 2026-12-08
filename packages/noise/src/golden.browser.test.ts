// The same golden vectors in Chromium: shared links must reproduce worlds in every engine.
import { describe, expect, it } from 'vitest';
import golden from '../golden/noise.json' with { type: 'json' };
import { goldenCases } from './golden-cases.ts';

describe('golden vectors (Chromium)', () => {
  it('match golden/noise.json', () => {
    expect(goldenCases()).toEqual(golden);
  });
});
