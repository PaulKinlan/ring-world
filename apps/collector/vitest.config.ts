import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

const DEFAULT_COLLECTOR_WORKERS = 2;

function collectorMaxWorkers(): number {
  const cores = Math.max(1, availableParallelism());
  const raw = Number(process.env.ARCWARD_NODE_WORKERS);
  const requested = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : DEFAULT_COLLECTOR_WORKERS;
  return Math.max(1, Math.min(cores, DEFAULT_COLLECTOR_WORKERS, requested));
}

export default defineConfig({
  test: {
    // Integration tests start the local Workers runtime; globalSetup provides a single per-run
    // temp root so `startTestWorker()` applies real Wrangler D1 migrations once lazily (#5184).
    // Bounding `maxWorkers` avoids Wrangler/D1 template setup lock contention (#5379, #5389).
    globalSetup: ['./src/test/global-setup.ts'],
    pool: 'forks',
    maxWorkers: collectorMaxWorkers(),
    isolate: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
