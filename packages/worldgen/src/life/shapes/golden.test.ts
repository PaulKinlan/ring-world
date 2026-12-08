// Golden fingerprints in Node. `GOLDEN_UPDATE=1 pnpm --filter @arcward/worldgen test` updates
// golden/1-dev/tree-shapes.json; any change changes tree geometry and needs a reason in the PR.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from '../../../golden/1-dev/tree-shapes.json' with { type: 'json' };
import { goldenTreeShapeCases } from './golden-cases.ts';

describe('worldgen tree shape golden fingerprints (Node)', () => {
  it('match golden/1-dev/tree-shapes.json across all tree species', () => {
    const now = goldenTreeShapeCases();
    expect(now.species.length).toBeGreaterThanOrEqual(8);
    if (process.env.GOLDEN_UPDATE) {
      const target = fileURLToPath(
        new URL('../../../golden/1-dev/tree-shapes.json', import.meta.url),
      );
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`);
      return;
    }
    expect(now).toEqual(golden);
  });
});
