import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runAll } from './cli.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

describe('cli.ts runAll integration (#5445)', () => {
  it('passes cleanly on the live repository with all static ratchets active', () => {
    // Skip bundle-budget on the live repo (#6606) so concurrent `@arcward/web:build`
    // wiping `apps/web/dist` cannot race this test; post-build `pnpm check` enforces it (#5477).
    expect(runAll(REPO_ROOT, { skipBundleBudget: true })).toEqual([]);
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

  it('skips stale pre-build bundle-budget when skipBundleBudget is true while keeping other ratchets active (#5477)', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'cli-skip-bundle-'));
    try {
      const distAssets = join(tmp, 'apps/web/dist/assets');
      mkdirSync(distAssets, { recursive: true });
      writeFileSync(join(tmp, 'apps/web/dist/index.html'), '<!doctype html><html></html>', 'utf8');
      // Deterministic high-entropy payload exceeding the 90 KB gz onboarding-boot budget.
      const noisy = Buffer.alloc(100_000);
      let state = 0x12345678;
      for (let i = 0; i < noisy.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        noisy[i] = (state >>> 24) & 0xff;
      }
      writeFileSync(join(distAssets, 'onboarding-boot-STALE.js'), noisy);

      const bloated = join(tmp, 'apps/web/src/bloated.ts');
      mkdirSync(join(bloated, '..'), { recursive: true });
      writeFileSync(
        bloated,
        `${Array.from({ length: 601 }, (_, i) => `const b${i} = ${i};`).join('\n')}\n`,
        'utf8',
      );

      const fullErrs = runAll(tmp);
      expect(fullErrs.some((e) => e.startsWith('bundle-budget: onboarding-boot'))).toBe(true);
      expect(fullErrs.some((e) => e.includes('max-loc: apps/web/src/bloated.ts'))).toBe(true);

      const skippedErrs = runAll(tmp, { skipBundleBudget: true });
      expect(skippedErrs.some((e) => e.startsWith('bundle-budget:'))).toBe(false);
      expect(skippedErrs.some((e) => e.includes('max-loc: apps/web/src/bloated.ts'))).toBe(true);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
