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

export default defineConfig({
  test: {
    pool: 'forks',
    maxWorkers: resolveMaxWorkers(),
  },
});
