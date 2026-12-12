import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';

const DEFAULT_NODE_WORKERS = 3;
const CI_NODE_WORKERS = 2;

function resolveNodeMaxWorkers(): number {
  const ciRaw = (process.env.CI ?? '').trim().toLowerCase();
  const isCi = Boolean(ciRaw && ciRaw !== '0' && ciRaw !== 'false');
  const fallback = isCi ? CI_NODE_WORKERS : DEFAULT_NODE_WORKERS;
  const raw = (process.env.ARCWARD_NODE_WORKERS ?? '').trim();
  const cores = Math.max(1, availableParallelism());
  if (!raw || !/^[1-9]\d*$/.test(raw)) {
    return Math.min(cores, fallback);
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    return Math.min(cores, fallback);
  }
  return Math.min(cores, parsed);
}

export default defineConfig({
  test: {
    pool: 'forks',
    maxWorkers: resolveNodeMaxWorkers(),
    isolate: false,
  },
});
