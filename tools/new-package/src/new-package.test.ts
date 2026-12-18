import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { newPackage, parseNewPackageArgs } from './new-package.ts';

describe('newPackage', () => {
  it('creates a stub with entry, layer and AGENTS.md', () => {
    const root = mkdtempSync(join(tmpdir(), 'arcward-'));
    writeFileSync(join(root, 'tsconfig.base.json'), '{}');
    const dir = newPackage({ root, name: 'weather', layer: 4 });
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    expect(pkg.name).toBe('@arcward/weather');
    expect(pkg.scripts.test).toBe('node ../../tools/check/src/run-vitest.ts run --passWithNoTests');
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

  it('sanitizes multiline purpose, enforces safe-int layer, reports bad sibling JSON, and parses CLI strictly (#708)', () => {
    const root = mkdtempSync(join(tmpdir(), 'arcward-'));
    writeFileSync(join(root, 'tsconfig.base.json'), '{}');

    const dir = newPackage({ root, name: 'climate', layer: 2, purpose: 'Line one\nLine two' });
    const indexSrc = readFileSync(join(dir, 'src', 'index.ts'), 'utf8');
    expect(indexSrc.split('\n')[0]).toBe('// @arcward/climate: Line one Line two');

    expect(() => newPackage({ root, name: 'huge', layer: 1e30 })).toThrow('whole number');

    // Corrupted sibling package.json surfaces its relative path in the error.
    mkdirSync(join(root, 'packages', 'broken'), { recursive: true });
    writeFileSync(join(root, 'packages', 'broken', 'package.json'), '{bad json');
    expect(() => newPackage({ root, name: 'fresh', layer: 1 })).toThrow(
      /invalid JSON in packages\/broken\/package\.json/,
    );

    // CLI parser rejects empty --layer, unknown flags, missing values, and extra positionals.
    expect(
      parseNewPackageArgs(['weather', '--layer', '4', '--group', 'tools', '--purpose', 'ok']),
    ).toEqual({ name: 'weather', layer: 4, group: 'tools', purpose: 'ok' });
    expect(() => parseNewPackageArgs(['weather', '--layer', ''])).toThrow(/usage:/);
    expect(() => parseNewPackageArgs(['weather', '--layer'])).toThrow(/needs a value/);
    expect(() => parseNewPackageArgs(['weather', '--layer', '1', '--bogus'])).toThrow(
      /unknown option --bogus/,
    );
    expect(() => parseNewPackageArgs(['weather', 'extra', '--layer', '1'])).toThrow(
      /unexpected argument/,
    );
    expect(() => parseNewPackageArgs(null as never)).toThrow(/usage:/);

    // Control characters (NUL / ESC) are stripped from purpose cleanly.
    const cleanRoot = mkdtempSync(join(tmpdir(), 'arcward-clean-'));
    writeFileSync(join(cleanRoot, 'tsconfig.base.json'), '{}');
    const cleanDir = newPackage({
      root: cleanRoot,
      name: 'clean-pkg',
      layer: 2,
      purpose: 'Hello\x00\x1bworld',
    });
    expect(readFileSync(join(cleanDir, 'src', 'index.ts'), 'utf8')).toContain('Helloworld');
  });
});
