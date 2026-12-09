// Transit golden fingerprints in Node. Regenerate via GOLDEN_UPDATE=1 when transit topology intentionally changes.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/transit.json' with { type: 'json' };
import { goldenTransitCases } from './golden-cases.ts';

describe('transit golden fingerprints (Node)', () => {
  it('match golden/1-dev/transit.json', () => {
    const now = goldenTransitCases();
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(new URL('../../golden/1-dev/transit.json', import.meta.url));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now).toEqual(golden);
  });
});
