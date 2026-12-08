import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { findWorkbenches, workbenchIndex, workbenchTarget } from './workbenches.ts';

const repo = mkdtempSync(join(tmpdir(), 'arcward-wb-'));
afterAll(() => rmSync(repo, { recursive: true, force: true }));

describe('workbench discovery', () => {
  mkdirSync(join(repo, 'packages/noise/workbench'), { recursive: true });
  mkdirSync(join(repo, 'packages/core/src'), { recursive: true });
  writeFileSync(join(repo, 'packages/noise/workbench/fbm.html'), '');
  writeFileSync(join(repo, 'packages/noise/workbench/fbm.ts'), '');
  writeFileSync(join(repo, 'packages/noise/workbench/a.html'), '');

  it('finds packages/*/workbench/*.html with no list to edit', () => {
    expect(findWorkbenches(repo)).toEqual([
      { pkg: 'noise', file: 'a.html' },
      { pkg: 'noise', file: 'fbm.html' },
    ]);
  });

  it('maps /wb/<pkg>/<file> into the package, and nothing outside it', () => {
    expect(workbenchTarget(repo, '/wb/noise/fbm.ts?import')).toBe(
      `/@fs${join(repo, 'packages/noise/workbench/fbm.ts')}?import`,
    );
    expect(workbenchTarget(repo, '/wb/noise/../src/index.ts')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/')).toBeUndefined();
    expect(workbenchTarget(repo, '/src/main.ts')).toBeUndefined();
  });

  it('lists them, or says how to add one', () => {
    const html = workbenchIndex(findWorkbenches(repo));
    expect(html).toContain('href="/wb/noise/fbm.html"');
    expect(workbenchIndex([], 'sky')).toContain('No workbench in packages/sky/workbench/');
  });

  it('blocks URL-encoded, double-encoded, backslash, and NUL traversal in workbenchTarget and tolerates non-dir workbenches (#727)', () => {
    expect(workbenchTarget(repo, '/wb/noise/%2e%2e/%2e%2e/package.json')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/%252e%252e/src/index.ts')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/..%2fsrc/index.ts')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/..\\src\\index.ts')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/fbm.html%00.js')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise/%E0%A4%A')).toBeUndefined();
    expect(workbenchTarget(repo, '/wb/noise//fbm.html')).toBeUndefined();

    // Missing packages/ dir or file named workbench does not throw.
    const emptyRepo = mkdtempSync(join(tmpdir(), 'arcward-wb-empty-'));
    try {
      expect(findWorkbenches(emptyRepo)).toEqual([]);
      mkdirSync(join(emptyRepo, 'packages/broken'), { recursive: true });
      writeFileSync(join(emptyRepo, 'packages/broken/workbench'), 'not a dir');
      expect(findWorkbenches(emptyRepo)).toEqual([]);
    } finally {
      rmSync(emptyRepo, { recursive: true, force: true });
    }
  });
});
