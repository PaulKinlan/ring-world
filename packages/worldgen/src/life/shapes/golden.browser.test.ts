// Cross-engine (Chromium V8 + Wasm detmath) golden verification for tree shapes.
import { describe, expect, it } from 'vitest';
import golden from '../../../golden/1-dev/tree-shapes.json' with { type: 'json' };
import { goldenTreeShapeCases } from './golden-cases.ts';

describe('worldgen tree shape golden fingerprints (Chromium)', () => {
  it('match golden/1-dev/tree-shapes.json bit for bit in Chromium', () => {
    const now = goldenTreeShapeCases();
    expect(now).toEqual(golden);
  });
});
