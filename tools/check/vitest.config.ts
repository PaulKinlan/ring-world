import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

function resolveMaxWorkers(): number {
  const cores = Math.max(1, availableParallelism());
  const raw = Number(process.env.ARCWARD_NODE_WORKERS);
  const requested = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : 2;
  return Math.max(1, Math.min(cores, requested));
}

export default defineConfig({
  test: {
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
