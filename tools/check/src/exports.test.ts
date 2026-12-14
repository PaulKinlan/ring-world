import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  analyzePackageBarrel,
  canonicalizeBarrelSource,
  checkExports,
  compareBiomeNatural,
  discoverPublicSubpaths,
  renderPublicBarrel,
  syncWorkspaceExports,
} from './exports.ts';

function makeTempWorkspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'arcward-exports-'));
  mkdirSync(join(dir, 'packages'), { recursive: true });
  return dir;
}

describe('tools/check/exports (#1495)', () => {
  it('discovers public.ts modules in alphabetical POSIX order and detects stale generated barrels', () => {
    const root = makeTempWorkspace();
    try {
      const pkgDir = join(root, 'packages/demo');
      mkdirSync(join(pkgDir, 'src/zebra'), { recursive: true });
      mkdirSync(join(pkgDir, 'src/alpha/nested'), { recursive: true });
      mkdirSync(join(pkgDir, 'src/fixtures'), { recursive: true });

      writeFileSync(
        join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@arcward/demo', arcward: { layer: 2 } }),
      );
      writeFileSync(join(pkgDir, 'src/zebra/public.ts'), 'export const zVal = 1;\n');
      writeFileSync(join(pkgDir, 'src/alpha/nested/public.ts'), 'export type AlphaId = string;\n');
      writeFileSync(join(pkgDir, 'src/fixtures/public.ts'), 'export const ignored = true;\n');
      writeFileSync(join(pkgDir, 'src/public.ts'), 'export const rootPublicIgnored = true;\n');

      const subpaths = discoverPublicSubpaths(join(pkgDir, 'src'));
      expect(subpaths).toEqual(['./alpha/nested/public.ts', './zebra/public.ts']);

      const expected = renderPublicBarrel('@arcward/demo', 'packages/demo', subpaths);
      writeFileSync(join(pkgDir, 'src/index.ts'), expected);
      expect(checkExports(root)).toEqual([]);

      // Adding a new feature public.ts without regenerating must fail checkExports cleanly.
      mkdirSync(join(pkgDir, 'src/mid'), { recursive: true });
      writeFileSync(join(pkgDir, 'src/mid/public.ts'), 'export const mid = 2;\n');
      const errs = checkExports(root);
      expect(errs.length).toBe(1);
      expect(errs[0]).toContain('generated barrel is out of date');

      const synced = syncWorkspaceExports({ root, mode: 'public', write: true });
      expect(synced[0]?.changed).toBe(true);
      expect(checkExports(root)).toEqual([]);
      const finalIndex = readFileSync(join(pkgDir, 'src/index.ts'), 'utf8');
      expect(finalIndex).toContain("export * from './mid/public.ts';");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('catches duplicate symbol collisions across public.ts features', () => {
    const root = makeTempWorkspace();
    try {
      const pkgDir = join(root, 'packages/collide');
      mkdirSync(join(pkgDir, 'src/a'), { recursive: true });
      mkdirSync(join(pkgDir, 'src/b'), { recursive: true });
      writeFileSync(
        join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@arcward/collide', arcward: { layer: 2 } }),
      );
      writeFileSync(join(pkgDir, 'src/a/public.ts'), 'export const SHARED_FLAG = "a";\n');
      writeFileSync(join(pkgDir, 'src/b/public.ts'), 'export const SHARED_FLAG = "b";\n');
      writeFileSync(
        join(pkgDir, 'src/index.ts'),
        renderPublicBarrel('@arcward/collide', 'packages/collide', [
          './a/public.ts',
          './b/public.ts',
        ]),
      );

      const errs = checkExports(root);
      expect(errs.some((e) => e.includes('duplicate exported symbol SHARED_FLAG'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('canonicalizes, merges split clauses, and detects broken targets & collisions', () => {
    const unsorted = [
      '// @arcward/sample: example barrel.',
      "export { zed, alpha } from './zeta/mod.ts';",
      "export { type BetaCfg, betaInit } from './alpha/mod.ts';",
      "export { alphaExtra } from './zeta/mod.ts';",
    ].join('\n');

    const sorted = canonicalizeBarrelSource(unsorted);
    expect(sorted.errors).toEqual([]);
    expect(sorted.changed).toBe(true);
    expect(sorted.content).toBe(
      [
        '// @arcward/sample: example barrel.',
        'export {',
        '  type BetaCfg,',
        '  betaInit,',
        "} from './alpha/mod.ts';",
        'export {',
        '  alpha,',
        '  alphaExtra,',
        '  zed,',
        "} from './zeta/mod.ts';",
        '',
      ].join('\n'),
    );

    const collision = canonicalizeBarrelSource(
      ["export { Foo } from './a.ts';", "export { Bar as Foo } from './b.ts';"].join('\n'),
    );
    expect(collision.errors.length).toBe(1);
    expect(collision.errors[0]).toContain('Duplicate exported symbol "Foo"');

    const root = makeTempWorkspace();
    try {
      const pkgDir = join(root, 'packages/broken');
      mkdirSync(join(pkgDir, 'src'), { recursive: true });
      writeFileSync(
        join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@arcward/broken', arcward: { layer: 1 } }),
      );
      writeFileSync(join(pkgDir, 'src/index.ts'), "export { nope } from './missing.ts';\n");
      const analysis = analyzePackageBarrel(root, '@arcward/broken', 'packages/broken');
      expect(analysis?.missingTargets).toEqual(['./missing.ts']);
      expect(checkExports(root)[0]).toContain('broken re-export target "./missing.ts"');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('passes cleanly on the real Arcward workspace', () => {
    const repoRoot = resolve(import.meta.dirname, '../../..');
    expect(checkExports(repoRoot)).toEqual([]);
  });

  it('orders hyphenated and nested public.ts subpaths identically to Biome organizeImports (#6044)', () => {
    const root = makeTempWorkspace();
    try {
      const pkgDir = join(root, 'packages/hyphen');
      for (const sub of [
        'survival-camps',
        'survival',
        'survival/nested',
        'survival_extra',
        'a10',
        'a2',
        'a1',
      ]) {
        mkdirSync(join(pkgDir, 'src', sub), { recursive: true });
        writeFileSync(
          join(pkgDir, 'src', sub, 'public.ts'),
          `export const val_${sub.replace(/[^a-z0-9]/gi, '_')} = 1;\n`,
        );
      }
      writeFileSync(
        join(pkgDir, 'package.json'),
        JSON.stringify({ name: '@arcward/hyphen', arcward: { layer: 2 } }),
      );

      const subpaths = discoverPublicSubpaths(join(pkgDir, 'src'));
      expect(subpaths).toEqual([
        './a1/public.ts',
        './a2/public.ts',
        './a10/public.ts',
        './survival/nested/public.ts',
        './survival/public.ts',
        './survival_extra/public.ts',
        './survival-camps/public.ts',
      ]);

      const barrel = renderPublicBarrel('@arcward/hyphen', 'packages/hyphen', subpaths);
      writeFileSync(join(pkgDir, 'src/index.ts'), barrel);
      expect(checkExports(root)).toEqual([]);

      const analysis = analyzePackageBarrel(root, '@arcward/hyphen', 'packages/hyphen');
      expect(analysis?.outOfOrder).toBe(false);

      expect(compareBiomeNatural('./a1/public.ts', './a01/public.ts')).toBeLessThan(0);
      expect(compareBiomeNatural('./Survival/public.ts', './survival/public.ts')).toBeLessThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
