import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  COMMENT_HYGIENE_ALLOWLIST,
  checkCommentHygiene,
  commentTextByLine,
  findCommentFindings,
} from './comment-hygiene.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

function withTempRepo(files: Record<string, string>, fn: (root: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'comment-hygiene-'));
  try {
    for (const [rel, body] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(resolve(full, '..'), { recursive: true });
      writeFileSync(full, body, 'utf8');
    }
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const rules = (src: string) => findCommentFindings(src).map((f) => f.rule);

describe('comment-hygiene', () => {
  it('reads only comment text, not code or strings', () => {
    const lines = commentTextByLine("const a = 'for now'; // keeps it\n/* block */ const b = 1;");
    expect(lines[0]?.trim()).toBe('// keeps it');
    expect(lines[1]?.trim()).toBe('/* block */');
    expect(rules("const msg = 'Too many changes for now.';")).toEqual([]);
  });

  it('accepts only the WORKAROUND(#N): marker for a shortcut', () => {
    expect(rules('// Workaround for #5497: probe differs.')).toEqual(['shortcut']);
    expect(rules('// worked around the missing pool here')).toEqual(['shortcut']);
    expect(rules('// WORKAROUND(#5497): drop probeHeightForContext when this closes.')).toEqual([]);
  });

  it('rejects pointers to other lines by number', () => {
    expect(rules('// Match the guard in lines 117-120 above.')).toEqual(['line ref']);
    expect(rules('// See line 40 below.')).toEqual(['line ref']);
  });

  it('finds excuse wording', () => {
    expect(rules('// generous 15 s headroom instead of 4 s')).toEqual(['generous limit']);
    expect(rules('// CI ceiling relaxed 10x per Rule 9')).toEqual(['loosened limit']);
    expect(rules('// bumped the timeout to 30 s')).toEqual(['loosened limit']);
    expect(rules('// fails under parallel CI load')).toEqual(['under load']);
    expect(rules('// avoid flaky comparisons')).toEqual(['flaky']);
    expect(rules('// a quick fix')).toEqual(['stopgap']);
    expect(rules('// hacky but fine')).toEqual(['hack']);
    expect(rules('// so the tests pass')).toEqual([]);
    expect(rules('// to keep the check green')).toEqual(['make it pass']);
  });

  it('leaves ordinary words alone', () => {
    expect(rules('// speed-hack clients cannot teleport')).toEqual([]);
    expect(rules('// snow flakes drift down')).toEqual([]);
    expect(rules('// generous 110 m formation radius margin')).toEqual([]);
    expect(rules('// never widens permissions')).toEqual([]);
    expect(rules('// seqlock contention between writers')).toEqual([]);
  });

  it('caps files at their allowlist count and fails new files', () => {
    withTempRepo(
      {
        'packages/a/src/old.ts': '// flaky\n// for now\nexport const a = 1;\n',
        'packages/a/src/new.ts': '// hacky\nexport const b = 1;\n',
        'packages/a/src/marker.ts': '// lines 3-4 above\n// Workaround here\n',
      },
      (root) => {
        const errors = checkCommentHygiene(root, { 'packages/a/src/old.ts': 2 });
        expect(errors.some((e) => e.includes('old.ts'))).toBe(false);
        expect(errors.some((e) => e.includes('new.ts has 1 excuse comment(s), allowed 0'))).toBe(
          true,
        );
        expect(errors.filter((e) => e.includes('marker.ts'))).toHaveLength(2);
        expect(checkCommentHygiene(root, { 'packages/a/src/old.ts': 1 })).toContainEqual(
          expect.stringContaining('old.ts has 2 excuse comment(s), allowed 1'),
        );
        // Stale entries fail so the allowlist can only go down.
        expect(checkCommentHygiene(root, { 'packages/a/src/old.ts': 3 })).toContainEqual(
          expect.stringContaining(
            'old.ts has 2 excuse comment(s) but the allowlist allows 3; lower it to 2',
          ),
        );
        expect(
          checkCommentHygiene(root, { 'packages/a/src/old.ts': 2, 'packages/a/src/gone.ts': 1 }),
        ).toContainEqual(
          expect.stringContaining(
            'gone.ts has 0 excuse comment(s) but the allowlist allows 1; remove its entry',
          ),
        );
      },
    );
  });

  it('passes on the live repository with the committed allowlist', () => {
    expect(checkCommentHygiene(REPO_ROOT, COMMENT_HYGIENE_ALLOWLIST)).toEqual([]);
  });
});
