// Worldgen worker entry point (plan section 6, task worldgen-terrain).
//
// Discovers job handlers automatically from `./**/job.ts` at any depth so
// `overview/job.ts`, `life/placement/job.ts` and `life/trees/job.ts` register without
// editing this file.
//
//   // apps/web: worldgen.worker.ts
//   import type { WorkerScope } from '@arcward/core';
//   import { startWorldgenWorker } from '@arcward/worldgen';
//   startWorldgenWorker(self as unknown as WorkerScope);
import {
  type GenJob,
  type GenResult,
  isMessage,
  type MainToGen,
  type ObsPortMessage,
  PROTOCOL_VERSION,
  type RingKey,
  type ThreadId,
  type WorkerScope,
} from '@arcward/core';
import { listen, type PortLike, serveJobs } from '@arcward/transport';
import { type RingContext, ringContext } from './context/ring-context.ts';
import { ensureGeneratorForSpec, needsWorldGeneratorLoad } from './generators/lazy.ts';
import * as overviewJobModule from './overview/job.ts';
import * as terrainJobModule from './terrain/job.ts';
import * as waterJobModule from './water/job.ts';
import {
  extractJobHandler,
  isPlainRecord,
  type JobModule,
  registerJobHandlers,
  type WorldgenJobHandler,
} from './worker-registry.ts';

export { discoverJobHandlers } from './worker-handlers-eager.ts';
export {
  type JobModule,
  registerJobHandlers,
  type WorldgenJobHandler,
} from './worker-registry.ts';

export type LazyJobLoaderEntry = readonly [
  kind: string,
  load: () => Promise<JobModule | Record<string, unknown>>,
];

const DEFAULT_LAZY_JOB_LOADERS: readonly LazyJobLoaderEntry[] = [
  ['genPlants', () => import('./life/placement/job.ts')],
  ['genTreeMesh', () => import('./life/shapes/job.ts')],
  ['genGrovePlants', () => import('./groves/job.ts')],
  ['genSectorFeatures', () => import('./features/job.ts')],
  ['genTelescopePatch', () => import('./telescope/job.ts')],
];

function createLazyJobHandler(
  kind: string,
  load: () => Promise<JobModule | Record<string, unknown>>,
): WorldgenJobHandler<GenJob, GenResult> {
  let resolved: WorldgenJobHandler<GenJob, GenResult> | null = null;
  let pending: Promise<WorldgenJobHandler<GenJob, GenResult>> | null = null;

  const ensureLoaded = (): Promise<WorldgenJobHandler<GenJob, GenResult>> => {
    if (resolved) return Promise.resolve(resolved);
    if (!pending) {
      pending = Promise.resolve()
        .then(() => load())
        .then((mod) => {
          const handler = extractJobHandler(`lazy job "${kind}"`, mod, kind);
          resolved = handler;
          return handler;
        })
        .catch((err) => {
          pending = null;
          throw err;
        });
    }
    return pending;
  };

  return {
    kind: kind as GenJob['kind'],
    handle(ctx, job) {
      if (resolved) return resolved.handle(ctx, job);
      return ensureLoaded().then((handler) => handler.handle(ctx, job));
    },
  };
}

/**
 * Builds the worker job registry keeping Tile-0 / early terrain, water, and overview handlers
 * eager while dynamically importing secondary and opt-in job modules on first dispatch (#6433).
 */
export function discoverLazyJobHandlers(
  lazyLoaders: readonly LazyJobLoaderEntry[] = DEFAULT_LAZY_JOB_LOADERS,
): Map<string, WorldgenJobHandler<GenJob, GenResult>> {
  const registry = registerJobHandlers({
    './overview/job.ts': overviewJobModule as JobModule,
    './terrain/job.ts': terrainJobModule as JobModule,
    './water/job.ts': waterJobModule as JobModule,
  });
  for (const [kind, load] of lazyLoaders) {
    if (registry.has(kind)) {
      throw new Error(`duplicate worldgen job handler for kind "${kind}"`);
    }
    registry.set(kind, createLazyJobHandler(kind, load));
  }
  return registry;
}

export interface WorldgenWorkerHandle {
  /** Registered job kinds (sorted). */
  readonly kinds: readonly string[];
  /** Current RingContext, or null until a `setRing` broadcast arrives. */
  readonly context: RingContext | null;
  stop(): void;
}

const MAX_CACHED_RINGS = 2;

function epochMs(): number {
  return Math.round(performance.timeOrigin + performance.now());
}

function isPortLike(v: unknown): v is PortLike {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as PortLike).postMessage === 'function' &&
    (typeof (v as PortLike).addEventListener === 'function' || 'onmessage' in v)
  );
}

function isPostablePort(v: unknown): v is MessagePort {
  return (
    typeof v === 'object' && v !== null && typeof (v as MessagePort).postMessage === 'function'
  );
}

/**
 * Start a worldgen worker on `scope`. Waits for main's `init` (`MainToGen`), then serves
 * `GenJob`s over `init.jobs` with `@arcward/transport`'s `serveJobs` and handles `setRing`
 * broadcasts via `onMessage`.
 */
export function startWorldgenWorker(
  scope: WorkerScope,
  handlers: Map<string, WorldgenJobHandler<GenJob, GenResult>> = discoverLazyJobHandlers(),
): WorldgenWorkerHandle {
  if (!isPlainRecord(scope)) {
    throw new RangeError('startWorldgenWorker: scope must be an object');
  }
  if (!(handlers instanceof Map)) {
    throw new RangeError('startWorldgenWorker: handlers must be a Map');
  }
  const kinds = [...handlers.keys()].sort();
  // Bounded cache of the most recent rings by RingKey so in-flight jobs during a ring
  // switch resolve cleanly while stale unknown keys fail loudly.
  const contexts = new Map<RingKey, RingContext>();
  const pendingGenerators = new Map<RingKey, Promise<void>>();
  const ringOrder: RingKey[] = [];
  let current: RingContext | null = null;
  let stopJobs: (() => void) | null = null;
  let obsPort: MessagePort | null = null;
  let threadId: ThreadId = 'gen0';
  let initialised = false;
  let stopped = false;
  let listenersAttached = false;

  const detachErrorListeners = (): void => {
    if (!listenersAttached) return;
    listenersAttached = false;
    const removableScope = scope as WorkerScope & {
      removeEventListener?: WorkerScope['addEventListener'];
    };
    try {
      removableScope.removeEventListener?.('error', onError);
    } catch {
      // Ignore scope listener cleanup errors during teardown.
    }
    try {
      removableScope.removeEventListener?.('unhandledrejection', onRejection);
    } catch {
      // Ignore scope listener cleanup errors during teardown.
    }
  };

  const postError = (msg: string, stack?: string, src?: string): void => {
    if (!obsPort) return;
    const message: ObsPortMessage = {
      v: PROTOCOL_VERSION,
      type: 'obs',
      records: [
        {
          k: 'error',
          th: threadId,
          t: epochMs(),
          msg,
          ...(stack ? { stack } : {}),
          ...(src ? { src } : {}),
        },
      ],
    };
    try {
      obsPort.postMessage(message);
    } catch {
      // Port may already be closed or detached during shutdown.
    }
  };

  const onError = (ev: ErrorEvent): void => {
    try {
      const err = ev?.error as Error | undefined;
      postError(ev?.message || String(err), err?.stack, ev?.filename || undefined);
    } catch {
      postError('worldgen worker error event failed to read');
    }
  };
  const onRejection = (ev: PromiseRejectionEvent): void => {
    try {
      const reason = ev?.reason;
      const err = reason as Error | undefined;
      postError(err instanceof Error ? err.message : String(reason), err?.stack);
    } catch {
      postError('worldgen worker rejection event failed to read');
    }
  };

  const setRing = (spec: Parameters<typeof ringContext>[0]): void => {
    if (stopped) return;
    let ctx: RingContext;
    try {
      ctx = ringContext(spec);
    } catch (err) {
      const e = err instanceof Error ? err : new Error(String(err));
      postError(`worldgen worker failed setRing: ${e.message}`, e.stack);
      return;
    }
    current = ctx;
    // Refresh recency order even when reselecting an already-cached ring so
    // switching A -> B -> A -> C evicts B rather than A (LRU).
    const existingIdx = ringOrder.indexOf(ctx.ringKey);
    if (existingIdx !== -1) ringOrder.splice(existingIdx, 1);
    ringOrder.push(ctx.ringKey);
    contexts.set(ctx.ringKey, ctx);
    if (needsWorldGeneratorLoad(ctx.spec)) {
      const rk = ctx.ringKey;
      const loadTask = ensureGeneratorForSpec(ctx.spec)
        .then(() => undefined)
        .catch((err) => {
          const e = err instanceof Error ? err : new Error(String(err));
          postError(`worldgen worker failed loading generator: ${e.message}`, e.stack);
        })
        .finally(() => {
          if (pendingGenerators.get(rk) === loadTask) {
            pendingGenerators.delete(rk);
          }
        });
      pendingGenerators.set(rk, loadTask);
    }
    while (ringOrder.length > MAX_CACHED_RINGS) {
      const evicted = ringOrder.shift();
      if (evicted !== undefined) {
        contexts.delete(evicted);
        pendingGenerators.delete(evicted);
      }
    }
  };

  const handleInit = (msg: MainToGen): void => {
    if (initialised || stopped) return;
    if (
      !isPlainRecord(msg) ||
      !Object.hasOwn(msg, 'jobs') ||
      !Object.hasOwn(msg, 'index') ||
      !isPortLike(msg.jobs) ||
      !Number.isSafeInteger(msg.index) ||
      msg.index < 0
    ) {
      return;
    }
    const rawObs = Object.hasOwn(msg, 'obs') ? msg.obs : null;
    const nextObs = isPostablePort(rawObs) ? rawObs : null;
    initialised = true;
    threadId = `gen${msg.index}`;
    obsPort = nextObs;
    try {
      scope.addEventListener('error', onError);
      scope.addEventListener('unhandledrejection', onRejection);
      listenersAttached = true;

      stopJobs = serveJobs<GenJob, GenResult>(
        msg.jobs,
        (job) => {
          if (stopped) {
            throw new Error('worldgen worker stopped');
          }
          if (
            !isPlainRecord(job) ||
            !Object.hasOwn(job, 'kind') ||
            !Object.hasOwn(job, 'ringKey') ||
            typeof job.kind !== 'string' ||
            typeof job.ringKey !== 'string'
          ) {
            throw new Error('worldgen worker received malformed job payload');
          }
          const handler = handlers.get(job.kind);
          if (!handler) {
            throw new Error(`worldgen worker has no handler for job kind "${job.kind}"`);
          }
          const ctx = contexts.get(job.ringKey);
          if (!ctx) {
            throw new Error(`worldgen worker has no RingContext for ringKey "${job.ringKey}"`);
          }
          const pendingGen = pendingGenerators.get(job.ringKey);
          if (pendingGen) {
            return pendingGen.then(() => {
              if (stopped) throw new Error('worldgen worker stopped');
              return handler.handle(ctx, job);
            });
          }
          if (needsWorldGeneratorLoad(ctx.spec)) {
            return ensureGeneratorForSpec(ctx.spec).then(() => {
              if (stopped) throw new Error('worldgen worker stopped');
              return handler.handle(ctx, job);
            });
          }
          return handler.handle(ctx, job);
        },
        {
          onMessage(m) {
            if (
              !stopped &&
              isPlainRecord(m) &&
              isMessage(m) &&
              m.type === 'setRing' &&
              Object.hasOwn(m, 'spec') &&
              isPlainRecord(m.spec)
            ) {
              setRing(m.spec as unknown as Parameters<typeof ringContext>[0]);
            }
          },
        },
      );
    } catch (err) {
      detachErrorListeners();
      initialised = false;
      stopJobs = null;
      const e = err instanceof Error ? err : new Error(String(err));
      postError(`worldgen worker init failed: ${e.message}`, e.stack);
      obsPort = null;
    }
  };

  const unlistenScope = listen(scope as unknown as PortLike, (ev) => {
    if (stopped) return;
    const m = ev?.data;
    if (
      isPlainRecord(m) &&
      isMessage(m) &&
      m.type === 'init' &&
      Object.hasOwn(m, 'jobs') &&
      Object.hasOwn(m, 'index')
    ) {
      handleInit(m as unknown as MainToGen);
    }
  });

  return {
    kinds,
    get context() {
      return current;
    },
    stop() {
      stopped = true;
      const stopJ = stopJobs;
      stopJobs = null;
      if (stopJ) {
        try {
          stopJ();
        } catch {
          // Ignore teardown errors on detached or stubbed job ports.
        }
      }
      try {
        unlistenScope();
      } catch {
        // Ignore scope unlisten errors during shutdown.
      }
      detachErrorListeners();
      contexts.clear();
      pendingGenerators.clear();
      ringOrder.length = 0;
      current = null;
      if (obsPort) {
        const port = obsPort;
        obsPort = null;
        try {
          port.close();
        } catch {
          // Ignore close errors on stubbed or already-closed ports.
        }
      }
    },
  };
}
