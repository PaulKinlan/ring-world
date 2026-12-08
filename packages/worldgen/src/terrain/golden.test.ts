// Golden fingerprints in Node. `pnpm golden:update worldgen` rewrites golden/1-dev/terrain.json;
// any change changes generated worlds and needs a reason in the PR (plan section 3).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/terrain.json' with { type: 'json' };
import { goldenTerrainCases, TILES_PER_PRESET } from './golden-cases.ts';

describe('worldgen golden fingerprints (Node)', () => {
  it('match golden/1-dev/terrain.json (20 tiles per preset)', () => {
    const now = goldenTerrainCases();
    for (const entries of Object.values(now.presets)) {
      expect(entries).toHaveLength(TILES_PER_PRESET);
    }
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(new URL('../../golden/1-dev/terrain.json', import.meta.url));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now).toEqual(golden);
  });
});
