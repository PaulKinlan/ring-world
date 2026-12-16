import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildDependencyInventory, formatInventoryText } from './dependency-inventory.ts';
import { analyzeLockGraph, simulateGroupRemoval } from './dependency-inventory-lock.ts';

const tempRoots: string[] = [];

function makeFixtureRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dep-inventory-'));
  tempRoots.push(dir);
  return dir;
}

function writeJson(path: string, data: unknown): void {
  mkdirSync(resolve(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(data, null, 2));
}

function writeLock(root: string, lockYaml: string): void {
  writeFileSync(join(root, 'pnpm-lock.yaml'), lockYaml.trimStart());
}

function createPnpmPkg(
  root: string,
  pnpmDir: string,
  pkgPath: string,
  files: Record<string, string>,
): void {
  const pkgRoot = join(root, 'node_modules', '.pnpm', pnpmDir, 'node_modules', pkgPath);
  mkdirSync(pkgRoot, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const target = join(pkgRoot, rel);
    mkdirSync(resolve(target, '..'), { recursive: true });
    writeFileSync(target, content);
  }
}

function linkRootPkg(root: string, depName: string, pnpmDir: string, targetPkg = depName): void {
  const linkPath = join(root, 'node_modules', depName);
  mkdirSync(resolve(linkPath, '..'), { recursive: true });
  const target = join(root, 'node_modules', '.pnpm', pnpmDir, 'node_modules', targetPkg);
  symlinkSync(target, linkPath, 'dir');
}

function linkInnerDep(
  root: string,
  parentPnpmDir: string,
  depName: string,
  childPnpmDir: string,
  targetPkg = depName,
): void {
  const linkPath = join(root, 'node_modules', '.pnpm', parentPnpmDir, 'node_modules', depName);
  mkdirSync(resolve(linkPath, '..'), { recursive: true });
  const target = join(root, 'node_modules', '.pnpm', childPnpmDir, 'node_modules', targetPkg);
  symlinkSync(target, linkPath, 'dir');
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('dependency-inventory', () => {
  it('handles diamond deps, aliases, optional binaries, two peer variants, unresolved edges, and ignores fixtures', () => {
    const root = makeFixtureRoot();
    writeJson(join(root, 'package.json'), {
      name: 'fixture-root',
      devDependencies: {
        'root-a': '1.0.0',
        'root-b': '1.0.0',
        'alias-tool': 'npm:real-tool@1.0.0',
        'tool-p1': '1.0.0',
        'tool-p2': '1.0.0',
      },
    });
    writeJson(join(root, 'packages/core/package.json'), { name: '@arcward/core' });
    // Nested fixture must NOT be counted as a workspace package.
    writeJson(join(root, 'tools/check/fixtures/bad/package.json'), { name: 'bad-fixture' });

    writeLock(
      root,
      `
lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      alias-tool:
        specifier: npm:real-tool@1.0.0
        version: npm:real-tool@1.0.0
      root-a:
        specifier: 1.0.0
        version: 1.0.0
      root-b:
        specifier: 1.0.0
        version: 1.0.0
      tool-p1:
        specifier: 1.0.0
        version: 1.0.0
      tool-p2:
        specifier: 1.0.0
        version: 1.0.0
  packages/core: {}
packages:
  'real-tool@1.0.0': {}
  'root-a@1.0.0': {}
  'root-b@1.0.0': {}
  'mid-only-a@1.0.0': {}
  'mid-shared@1.0.0': {}
  'leaf-diamond@1.0.0': {}
  'bin-darwin@1.0.0': {}
  'bin-linux@1.0.0': {}
  'tool-p1@1.0.0': {}
  'tool-p2@1.0.0': {}
  'core@1.0.0': {}
  'core@2.0.0': {}
  'plugin@1.0.0': {}
snapshots:
  'real-tool@1.0.0':
    optionalDependencies:
      'bin-darwin': 1.0.0
      'bin-linux': 1.0.0
  'bin-darwin@1.0.0':
    optional: true
  'bin-linux@1.0.0':
    optional: true
  'root-a@1.0.0':
    dependencies:
      'mid-only-a': 1.0.0
      'mid-shared': 1.0.0
  'root-b@1.0.0':
    dependencies:
      'mid-shared': 1.0.0
      'missing-dep': 9.9.9
  'mid-only-a@1.0.0':
    dependencies:
      'leaf-diamond': 1.0.0
  'mid-shared@1.0.0':
    dependencies:
      'leaf-diamond': 1.0.0
  'leaf-diamond@1.0.0': {}
  'tool-p1@1.0.0':
    dependencies:
      plugin: '1.0.0(core@1.0.0)'
      core: 1.0.0
  'tool-p2@1.0.0':
    dependencies:
      'aliased-plugin': 'plugin@1.0.0(core@2.0.0)'
      core: 2.0.0
  'core@1.0.0': {}
  'core@2.0.0': {}
  'plugin@1.0.0(core@1.0.0)': {}
  'plugin@1.0.0(core@2.0.0)': {}
`,
    );

    createPnpmPkg(root, 'real-tool@1.0.0', 'real-tool', { 'index.js': 'a'.repeat(100) });
    createPnpmPkg(root, 'bin-darwin@1.0.0', 'bin-darwin', { 'bin.node': 'b'.repeat(500) });
    // bin-linux@1.0.0 is intentionally NOT materialized on disk (foreign platform optional)
    createPnpmPkg(root, 'root-a@1.0.0', 'root-a', { 'index.js': 'x'.repeat(40) });
    createPnpmPkg(root, 'root-b@1.0.0', 'root-b', { 'index.js': 'y'.repeat(40) });
    createPnpmPkg(root, 'mid-only-a@1.0.0', 'mid-only-a', { 'index.js': 'm'.repeat(200) });
    createPnpmPkg(root, 'mid-shared@1.0.0', 'mid-shared', { 'index.js': 's'.repeat(300) });
    createPnpmPkg(root, 'leaf-diamond@1.0.0', 'leaf-diamond', { 'index.js': 'l'.repeat(400) });
    createPnpmPkg(root, 'tool-p1@1.0.0', 'tool-p1', { 'index.js': '1'.repeat(20) });
    createPnpmPkg(root, 'tool-p2@1.0.0', 'tool-p2', { 'index.js': '2'.repeat(20) });
    createPnpmPkg(root, 'core@1.0.0', 'core', { 'index.js': 'c'.repeat(50) });
    createPnpmPkg(root, 'core@2.0.0', 'core', { 'index.js': 'd'.repeat(60) });
    createPnpmPkg(root, 'plugin@1.0.0_core@1.0.0', 'plugin', { 'index.js': 'p'.repeat(150) });
    createPnpmPkg(root, 'plugin@1.0.0_core@2.0.0', 'plugin', { 'index.js': 'q'.repeat(250) });

    linkRootPkg(root, 'alias-tool', 'real-tool@1.0.0', 'real-tool');
    linkRootPkg(root, 'root-a', 'root-a@1.0.0');
    linkRootPkg(root, 'root-b', 'root-b@1.0.0');
    linkRootPkg(root, 'tool-p1', 'tool-p1@1.0.0');
    linkRootPkg(root, 'tool-p2', 'tool-p2@1.0.0');

    linkInnerDep(root, 'real-tool@1.0.0', 'bin-darwin', 'bin-darwin@1.0.0');
    linkInnerDep(root, 'root-a@1.0.0', 'mid-only-a', 'mid-only-a@1.0.0');
    linkInnerDep(root, 'root-a@1.0.0', 'mid-shared', 'mid-shared@1.0.0');
    linkInnerDep(root, 'root-b@1.0.0', 'mid-shared', 'mid-shared@1.0.0');
    linkInnerDep(root, 'mid-only-a@1.0.0', 'leaf-diamond', 'leaf-diamond@1.0.0');
    linkInnerDep(root, 'mid-shared@1.0.0', 'leaf-diamond', 'leaf-diamond@1.0.0');
    linkInnerDep(root, 'tool-p1@1.0.0', 'plugin', 'plugin@1.0.0_core@1.0.0');
    linkInnerDep(root, 'tool-p1@1.0.0', 'core', 'core@1.0.0');
    linkInnerDep(root, 'tool-p2@1.0.0', 'aliased-plugin', 'plugin@1.0.0_core@2.0.0', 'plugin');
    linkInnerDep(root, 'tool-p2@1.0.0', 'core', 'core@2.0.0');

    const report = buildDependencyInventory(root);
    // Only @arcward/core counts as workspace package (not nested fixture)
    expect(report.workspacePackageCount).toBe(1);
    expect(report.lockGraph.snapshotCount).toBe(14);
    expect(report.lockGraph.optionalSnapshotCount).toBe(2);
    // Unresolved edge missing-dep@9.9.9 is surfaced cleanly
    expect(report.lockGraph.unresolvedEdges).toEqual([
      {
        source: 'root-b@1.0.0',
        dependency: 'missing-dep',
        rawRef: '9.9.9',
        expectedKey: 'missing-dep@9.9.9',
        section: 'dependencies',
      },
    ]);

    // Portable lock count includes both optional platform binaries, host disk maps 13 (skips missing bin-linux)
    expect(report.hostDisk.mappedSnapshotCount).toBe(13);
    expect(report.hostDisk.unmappedOptionalCount).toBe(1);
    expect(report.hostDisk.unmappedNonOptionalKeys).toEqual([]);

    const rootA = report.rootOwners.find((r) => r.rootId === 'root-a');
    const rootB = report.rootOwners.find((r) => r.rootId === 'root-b');
    expect(rootA?.totalSnapshots).toBe(4);
    expect(rootA?.exclusiveSnapshots).toBe(2); // root-a + mid-only-a
    expect(rootA?.sharedSnapshots).toBe(2); // mid-shared + leaf-diamond
    expect(rootA?.exclusiveDisk.logicalBytes).toBe(240);
    expect(rootB?.exclusiveSnapshots).toBe(1); // root-b only; shared diamond stays retained

    const p1 = report.rootOwners.find((r) => r.rootId === 'tool-p1');
    const p2 = report.rootOwners.find((r) => r.rootId === 'tool-p2');
    expect(p1?.exclusiveDisk.logicalBytes).toBe(220); // 20 + 50 + 150
    expect(p2?.exclusiveDisk.logicalBytes).toBe(330); // 20 + 60 + 250

    const graph = analyzeLockGraph(root);
    const dropBoth = simulateGroupRemoval(graph, ['root-a', 'root-b']);
    expect(dropBoth.removedSnapshots).toEqual([
      'leaf-diamond@1.0.0',
      'mid-only-a@1.0.0',
      'mid-shared@1.0.0',
      'root-a@1.0.0',
      'root-b@1.0.0',
    ]);
  });

  it('deduplicates hardlinks/symlinks, distinguishes logical vs reclaimable bytes, and detects bundled ws (#5347)', () => {
    const root = makeFixtureRoot();
    writeJson(join(root, 'package.json'), {
      name: 'hardlink-fixture',
      devDependencies: {
        bundler: '1.0.0',
        ws: '8.23.0',
        ext: '1.0.0',
      },
    });
    writeLock(
      root,
      `
lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      bundler:
        specifier: 1.0.0
        version: 1.0.0
      ext:
        specifier: 1.0.0
        version: 1.0.0
      ws:
        specifier: 8.23.0
        version: 8.23.0
packages:
  'bundler@1.0.0': {}
  'ext@1.0.0': {}
  'ws@8.23.0': {}
snapshots:
  'bundler@1.0.0': {}
  'ext@1.0.0': {}
  'ws@8.23.0': {}
`,
    );

    const payload = `// ${'x'.repeat(4000)}\nconst msg = 'Invalid WebSocket frame';\n`;
    createPnpmPkg(root, 'bundler@1.0.0', 'bundler', { 'dist/cli.js': payload });
    const srcFile = join(root, 'node_modules/.pnpm/bundler@1.0.0/node_modules/bundler/dist/cli.js');
    // Internal hardlink inside the same package (nlink === 2, both inside set -> reclaimable once)
    linkSync(
      srcFile,
      join(root, 'node_modules/.pnpm/bundler@1.0.0/node_modules/bundler/dist/cli-hardlink.js'),
    );
    // Symlink inside package -> 0 extra payload bytes
    symlinkSync(
      srcFile,
      join(root, 'node_modules/.pnpm/bundler@1.0.0/node_modules/bundler/dist/cli-symlink.js'),
    );

    // Externally hardlinked package (nlink === 2, external store link outside .pnpm -> NOT immediately reclaimable)
    createPnpmPkg(root, 'ext@1.0.0', 'ext', { 'bin.dat': 'z'.repeat(2048) });
    mkdirSync(join(root, '.external-store'), { recursive: true });
    linkSync(
      join(root, 'node_modules/.pnpm/ext@1.0.0/node_modules/ext/bin.dat'),
      join(root, '.external-store/ext-bin.dat'),
    );

    // Patched standalone ws@8.23.0 must NOT be flagged as an unpatched bundled copy
    createPnpmPkg(root, 'ws@8.23.0', 'ws', {
      'lib/websocket.js':
        "const err = 'Invalid WebSocket frame'; const fix = 'maxPendingAutoPongs';",
    });

    linkRootPkg(root, 'bundler', 'bundler@1.0.0');
    linkRootPkg(root, 'ext', 'ext@1.0.0');
    linkRootPkg(root, 'ws', 'ws@8.23.0');

    const report = buildDependencyInventory(root);
    const bundler = report.rootOwners.find((r) => r.rootId === 'bundler');
    const ext = report.rootOwners.find((r) => r.rootId === 'ext');

    expect(bundler?.exclusiveDisk.files).toBe(1); // shared inode counted ONCE
    expect(bundler?.exclusiveDisk.symlinks).toBe(1);
    expect(bundler?.exclusiveDisk.logicalBytes).toBe(Buffer.byteLength(payload));
    expect(bundler?.exclusiveDisk.reclaimableHostBytes).toBeGreaterThan(0);
    expect(bundler?.exclusiveDisk.hardlinkedSharedBytes).toBe(0);

    expect(ext?.exclusiveDisk.logicalBytes).toBe(2048);
    expect(ext?.exclusiveDisk.reclaimableHostBytes).toBe(0); // external hardlink remains
    expect(ext?.exclusiveDisk.hardlinkedSharedBytes).toBeGreaterThan(0);

    expect(report.bundledInBinary.standaloneWsPatched).toBe(true);
    expect(report.bundledInBinary.unpatchedCount).toBe(1);
    expect(report.bundledInBinary.hits[0]).toMatchObject({
      snapshotKey: 'bundler@1.0.0',
      bundledPackage: 'ws',
      patched: false,
      advisory: 'GHSA-37g9-w4hg-h9qr',
      issueRef: '#5347',
    });

    const text = formatInventoryText(report);
    expect(text).toContain('Bundled ws (#5347 / GHSA-37g9-w4hg-h9qr)');
  });

  it('follows only linked global store snapshots, including transitive ws', () => {
    const root = makeFixtureRoot();
    const modules = join(root, 'node_modules');
    mkdirSync(join(modules, '.pnpm'), { recursive: true });
    writeJson(join(root, 'package.json'), { devDependencies: { '@scope/client': '1.0.0' } });
    writeLock(
      root,
      `
lockfileVersion: '9.0'
importers:
  .:
    devDependencies:
      '@scope/client':
        specifier: 1.0.0
        version: 1.0.0
packages:
  '@scope/client@1.0.0': {}
  'ws@8.23.0': {}
snapshots:
  '@scope/client@1.0.0':
    dependencies:
      ws: 8.23.0
  'ws@8.23.0': {}
`,
    );
    const store = join(root, 'store');
    writeFileSync(
      join(modules, '.modules.yaml'),
      `storeDir: ${store}\nvirtualStoreDir: ../store/links\n`,
    );
    const client = join(store, 'links/@scope/client/1.0.0/hash/node_modules');
    const ws = join(store, 'links/@/ws/8.23.0/hash/node_modules/ws');
    mkdirSync(join(client, '@scope/client'), { recursive: true });
    mkdirSync(join(modules, '@scope'));
    symlinkSync(join(client, '@scope/client'), join(modules, '@scope/client'), 'dir');
    mkdirSync(ws, { recursive: true });
    symlinkSync(ws, join(client, 'ws'), 'dir');
    writeFileSync(join(ws, 'index.js'), 'maxPendingAutoPongs');
    writeJson(join(store, 'links/@/other/1/hash/node_modules/other/package.json'), {});

    const report = buildDependencyInventory(root);
    expect(report.bundledInBinary.standaloneWsPatched).toBe(true);
    expect(report.hostDisk.presentSnapshotCount).toBe(2);
    expect(report.hostDisk.totalActiveStore.files).toBe(1);
    expect(report.hostDisk.staleStoreDirCount).toBe(0);
  });

  it('throws actionable errors when lockfile or node_modules install is missing', () => {
    const empty = makeFixtureRoot();
    expect(() => buildDependencyInventory(empty)).toThrow(/pnpm install --frozen-lockfile/);

    writeLock(empty, "lockfileVersion: '9.0'\nimporters:\n  .: {}\npackages: {}\nsnapshots: {}\n");
    expect(() => buildDependencyInventory(empty)).toThrow(/pnpm install --frozen-lockfile/);
  });

  it('verifies negative @vitest/browser invariant and clean lock graph on live repo', () => {
    const repoRoot = resolve(import.meta.dirname, '../../..');
    const report = buildDependencyInventory(repoRoot);
    expect(report.lockGraph.unresolvedEdgeCount).toBe(0);
    expect(report.workspacePackageCount).toBe(29);
    const vitestBrowser = report.candidates.find((c) => c.id === 'single:@vitest/browser');
    expect(vitestBrowser).toBeDefined();
    expect(vitestBrowser?.estimatedRemovableSnapshots).toBe(0);
    expect(vitestBrowser?.removableDisk.logicalBytes).toBe(0);
    expect(vitestBrowser?.blockedBy).toContain('@vitest/browser-playwright');
    expect(report.bundledInBinary.standaloneWsPatched).toBe(true);
  });
});
