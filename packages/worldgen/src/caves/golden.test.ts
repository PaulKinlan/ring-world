// Golden fingerprints for `worldgen-caves`.
// `GOLDEN_UPDATE=1 pnpm --filter @arcward/worldgen exec vitest run --project node src/caves/golden.test.ts`
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import golden from '../../golden/1-dev/caves.json' with { type: 'json' };
import { computeCaveGoldenReport } from './golden-cases.ts';

describe('worldgen caves golden fingerprints (Node)', () => {
  it('matches golden/1-dev/caves.json across all 5 ring classes', () => {
    const now = computeCaveGoldenReport();
    expect(Object.keys(now.presets)).toEqual(['bishop', 'great', 'orbital', 'small', 'tuned']);
    if (process.env.GOLDEN_UPDATE === '1') {
      const target = fileURLToPath(new URL('../../golden/1-dev/caves.json', import.meta.url));
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, `${JSON.stringify(now, null, 2)}\n`, 'utf8');
      return;
    }
    expect(now).toEqual(golden);
  });
});
