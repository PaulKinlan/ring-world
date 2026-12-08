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
});
