import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { discoverPasses } from '@arcward/render';
import { describe, expect, it } from 'vitest';
import { allFlags } from './flags.ts';
import {
  collectFlagRows,
  EXTRA_FLAGS,
  FLAGS_DOC_END,
  FLAGS_DOC_START,
  passSummary,
  renderFlagsDoc,
  spliceFlagsDoc,
} from './flags-doc.ts';
import { resolveSkeletonDefaultFlags } from './wire.ts';

const repo = resolve(import.meta.dirname, '../../../..');
const readmePath = resolve(repo, 'README.md');

function buildBlock(): string {
  const passes = discoverPasses().flatMap((e) => {
    const flag = e.module.flag;
    if (typeof flag !== 'string') return [];
    let source = '';
    try {
      source = readFileSync(resolve(repo, 'packages/render/src', e.id, 'pass.ts'), 'utf8');
    } catch {
      // A pass with no readable source still gets a row, without a description.
    }
    return [{ id: e.id, flag, summary: passSummary(source) }];
  });
  const rows = collectFlagRows({
    files: allFlags(),
    passes,
    extras: EXTRA_FLAGS,
    defaults: resolveSkeletonDefaultFlags(new Set()),
  });
  return renderFlagsDoc(rows);
}

describe('README flags table', () => {
  it('matches the flags in the code (fix: pnpm --filter @arcward/web flags:doc)', () => {
    const readme = readFileSync(readmePath, 'utf8');
    const next = spliceFlagsDoc(readme, buildBlock());
    if (process.env.ARCWARD_WRITE_FLAGS_DOC === '1') {
      if (next !== readme) writeFileSync(readmePath, next);
      return;
    }
    expect(
      next === readme,
      'README.md "All feature flags" is out of date: run `pnpm --filter @arcward/web flags:doc` and commit README.md',
    ).toBe(true);
  });
});

describe('passSummary', () => {
  it('keeps the first sentence of the header comment without boilerplate', () => {
    expect(
      passSummary(
        '// Auto-discovered breaching coastal dolphin pods pass\n// (`?flags=ocean-dolphins`, order 372).\nimport x',
      ),
    ).toBe('Breaching coastal dolphin pods');
    expect(
      passSummary('// Trees render pass (order 220, behind `?flags=render-trees`): more\n'),
    ).toBe('Trees');
    expect(passSummary('import x from "y";\n')).toBe('');
  });
});

describe('collectFlagRows', () => {
  it('merges sources by name, prefers the page description and marks defaults', () => {
    const rows = collectFlagRows({
      files: [
        { name: 'b', task: 't', turnsOn: 'Page B' },
        { name: 'c', task: 't', turnsOn: 'Page C', defaultEnabled: true },
      ],
      passes: [
        { id: 'b', flag: 'b', summary: 'Pass B' },
        { id: 'a', flag: 'a', summary: 'Pass A' },
      ],
      extras: [{ name: 'fly', turnsOn: 'Fly', where: 'sim' }],
      defaults: ['a', 'render-sky'],
    });
    expect(rows).toEqual([
      { name: 'a', on: true, turnsOn: 'Pass A (render pass)', where: 'render' },
      { name: 'b', on: false, turnsOn: 'Page B', where: 'page + render' },
      { name: 'c', on: true, turnsOn: 'Page C', where: 'page' },
      { name: 'fly', on: false, turnsOn: 'Fly', where: 'sim' },
      { name: 'render-sky', on: true, turnsOn: '', where: '' },
    ]);
  });
});

describe('renderFlagsDoc and spliceFlagsDoc', () => {
  it('escapes pipes and replaces only the marked block', () => {
    const block = renderFlagsDoc([{ name: 'x', on: false, turnsOn: 'a | b', where: 'page' }]);
    expect(block).toContain('| `x` | off | A \\| b | page |');
    const readme = `top\n${FLAGS_DOC_START}\nold\n${FLAGS_DOC_END}\nbottom\n`;
    expect(spliceFlagsDoc(readme, block)).toBe(`top\n${block}\nbottom\n`);
    expect(() => spliceFlagsDoc('no markers', block)).toThrow(/markers/);
  });
});
