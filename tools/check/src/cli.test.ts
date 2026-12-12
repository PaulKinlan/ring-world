import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAll } from './cli.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

describe('cli.ts runAll integration (#5445)', () => {
  it('passes cleanly on the live repository with all ratchets active', () => {
    expect(runAll(REPO_ROOT)).toEqual([]);
  }, 30_000);

  it('wires anti-bloat ratchets into runAll for synthetic workspaces without false positives', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'cli-ratchets-'));
    try {
      const file = join(tmp, 'apps/web/src/bloated.ts');
      mkdirSync(join(file, '..'), { recursive: true });
      const lines = `${Array.from({ length: 601 }, (_, i) => `const a${i} = ${i};`).join('\n')}\n`;
      writeFileSync(file, lines, 'utf8');

      const errs = runAll(tmp);
      expect(
        errs.some((e) => e.includes('max-loc: apps/web/src/bloated.ts') && e.includes('601 LOC')),
      ).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
