import { availableParallelism, homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Empirically faster even unloaded (28.6 s vs 31.6 s with 2 workers) and eliminates 2-12x per-file
// workerd/esbuild/D1-lock contention and RAM spikes on loaded shared VMs (#5475).
export const DEFAULT_COLLECTOR_WORKERS = 1;

export function collectorMaxWorkers(
  rawEnv: string | undefined = process.env.ARCWARD_NODE_WORKERS,
  cores: number = Math.max(1, availableParallelism()),
): number {
  const raw = Number(rawEnv);
  const requested = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_COLLECTOR_WORKERS;
  return Math.max(1, Math.min(cores, DEFAULT_COLLECTOR_WORKERS, requested));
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
  cacheDir: join(root, 'vite/collector-isolated'),
  test: {
    fsModuleCache:
      ARCWARD_VITEST_FS_CACHE === '1' &&
      ARCWARD_EPHEMERAL_CACHE !== '1' &&
      !/^(true|1)$/i.test(CI ?? ''),
    fsModuleCachePath: join(root, 'vitest-fs/collector'),
    // Integration tests start the local Workers runtime; globalSetup provides a single per-run
    // temp root so `startTestWorker()` applies real Wrangler D1 migrations once lazily (#5184).
    // Bounding `maxWorkers` to 1 avoids concurrent workerd + esbuild + D1 template contention
    // under full workspace checks (#5379, #5389, #5475).
    globalSetup: ['./src/test/global-setup.ts'],
    pool: 'forks',
    maxWorkers: collectorMaxWorkers(),
    isolate: false,
    // Rule 9 10x ceilings: live workerd test <= 9 s -> 90 s; cold D1 migration + worker boot <= 12 s -> 120 s.
    testTimeout: 90_000,
    hookTimeout: 120_000,
  },
});
