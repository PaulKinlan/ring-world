// The same golden fingerprints in Chromium: a shared link must build the same ring in every engine.
import { describe, expect, it } from 'vitest';
import golden from '../golden/ringspec.json' with { type: 'json' };
import { goldenCases } from './golden-cases.ts';

describe('golden ring specs (Chromium)', () => {
  it('match golden/ringspec.json', () => {
    expect(goldenCases()).toEqual(golden);
  });
});
