// Golden fingerprints in Node. `pnpm golden:update ringspec` rewrites golden/ringspec.json;
// a change to it changes generated rings and needs a line in the PR saying why.
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import golden from '../golden/ringspec.json' with { type: 'json' };
import { goldenCases } from './golden-cases.ts';

describe('golden ring specs (Node)', () => {
  it('match golden/ringspec.json', () => {
    const now = goldenCases();
    if (process.env.GOLDEN_UPDATE) {
      writeFileSync(
        new URL('../golden/ringspec.json', import.meta.url),
        `${JSON.stringify(now, null, 2)}\n`,
      );
      return;
    }
    expect(now).toEqual(golden);
  });
});
