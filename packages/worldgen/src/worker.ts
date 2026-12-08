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
import { type JobOutput, listen, type PortLike, serveJobs } from '@arcward/transport';
import { type RingContext, ringContext } from './context/ring-context.ts';

/** Contract implemented by every `./**\/job.ts` handler module inside `@arcward/worldgen`. */
export interface WorldgenJobHandler<
  J extends { kind: string; ringKey: RingKey } = GenJob,
  R = GenResult,
> {
  readonly kind: J['kind'];
  handle(ctx: RingContext, job: J): JobOutput<R> | Promise<JobOutput<R>>;
}

export interface JobModule {
  jobHandler?: WorldgenJobHandler<GenJob, GenResult>;
  default?: WorldgenJobHandler<GenJob, GenResult>;
}

/**
 * Build a deterministic `kind -> handler` registry from discovered job modules.
 * Exported for unit testing.
 */
export function registerJobHandlers(
  modules: Record<string, JobModule>,
): Map<string, WorldgenJobHandler<GenJob, GenResult>> {
  const registry = new Map<string, WorldgenJobHandler<GenJob, GenResult>>();
  // Explicit path sort (plan section 3, rule 4).
  for (const file of Object.keys(modules).sort()) {
    const mod = modules[file];
    const handler = mod?.jobHandler ?? mod?.default;
    if (!handler || typeof handler.kind !== 'string' || typeof handler.handle !== 'function') {
      throw new Error(`${file} does not export \`jobHandler\` (or default) with kind and handle`);
    }
    if (registry.has(handler.kind)) {
      throw new Error(`duplicate worldgen job handler for kind "${handler.kind}" (${file})`);
    }
    registry.set(handler.kind, handler);
  }
  return registry;
}

/** Discover every `./**\/job.ts` handler in `@arcward/worldgen` at any nesting depth. */
export function discoverJobHandlers(): Map<string, WorldgenJobHandler<GenJob, GenResult>> {
  return registerJobHandlers(import.meta.glob<JobModule>('./**/job.ts', { eager: true }));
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

/**
 * Start a worldgen worker on `scope`. Waits for main's `init` (`MainToGen`), then serves
 * `GenJob`s over `init.jobs` with `@arcward/transport`'s `serveJobs` and handles `setRing`
 * broadcasts via `onMessage`.
 */
export function startWorldgenWorker(
  scope: WorkerScope,
  handlers: Map<string, WorldgenJobHandler<GenJob, GenResult>> = discoverJobHandlers(),
): WorldgenWorkerHandle {
  const kinds = [...handlers.keys()].sort();
  // Bounded cache of the most recent rings by RingKey so in-flight jobs during a ring
  // switch resolve cleanly while stale unknown keys fail loudly.
  const contexts = new Map<RingKey, RingContext>();
  const ringOrder: RingKey[] = [];
  let current: RingContext | null = null;
  let stopJobs: (() => void) | null = null;
  let obsPort: MessagePort | null = null;
  let threadId: ThreadId = 'gen0';
  let initialised = false;
  let listenersAttached = false;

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
    const err = ev.error as Error | undefined;
    postError(ev.message || String(err), err?.stack, ev.filename || undefined);
  };
  const onRejection = (ev: PromiseRejectionEvent): void => {
    const err = ev.reason as Error | undefined;
    postError(err instanceof Error ? err.message : String(ev.reason), err?.stack);
  };

  const setRing = (spec: Parameters<typeof ringContext>[0]): void => {
    const ctx = ringContext(spec);
    current = ctx;
    // Refresh recency order even when reselecting an already-cached ring so
    // switching A -> B -> A -> C evicts B rather than A (LRU).
    const existingIdx = ringOrder.indexOf(ctx.ringKey);
    if (existingIdx !== -1) ringOrder.splice(existingIdx, 1);
    ringOrder.push(ctx.ringKey);
    contexts.set(ctx.ringKey, ctx);
    while (ringOrder.length > MAX_CACHED_RINGS) {
      const evicted = ringOrder.shift();
      if (evicted !== undefined) contexts.delete(evicted);
    }
  };

  const handleInit = (msg: MainToGen): void => {
    if (initialised) return;
    initialised = true;
    threadId = `gen${msg.index}`;
    obsPort = msg.obs;
    scope.addEventListener('error', onError);
    scope.addEventListener('unhandledrejection', onRejection);
    listenersAttached = true;

    stopJobs = serveJobs<GenJob, GenResult>(
      msg.jobs,
      (job) => {
        if (
          !job ||
          typeof job !== 'object' ||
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
        return handler.handle(ctx, job);
      },
      {
        onMessage(m) {
          if (isMessage(m) && m.type === 'setRing' && m.spec && typeof m.spec === 'object') {
            setRing(m.spec);
          }
        },
      },
    );
  };

  const unlistenScope = listen(scope as unknown as PortLike, (ev) => {
    const m = ev.data;
    if (isMessage(m) && m.type === 'init' && 'jobs' in m && 'index' in m) {
      handleInit(m as MainToGen);
    }
  });

  return {
    kinds,
    get context() {
      return current;
    },
    stop() {
      stopJobs?.();
      stopJobs = null;
      unlistenScope();
      if (listenersAttached) {
        const removableScope = scope as WorkerScope & {
          removeEventListener?: WorkerScope['addEventListener'];
        };
        removableScope.removeEventListener?.('error', onError);
        removableScope.removeEventListener?.('unhandledrejection', onRejection);
        listenersAttached = false;
      }
      contexts.clear();
      ringOrder.length = 0;
      current = null;
      if (obsPort) {
        try {
          obsPort.close();
        } catch {
          // Ignore close errors on stubbed or already-closed ports.
        }
        obsPort = null;
      }
    },
  };
}
