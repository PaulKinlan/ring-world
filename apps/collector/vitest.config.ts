import { availableParallelism } from 'node:os';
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

export default defineConfig({
  test: {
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
