// Node golden fingerprint check for `worldgen-fauna` (`GOLDEN_UPDATE=1` regenerates golden/1-dev/fauna.json).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/fauna.json' with { type: 'json' };
import { goldenFaunaCases } from './golden-cases.ts';

describe('worldgen-fauna golden fingerprints (Node)', () => {
  it('matches golden/1-dev/fauna.json across presets and seam cells', () => {
    const now = goldenFaunaCases();
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(new URL('../../golden/1-dev/fauna.json', import.meta.url));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now).toEqual(golden);
  });
});
