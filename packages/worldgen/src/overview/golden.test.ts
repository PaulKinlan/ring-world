// Golden overview fingerprints in Node. `pnpm golden:update worldgen` rewrites
// golden/1-dev/overview.json; any change changes arch appearance and needs a reason in the PR.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/overview.json' with { type: 'json' };
import { goldenOverviewCases } from './golden-cases.ts';

describe('worldgen overview golden fingerprints (Node)', () => {
  it('match golden/1-dev/overview.json for all presets', () => {
    const now = goldenOverviewCases();
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(new URL('../../golden/1-dev/overview.json', import.meta.url));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now).toEqual(golden);
  });
});
