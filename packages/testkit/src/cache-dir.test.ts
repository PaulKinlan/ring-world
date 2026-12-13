import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveArcwardCacheRoot, resolveVitestCacheConfig } from './cache-dir.ts';

const env = { ARCWARD_CACHE_DIR: join(tmpdir(), 'host'), XDG_CACHE_HOME: tmpdir() };

describe('host test caches', () => {
  it('prefers an absolute override, then XDG, then home', () => {
    expect(resolveArcwardCacheRoot(env)).toBe(env.ARCWARD_CACHE_DIR);
    for (const value of ['relative', `${tmpdir()}/../bad`, `${tmpdir()}/bad\n`, `${tmpdir()}/\0`]) {
      expect(resolveArcwardCacheRoot({ ...env, ARCWARD_CACHE_DIR: value })).toBe(
        join(tmpdir(), 'arcward'),
      );
    }
    expect(resolveArcwardCacheRoot({ XDG_CACHE_HOME: '../bad' })).toBe(
      join(homedir(), '.cache/arcward'),
    );
  });
  it('shares module transforms but separates Vite isolation modes', () => {
    const options = { env, pkgKey: 'sim' };
    expect(resolveVitestCacheConfig(options)).toEqual({
      fsModuleCache: true,
      fsModuleCachePath: join(env.ARCWARD_CACHE_DIR, 'vitest-fs/sim'),
      viteCacheDir: join(env.ARCWARD_CACHE_DIR, 'vite/sim-isolated'),
    });
    expect(resolveVitestCacheConfig({ ...options, isolated: false }).viteCacheDir).toBe(
      join(env.ARCWARD_CACHE_DIR, 'vite/sim-copy'),
    );
    expect(() => resolveVitestCacheConfig({ ...options, pkgKey: '../escape' })).toThrow();
  });
  it.each([{ CI: 'true' }, { ARCWARD_EPHEMERAL_CACHE: '1' }, { ARCWARD_VITEST_FS_CACHE: '0' }])(
    'disables transforms for %j',
    (flags) => {
      const config = resolveVitestCacheConfig({ pkgKey: 'web', env: flags });
      expect(config.fsModuleCache).toBe(false);
      expect(config.fsModuleCachePath).toBeUndefined();
    },
  );
});
