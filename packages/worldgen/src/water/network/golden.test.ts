// Golden water networks in Node. Rewrite with
//   GOLDEN_UPDATE=1 pnpm vitest run --project node src/water/network/golden.test.ts
// Any change changes generated worlds and needs a reason in the PR (plan section 3).
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from './golden.json' with { type: 'json' };
import { goldenWaterCases } from './golden-cases.ts';

describe('water network golden fingerprints (Node)', () => {
  it('match golden.json (three ring names per class)', () => {
    const now = goldenWaterCases();
    if (process.env.GOLDEN_UPDATE) {
      writeFileSync(
        fileURLToPath(new URL('./golden.json', import.meta.url)),
        `${JSON.stringify(now, null, 2)}\n`,
      );
      return;
    }
    expect(now).toEqual(golden);
  }, 120_000);
});
