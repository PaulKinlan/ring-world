import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ARCWARD_CACHE_DIR_ENV,
  ARCWARD_EPHEMERAL_CACHE_ENV,
  ARCWARD_VITEST_FS_CACHE_ENV,
  browserTest,
  findWorkspaceRoot,
  isGitWorktreeDir,
  nodeTest,
  parseOptionalBoolEnv,
  resolveArcwardCacheRoot,
  resolveVitestCacheConfig,
} from './index.ts';

const tempDirs: string[] = [];

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('resolveArcwardCacheRoot', () => {
  it('prefers ARCWARD_CACHE_DIR over XDG_CACHE_HOME over OS tmpdir fallback', () => {
    const fallback = resolve('/tmp/arcward-fallback-tmp');
    const explicit = resolve('/var/cache/custom-arcward');
    const xdg = resolve('/var/cache/xdg-home');

    expect(
      resolveArcwardCacheRoot(
        { [ARCWARD_CACHE_DIR_ENV]: `${explicit}/`, XDG_CACHE_HOME: xdg },
        fallback,
      ),
    ).toBe(explicit);

    expect(resolveArcwardCacheRoot({ XDG_CACHE_HOME: xdg }, fallback)).toBe(join(xdg, 'arcward'));
    expect(resolveArcwardCacheRoot({}, fallback)).toBe(join(fallback, 'arcward-cache'));

    const posixDefault = resolveArcwardCacheRoot({}, undefined, 'darwin');
    expect(posixDefault.startsWith('/tmp/arcward-cache-')).toBe(true);
    expect(resolveArcwardCacheRoot({}, undefined, 'win32')).toBe(join(tmpdir(), 'arcward-cache'));
  });

  it('rejects relative, traversal, control-char, and prototype-inherited env values', () => {
    const fallback = resolve('/tmp/arcward-fallback-tmp');
    const expectedFallback = join(fallback, 'arcward-cache');

    expect(resolveArcwardCacheRoot({ [ARCWARD_CACHE_DIR_ENV]: 'relative/cache' }, fallback)).toBe(
      expectedFallback,
    );
    expect(resolveArcwardCacheRoot({ [ARCWARD_CACHE_DIR_ENV]: '/tmp/../escape' }, fallback)).toBe(
      expectedFallback,
    );
    expect(resolveArcwardCacheRoot({ [ARCWARD_CACHE_DIR_ENV]: '/tmp/bad\npath' }, fallback)).toBe(
      expectedFallback,
    );
    expect(resolveArcwardCacheRoot({ XDG_CACHE_HOME: 'relative/xdg' }, fallback)).toBe(
      expectedFallback,
    );

    const inherited = Object.create({
      [ARCWARD_CACHE_DIR_ENV]: '/tmp/inherited-cache',
      XDG_CACHE_HOME: '/tmp/inherited-xdg',
    }) as Record<string, string | undefined>;
    expect(resolveArcwardCacheRoot(inherited, fallback)).toBe(expectedFallback);
  });
});

describe('worktree detection and Vitest cache relocation', () => {
  it('detects linked git worktrees (.git file) vs primary checkouts (.git directory)', () => {
    const primary = mkTmp('arcward-primary-');
    mkdirSync(join(primary, '.git'));
    mkdirSync(join(primary, 'packages', 'demo'), { recursive: true });
    expect(findWorkspaceRoot(join(primary, 'packages', 'demo'))).toBe(primary);
    expect(isGitWorktreeDir(primary)).toBe(false);

    const worktree = mkTmp('arcward-wt-');
    writeFileSync(join(worktree, '.git'), 'gitdir: /tmp/main/.git/worktrees/wt\n');
    mkdirSync(join(worktree, 'packages', 'demo'), { recursive: true });
    expect(findWorkspaceRoot(join(worktree, 'packages', 'demo'))).toBe(worktree);
    expect(isGitWorktreeDir(worktree)).toBe(true);
  });

  it('disables fsModuleCache by default in git worktrees and CI, while honoring explicit overrides', () => {
    const cacheRoot = resolve('/tmp/arcward-test-cache-root');
    const primary = mkTmp('arcward-primary-cfg-');
    mkdirSync(join(primary, '.git'));
    const primaryPkg = join(primary, 'packages', 'demo');
    mkdirSync(primaryPkg, { recursive: true });

    const worktree = mkTmp('arcward-wt-cfg-');
    writeFileSync(join(worktree, '.git'), 'gitdir: /tmp/main/.git/worktrees/wt\n');
    const wtPkg = join(worktree, 'packages', 'demo');
    mkdirSync(wtPkg, { recursive: true });

    const localPrimary = resolveVitestCacheConfig({
      cwd: primaryPkg,
      env: { [ARCWARD_CACHE_DIR_ENV]: cacheRoot },
      variant: 'isolated',
    });
    expect(localPrimary.isWorktree).toBe(false);
    expect(localPrimary.isCi).toBe(false);
    expect(localPrimary.fsModuleCache).toBe(true);
    expect(localPrimary.cacheDir.startsWith(join(cacheRoot, 'vite'))).toBe(true);
    expect(localPrimary.fsModuleCachePath.startsWith(join(cacheRoot, 'vitest'))).toBe(true);
    expect(localPrimary.cacheDir).not.toContain('node_modules');
    expect(localPrimary.fsModuleCachePath).not.toContain('node_modules');

    const localWorktree = resolveVitestCacheConfig({
      cwd: wtPkg,
      env: { [ARCWARD_CACHE_DIR_ENV]: cacheRoot },
      variant: 'isolated',
    });
    expect(localWorktree.isWorktree).toBe(true);
    expect(localWorktree.fsModuleCache).toBe(false);
    expect(localWorktree.cacheDir).not.toBe(localPrimary.cacheDir);
    expect(localWorktree.fsModuleCachePath).not.toBe(localPrimary.fsModuleCachePath);

    // Explicit opt-in in a worktree still stays outside node_modules.
    const optedInWorktree = resolveVitestCacheConfig({
      cwd: wtPkg,
      env: { [ARCWARD_CACHE_DIR_ENV]: cacheRoot, [ARCWARD_VITEST_FS_CACHE_ENV]: '1' },
      variant: 'isolated',
    });
    expect(optedInWorktree.fsModuleCache).toBe(true);
    expect(optedInWorktree.fsModuleCachePath).not.toContain('node_modules');

    // CI disables fsModuleCache by default and explicit 0 disables in primary checkout.
    const ciCfg = resolveVitestCacheConfig({
      cwd: primaryPkg,
      env: { [ARCWARD_CACHE_DIR_ENV]: cacheRoot, CI: 'true' },
    });
    expect(ciCfg.isCi).toBe(true);
    expect(ciCfg.fsModuleCache).toBe(false);

    const forceOff = resolveVitestCacheConfig({
      cwd: primaryPkg,
      env: { [ARCWARD_CACHE_DIR_ENV]: cacheRoot, [ARCWARD_VITEST_FS_CACHE_ENV]: '0' },
    });
    expect(forceOff.fsModuleCache).toBe(false);

    // ARCWARD_EPHEMERAL_CACHE=1 forces fsModuleCache=false even with ARCWARD_VITEST_FS_CACHE=1.
    const ephemeralCfg = resolveVitestCacheConfig({
      cwd: primaryPkg,
      env: {
        [ARCWARD_CACHE_DIR_ENV]: cacheRoot,
        [ARCWARD_EPHEMERAL_CACHE_ENV]: '1',
        [ARCWARD_VITEST_FS_CACHE_ENV]: '1',
      },
    });
    expect(ephemeralCfg.fsModuleCache).toBe(false);
    expect(ephemeralCfg.fsModuleCachePath).not.toContain('node_modules');
  });

  it('wires external cacheDir and fsModuleCachePath into both nodeTest() and browserTest()', () => {
    const nodeCfg = nodeTest();
    expect(nodeCfg.cacheDir).toBeTruthy();
    expect(nodeCfg.cacheDir).not.toContain('node_modules');
    expect(nodeCfg.test?.fsModuleCachePath).toBeTruthy();
    expect(nodeCfg.test?.fsModuleCachePath).not.toContain('node_modules');
    expect(typeof nodeCfg.test?.fsModuleCache).toBe('boolean');

    const isolated = browserTest();
    const copy = browserTest({ isolated: false });
    expect(isolated.cacheDir).not.toBe(copy.cacheDir);
    expect(isolated.server?.fs?.allow).toContain(isolated.cacheDir);
    expect(copy.server?.fs?.allow).toContain(copy.cacheDir);
  });

  it('parses boolean override flags cleanly', () => {
    expect(parseOptionalBoolEnv('1')).toBe(true);
    expect(parseOptionalBoolEnv('TRUE')).toBe(true);
    expect(parseOptionalBoolEnv('yes')).toBe(true);
    expect(parseOptionalBoolEnv('0')).toBe(false);
    expect(parseOptionalBoolEnv('false')).toBe(false);
    expect(parseOptionalBoolEnv('off')).toBe(false);
    expect(parseOptionalBoolEnv('maybe')).toBeUndefined();
    expect(parseOptionalBoolEnv(undefined)).toBeUndefined();
  });
});
