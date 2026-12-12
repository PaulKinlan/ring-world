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
    include: ['src/**/*.test.ts'],
    pool: 'forks',
    maxWorkers: resolveMaxWorkers(),
    // Under concurrent 2-core CI (`pnpm check`), SQLite temp-dir fixture setup and Vitest
    // worker startup can exceed Vitest's default 5 s / 10 s bounds (#626).
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
