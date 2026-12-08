// Climate golden fingerprints in Node. `pnpm golden:update` rewrites golden/1-dev/climate.json;
// any change changes generated worlds (rivers, plants) and needs a reason in the PR.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/climate.json' with { type: 'json' };
import { goldenClimateCases } from './golden-cases.ts';

describe('climate golden fingerprints (Node)', () => {
  it('match golden/1-dev/climate.json', () => {
    const now = goldenClimateCases();
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(new URL('../../golden/1-dev/climate.json', import.meta.url));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now).toEqual(golden);
  });
});
