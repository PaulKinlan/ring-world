import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createRepoSnapshot } from './snapshot.ts';

it('lists collector sources without temporary Wrangler bundles', () => {
  const root = mkdtempSync(join(tmpdir(), 'arcward-snapshot-'));
  try {
    const collector = join(root, 'apps', 'collector');
    const bundle = join(collector, '.wrangler', 'tmp', 'bundle-test');
    mkdirSync(bundle, { recursive: true });
    writeFileSync(join(bundle, 'middleware-loader.entry.ts'), '');
    const source = join(collector, 'worker.ts');
    writeFileSync(source, '');

    expect(createRepoSnapshot(root).listTs(collector)).toEqual([source]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
