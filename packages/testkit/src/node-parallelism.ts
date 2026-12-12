// Bounded Vitest Node-worker parallelism for `@arcward/testkit` (#5379, #5389).
//
// Keeps Node test suites on the default `forks` pool while capping per-package workers so
// parallel `pnpm check` / multi-worktree runs never multiply into cores × packages Node forks.
import { availableParallelism } from 'node:os';
import { ownEnvString } from './browser-parallelism.ts';
import { isCiEnv } from './browser-slots.ts';

/** Default max Node workers per Vitest package on desktop hosts. */
export const DEFAULT_NODE_MAX_WORKERS = 3;

/** Default max Node workers per Vitest package in CI (`CI=true`). */
export const CI_NODE_MAX_WORKERS = 2;

/** Env var overriding Vitest's Node worker count across `@arcward/testkit` configs. */
export const NODE_WORKERS_ENV = 'ARCWARD_NODE_WORKERS';

export type NodeParallelismReason = 'env:ARCWARD_NODE_WORKERS' | 'ci' | 'default';

export interface NodeParallelismOptions {
  /** Base Node workers on non-CI hosts (defaults to `3`). */
  readonly defaultMaxWorkers?: number;
  /** Base Node workers when `isCiEnv(env)` is true (defaults to `2`). */
  readonly ciMaxWorkers?: number;
  /** Optional upper ceiling (e.g. `2` for shared Wrangler/D1 runtime tests). */
  readonly cap?: number;
  /** Override host CPU count for deterministic tests. */
  readonly availableCpus?: number;
  /** Override `process.env` for testing. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface NodeParallelism {
  readonly maxWorkers: number;
  readonly reason: NodeParallelismReason;
}

function positiveFloor(raw: unknown): number | undefined {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 1) return undefined;
  return Math.floor(raw);
}

/**
 * Resolves bounded Vitest Node worker count `[1, availableParallelism()]` honoring
 * `ARCWARD_NODE_WORKERS`, CI detection, and an optional package ceiling `cap`.
 */
export function resolveNodeParallelism(options: NodeParallelismOptions = {}): NodeParallelism {
  const opts = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
  const env = opts.env ?? process.env;
  const hostCpus =
    positiveFloor(opts.availableCpus) ?? Math.max(1, positiveFloor(availableParallelism()) ?? 1);
  const cap = positiveFloor(opts.cap);
  const clamp = (workers: number): number => {
    const capped = cap !== undefined ? Math.min(workers, cap) : workers;
    return Math.max(1, Math.min(hostCpus, capped));
  };

  const explicitRaw = ownEnvString(env, NODE_WORKERS_ENV);
  if (explicitRaw) {
    const parsed = Number(explicitRaw);
    const workers = positiveFloor(parsed);
    if (workers !== undefined) {
      return { maxWorkers: clamp(workers), reason: 'env:ARCWARD_NODE_WORKERS' };
    }
  }

  if (isCiEnv(env)) {
    const ciWorkers = positiveFloor(opts.ciMaxWorkers) ?? CI_NODE_MAX_WORKERS;
    return { maxWorkers: clamp(ciWorkers), reason: 'ci' };
  }

  const baseWorkers = positiveFloor(opts.defaultMaxWorkers) ?? DEFAULT_NODE_MAX_WORKERS;
  return { maxWorkers: clamp(baseWorkers), reason: 'default' };
}
