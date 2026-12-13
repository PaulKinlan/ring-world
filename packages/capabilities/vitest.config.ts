import { availableParallelism, homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { defineConfig } from 'vitest/config';

type NodeProcessLike = {
  env?: Record<string, string | undefined>;
  getBuiltinModule?: (id: string) => { availableParallelism?: () => number } | undefined;
};

function resolveMaxWorkers(): number {
  const proc = (globalThis as { process?: NodeProcessLike }).process;
  const env = proc?.env ?? {};
  const cores = Math.max(1, proc?.getBuiltinModule?.('node:os')?.availableParallelism?.() ?? 4);
  const ciRaw = env.CI?.trim().toLowerCase() ?? '';
  const isCi = ciRaw.length > 0 && ciRaw !== '0' && ciRaw !== 'false';
  const raw = Number(env.ARCWARD_NODE_WORKERS);
  const requested = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : isCi ? 2 : 3;
  return Math.max(1, Math.min(cores, requested));
}

// Standalone config: no testkit dependency at this layer.
const { ARCWARD_CACHE_DIR, XDG_CACHE_HOME, ARCWARD_VITEST_FS_CACHE, ARCWARD_EPHEMERAL_CACHE, CI } =
  process.env;
const safe = (p?: string): p is string =>
  !!p &&
  isAbsolute(p) &&
  !/\p{Cc}/u.test(p) &&
  !p.split(/[\\/]/).includes('..') &&
  join(p, '..') !== join(p, '.');
const root = safe(ARCWARD_CACHE_DIR)
  ? ARCWARD_CACHE_DIR
  : join(safe(XDG_CACHE_HOME) ? XDG_CACHE_HOME : join(homedir(), '.cache'), 'arcward');
export default defineConfig({
  cacheDir: join(root, 'vite/capabilities-isolated'),
  test: {
    fsModuleCache:
      ARCWARD_VITEST_FS_CACHE === '1' &&
      ARCWARD_EPHEMERAL_CACHE !== '1' &&
      !/^(true|1)$/i.test(CI ?? ''),
    fsModuleCachePath: join(root, 'vitest-fs/capabilities'),
    pool: 'forks',
    maxWorkers: resolveMaxWorkers(),
  },
});
