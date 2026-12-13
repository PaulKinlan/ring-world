import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';
import { cacheRoot } from './src/cache-cleanup.ts';

function resolveMaxWorkers(): number {
  const cores = Math.max(1, availableParallelism());
  const raw = Number(process.env.ARCWARD_NODE_WORKERS);
  const requested = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 2;
  return Math.max(1, Math.min(cores, requested));
}

const root = cacheRoot();
export default defineConfig({
  cacheDir: join(root, 'vite/tool-check-isolated'),
  test: {
    fsModuleCache:
      process.env.ARCWARD_VITEST_FS_CACHE === '1' &&
      process.env.ARCWARD_EPHEMERAL_CACHE !== '1' &&
      !/^(true|1)$/i.test(process.env.CI ?? ''),
    fsModuleCachePath: join(root, 'vitest-fs/tool-check'),
    include: ['src/**/*.test.ts'],
    // Full-repo integration checks (`ui-hygiene`, `test-hygiene`, `wgsl`, `pr-quality-guards`)
    // scan ~2,000 workspace files; bounding worker concurrency + 60 s timeout prevents CPU/disk
    // starvation under parallel `pnpm check` runs.
    testTimeout: 60_000,
    pool: 'forks',
    maxWorkers: resolveMaxWorkers(),
    isolate: false,
  },
});
