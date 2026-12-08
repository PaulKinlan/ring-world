import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newPackage } from './new-package.ts';

describe('newPackage', () => {
  it('creates a stub with entry, layer and AGENTS.md', () => {
    const root = mkdtempSync(join(tmpdir(), 'arcward-'));
    writeFileSync(join(root, 'tsconfig.base.json'), '{}');
    const dir = newPackage({ root, name: 'weather', layer: 4 });
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    expect(pkg.name).toBe('@arcward/weather');
    expect(pkg.exports).toEqual({ '.': './src/index.ts' });
    expect(pkg.arcward).toEqual({ layer: 4 });
    expect(readFileSync(join(dir, 'AGENTS.md'), 'utf8')).toContain('Layer:** 4');
    expect(() => newPackage({ root, name: 'weather', layer: 4 })).toThrow('already exists');
    expect(() => newPackage({ root, name: 'Bad Name', layer: 1 })).toThrow('kebab-case');
    expect(() =>
      newPackage({ root, name: 'other', layer: 1, group: 'package' as 'packages' }),
    ).toThrow('group must be one of');
    // The same package name in another group would make workspace resolution ambiguous.
    expect(() => newPackage({ root, name: 'weather', layer: 7, group: 'apps' })).toThrow(
      '@arcward/weather already exists in packages/weather',
    );
  });
});
