// Lore golden fingerprints in Node. Run with GOLDEN_UPDATE=1 to regenerate golden/1-dev/lore.json.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/lore.json' with { type: 'json' };
import { goldenLoreCases } from './golden-cases.ts';

describe('lore golden fingerprints (Node)', () => {
  it('match golden/1-dev/lore.json', () => {
    const now = goldenLoreCases();
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(new URL('../../golden/1-dev/lore.json', import.meta.url));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now).toEqual(golden);
  });
});
