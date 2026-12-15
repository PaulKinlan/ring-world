import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runRatchets } from './index.ts';

function check(rootFields: object, memberFields: object): string[] {
  const root = mkdtempSync(join(tmpdir(), 'dependency-budget-'));
  const manifest = (dir: string, fields: object) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify(fields));
  };
  try {
    manifest('.', rootFields);
    manifest('apps/web', { name: '@arcward/web', ...memberFields });
    manifest('packages/core', { name: '@arcward/core' });
    manifest('tools/check/fixtures/bad', { dependencies: { unused: '1' } });
    return runRatchets(root, { skipBundleBudget: true });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

it('accepts local references, fewer root tools and ignores nested fixtures', () => {
  expect(
    check(
      { devDependencies: { vitest: '5.1.1' } },
      { dependencies: { '@arcward/core': 'workspace:*' } },
    ),
  ).toEqual([]);
});

it('guards both root and members even before the web build', () => {
  const errors = check(
    {
      dependencies: { vitest: '5.1.1' },
      devDependencies: { replacement: '1', vite: 'npm:other@1' },
    },
    {
      dependencies: { '@arcward/core': 'npm:other@1', '@arcward/ghost': 'workspace:*' },
      optionalDependencies: { leftpad: '1' },
      peerDependencies: { peer: '*' },
      devDependencies: { vite: '8.3.8' },
    },
  );
  expect(errors).toHaveLength(8);
  for (const key of [
    'package.json dependencies.vitest',
    'package.json devDependencies.replacement',
    'package.json devDependencies.vite',
    'apps/web/package.json dependencies.@arcward/core',
    'apps/web/package.json dependencies.@arcward/ghost',
    'apps/web/package.json optionalDependencies.leftpad',
    'apps/web/package.json peerDependencies.peer',
    'apps/web/package.json devDependencies.vite',
  ]) {
    expect(errors.some((e) => e.includes(key))).toBe(true);
  }
});
