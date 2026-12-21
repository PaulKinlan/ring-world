import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { runRatchets } from './index.ts';

function check(rootFields: object, memberFields: object, coreFields: object = {}): string[] {
  const root = mkdtempSync(join(tmpdir(), 'dependency-budget-'));
  const manifest = (dir: string, fields: object) => {
    mkdirSync(join(root, dir), { recursive: true });
    writeFileSync(join(root, dir, 'package.json'), JSON.stringify(fields));
  };
  try {
    manifest('.', rootFields);
    manifest('apps/web', { name: '@arcward/web', ...memberFields });
    manifest('packages/core', { name: '@arcward/core', ...coreFields });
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

it('allows only exact 0.32.0 QuickJS pins in apps/web dependencies (#7217)', () => {
  expect(
    check(
      { devDependencies: { vitest: '5.1.1' } },
      {
        dependencies: {
          '@arcward/core': 'workspace:*',
          '@jitl/quickjs-wasmfile-release-sync': '0.32.0',
          'quickjs-emscripten-core': '0.32.0',
        },
      },
    ),
  ).toEqual([]);

  const badVersions = check(
    {},
    {
      dependencies: {
        '@jitl/quickjs-wasmfile-release-sync': '^0.32.0',
        'quickjs-emscripten-core': '0.32.1',
        '@jitl/quickjs-wasmfile-debug-sync': '0.32.0',
        '@jitl/quickjs-ffi-types': '0.32.0',
      },
    },
  );
  expect(badVersions).toHaveLength(4);
  for (const key of [
    'apps/web/package.json dependencies.@jitl/quickjs-wasmfile-release-sync',
    'apps/web/package.json dependencies.quickjs-emscripten-core',
    'apps/web/package.json dependencies.@jitl/quickjs-wasmfile-debug-sync',
    'apps/web/package.json dependencies.@jitl/quickjs-ffi-types',
  ]) {
    expect(badVersions.some((e) => e.includes(key))).toBe(true);
  }

  const wrongLocations = check(
    {
      dependencies: { 'quickjs-emscripten-core': '0.32.0' },
      devDependencies: { '@jitl/quickjs-wasmfile-release-sync': '0.32.0' },
    },
    {
      devDependencies: { '@jitl/quickjs-wasmfile-release-sync': '0.32.0' },
      optionalDependencies: { 'quickjs-emscripten-core': '0.32.0' },
      peerDependencies: { 'quickjs-emscripten-core': '0.32.0' },
    },
    {
      dependencies: {
        '@jitl/quickjs-wasmfile-release-sync': '0.32.0',
        'quickjs-emscripten-core': '0.32.0',
      },
    },
  );
  expect(wrongLocations).toHaveLength(7);
  for (const key of [
    'package.json dependencies.quickjs-emscripten-core',
    'package.json devDependencies.@jitl/quickjs-wasmfile-release-sync',
    'apps/web/package.json devDependencies.@jitl/quickjs-wasmfile-release-sync',
    'apps/web/package.json optionalDependencies.quickjs-emscripten-core',
    'apps/web/package.json peerDependencies.quickjs-emscripten-core',
    'packages/core/package.json dependencies.@jitl/quickjs-wasmfile-release-sync',
    'packages/core/package.json dependencies.quickjs-emscripten-core',
  ]) {
    expect(wrongLocations.some((e) => e.includes(key))).toBe(true);
  }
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
