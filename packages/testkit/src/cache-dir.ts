import { accessSync, constants, existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { isCiEnv } from './browser-slots.ts';

export const ARCWARD_CACHE_DIR_ENV = 'ARCWARD_CACHE_DIR';
export const ARCWARD_EPHEMERAL_CACHE_ENV = 'ARCWARD_EPHEMERAL_CACHE';
export const ARCWARD_VITEST_FS_CACHE_ENV = 'ARCWARD_VITEST_FS_CACHE';

function valid(path: string | undefined): path is string {
  return (
    !!path &&
    isAbsolute(path) &&
    !/\p{Cc}/u.test(path) &&
    !path.split(/[\\/]/).includes('..') &&
    resolve(path) !== dirname(resolve(path))
  );
}

// Keep in sync with the standalone tool-check resolver (no cross-package imports).
export function resolveArcwardCacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  const override = env[ARCWARD_CACHE_DIR_ENV];
  if (valid(override)) return resolve(override);
  if (valid(env.XDG_CACHE_HOME)) return join(env.XDG_CACHE_HOME, 'arcward');
  try {
    const home = homedir();
    if (valid(home)) {
      const root = join(home, '.cache', 'arcward');
      let parent = root;
      while (parent !== home && !existsSync(parent)) parent = dirname(parent);
      accessSync(parent, constants.W_OK | constants.X_OK);
      return root;
    }
  } catch {
    /* No writable home on this host. */
  }
  return join(tmpdir(), `arcward-cache-${process.getuid?.() ?? 'user'}`);
}

export function resolveVitestCacheConfig({
  pkgKey,
  isolated = true,
  explicitViteCacheDir,
  env = process.env,
}: {
  pkgKey: string;
  isolated?: boolean;
  explicitViteCacheDir?: string;
  env?: NodeJS.ProcessEnv;
}): { fsModuleCache: boolean; fsModuleCachePath?: string; viteCacheDir: string } {
  if (!/^[\w-][\w.-]*$/.test(pkgKey)) throw new Error('Invalid package cache key');
  const root = resolveArcwardCacheRoot(env);
  const fsModuleCache =
    env[ARCWARD_EPHEMERAL_CACHE_ENV] !== '1' &&
    env[ARCWARD_VITEST_FS_CACHE_ENV] !== '0' &&
    !isCiEnv(env);
  const explicit = typeof explicitViteCacheDir === 'string' && explicitViteCacheDir.trim();
  return {
    fsModuleCache,
    ...(fsModuleCache ? { fsModuleCachePath: join(root, 'vitest-fs', pkgKey) } : {}),
    viteCacheDir: explicit || join(root, 'vite', `${pkgKey}-${isolated ? 'isolated' : 'copy'}`),
  };
}
