// Golden vectors in Node. `pnpm golden:update rng` rewrites golden/rng.json; a change to
// it changes generator output and needs a line in the PR saying why (plan section 3).
import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import golden from '../golden/rng.json' with { type: 'json' };
import { goldenCases } from './golden-cases.ts';

describe('golden vectors (Node)', () => {
  it('match golden/rng.json', () => {
    const now = goldenCases();
    if (process.env.GOLDEN_UPDATE) {
      writeFileSync(
        new URL('../golden/rng.json', import.meta.url),
        `${JSON.stringify(now, null, 2)}\n`,
      );
      // The imported `golden` is the old file: nothing to compare against until the next run.
      return;
    }
    expect(now).toEqual(golden);
  });
});
