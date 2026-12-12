import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

function resolveMaxWorkers(): number {
  const cores = Math.max(1, availableParallelism());
  const ciRaw = process.env.CI?.trim().toLowerCase() ?? '';
  const isCi = ciRaw.length > 0 && ciRaw !== '0' && ciRaw !== 'false';
  const raw = Number(process.env.ARCWARD_NODE_WORKERS);
  const requested = Number.isFinite(raw) && raw >= 1 ? Math.floor(raw) : isCi ? 2 : 3;
  return Math.max(1, Math.min(cores, requested));
}

export default defineConfig({
  test: {
    pool: 'forks',
    maxWorkers: resolveMaxWorkers(),
    // Real budget: <= 3_000 ms for bench Node tests and Vite dev-server hooks; fail only at 10x
    // under shared-VM CPU/disk contention (AGENTS.md rule 9, #5357). Heavier tests (prebundled
    // runner build, visual browser suite) pass explicit per-test timeouts that override this.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
