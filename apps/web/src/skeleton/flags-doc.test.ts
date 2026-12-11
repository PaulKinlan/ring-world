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

// Raw text, not code: the repo README this test keeps in sync (a glob, so the import rule
// that keeps packages apart does not apply to a documentation file).
const README_PATH = '../../../../README.md';
const readme =
  Object.values(
    import.meta.glob<string>('../../../../README.md', {
      eager: true,
      query: '?raw',
      import: 'default',
    }),
  )[0] ?? '';

/** Render pass sources keyed by folder name, for their header comments. */
const passSources: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob<string>('../../../../packages/render/src/*/pass.ts', {
      eager: true,
      query: '?raw',
      import: 'default',
    }),
  ).map(([path, src]) => [path.split('/').at(-2) ?? path, src]),
);

function buildBlock(): string {
  const passes = discoverPasses().flatMap((e) => {
    const flag = e.module.flag;
    if (typeof flag !== 'string') return [];
    return [{ id: e.id, flag, summary: passSummary(passSources[e.id] ?? '') }];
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
  // A file snapshot of the whole README: fails when the generated block is out of date;
  // `pnpm --filter @arcward/web flags:doc` (vitest -u on this file) rewrites it.
  it('matches the flags in the code (fix: pnpm --filter @arcward/web flags:doc)', async () => {
    expect(Object.keys(passSources).length).toBeGreaterThan(20);
    expect(readme).toContain('# Arcward');
    await expect(spliceFlagsDoc(readme, buildBlock())).toMatchFileSnapshot(README_PATH);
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
  it('escapes pipes, renders On/Off links with URL encoding and baseUrl, and replaces only the marked block', () => {
    const block = renderFlagsDoc([{ name: 'x', on: false, turnsOn: 'a | b', where: 'page' }]);
    expect(block).toContain(
      'The **On** / **Off** links open `arcward.app` with that flag forced on or off.',
    );
    expect(block).toContain('| Flag | Default | Try | What it does | Read by |');
    expect(block).toContain(
      '| `x` | off | [On](https://arcward.app/?flags=x) · [Off](https://arcward.app/?flags=no-x) | A \\| b | page |',
    );
    const encoded = renderFlagsDoc(
      [{ name: 'a/b?c', on: true, turnsOn: 'desc', where: 'render' }],
      'https://preview.arcward.dev/',
    );
    expect(encoded).toContain(
      '| `a/b?c` | **on** | [On](https://preview.arcward.dev/?flags=a%2Fb%3Fc) · [Off](https://preview.arcward.dev/?flags=no-a%2Fb%3Fc) | Desc | render |',
    );
    const readme = `top\n${FLAGS_DOC_START}\nold\n${FLAGS_DOC_END}\nbottom\n`;
    expect(spliceFlagsDoc(readme, block)).toBe(`top\n${block}\nbottom\n`);
    expect(() => spliceFlagsDoc('no markers', block)).toThrow(/markers/);
  });
});
