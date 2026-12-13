// Frame & task yielding helpers (`#4797`: progressive `scheduler.yield()` with macrotask fallback).
// Keeps staggered setup and boot chunks from stacking onto the same animation frame
// (`long-animation-frame` >= 50 ms) while preserving task priority when Chrome's
// Prioritized Task Scheduling API (`globalThis.scheduler.yield`) is available.
import { reportIfStaleChunk } from './stale-chunk.ts';

interface SchedulerLike {
  yield?: () => Promise<void>;
}

function scheduleTimeout(fn: () => void, ms: number): ReturnType<typeof setTimeout> {
  const id = setTimeout(fn, ms);
  (id as { unref?: () => void }).unref?.();
  return id;
}

function getSchedulerYield(): (() => Promise<void>) | null {
  try {
    const sched = (globalThis as { scheduler?: SchedulerLike }).scheduler;
    const yieldFn = sched?.yield;
    if (sched && typeof yieldFn === 'function') {
      return () => yieldFn.call(sched);
    }
  } catch {
    // Ignore restricted globalThis.scheduler getters.
  }
  return null;
}

/**
 * Yields control back to the browser main thread so pending user input and paint can run.
 * Prefers `globalThis.scheduler.yield()` when supported (preserving task priority), falling
 * back cleanly to a `0 ms` macrotask timer when unsupported or if `scheduler.yield()` fails.
 */
export function yieldToMain(): Promise<void> {
  const schedYield = getSchedulerYield();
  if (schedYield) {
    try {
      const p = schedYield();
      if (p && typeof (p as PromiseLike<void>).then === 'function') {
        return p.then(
          () => undefined,
          () =>
            new Promise<void>((resolve) => {
              scheduleTimeout(resolve, 0);
            }),
        );
      }
    } catch {
      // Fall through cleanly to macrotask timer fallback.
    }
  }
  return new Promise<void>((resolve) => {
    scheduleTimeout(resolve, 0);
  });
}

/**
 * Yields to a fresh prioritized task after the current animation frame renders so heavy staggered
 * setup work never stacks onto the same animation frame (`long-animation-frame` >= 50 ms).
 * Prefers `globalThis.scheduler.yield()` after `requestAnimationFrame` (and when `rAF` is absent),
 * falling back cleanly in Node tests or background tabs (`<= 32 ms` cap).
 */
export function yieldAnimationFrame(): Promise<void> {
  return new Promise<void>((resolve) => {
    let settled = false;
    let rafId: number | undefined;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    let postRafTimer: ReturnType<typeof setTimeout> | undefined;

    const finish = () => {
      if (settled) return;
      settled = true;
      if (fallbackTimer !== undefined) {
        clearTimeout(fallbackTimer);
        fallbackTimer = undefined;
      }
      if (postRafTimer !== undefined) {
        clearTimeout(postRafTimer);
        postRafTimer = undefined;
      }
      if (rafId !== undefined && typeof cancelAnimationFrame === 'function') {
        const id = rafId;
        rafId = undefined;
        try {
          cancelAnimationFrame(id);
        } catch {
          // Ignore host cancelAnimationFrame errors.
        }
      }
      resolve();
    };

    const yieldAfterPaint = () => {
      if (settled) return;
      const schedYield = getSchedulerYield();
      if (schedYield) {
        try {
          const p = schedYield();
          if (p && typeof (p as PromiseLike<void>).then === 'function') {
            p.then(finish, () => {
              if (!settled) postRafTimer = scheduleTimeout(finish, 0);
            });
            return;
          }
        } catch {
          // Fall through cleanly to macrotask timer fallback.
        }
      }
      postRafTimer = scheduleTimeout(finish, 0);
    };

    if (typeof requestAnimationFrame === 'function') {
      fallbackTimer = scheduleTimeout(finish, 32);
      try {
        rafId = requestAnimationFrame(() => {
          rafId = undefined;
          yieldAfterPaint();
        });
      } catch {
        rafId = undefined;
        yieldAfterPaint();
      }
    } else {
      yieldAfterPaint();
    }
  });
}

export interface BudgetedYieldQueueOptions {
  /** Maximum synchronous budget per turn before yielding (ms, default `8`; ignored when `alwaysYieldBeforeJob` is true). */
  readonly budgetMs?: number;
  /** When true, always awaits `yieldFn()` before every queued task (keeps DOM event handlers minimal). */
  readonly alwaysYieldBeforeJob?: boolean;
  /** Async yield primitive (defaults to `yieldToMain`). */
  readonly yieldFn?: () => Promise<void>;
  /** Monotonic clock for frame budget measurement (defaults to `performance.now()` / `Date.now()`). */
  readonly now?: () => number;
}

export interface EnqueueTaskOptions {
  readonly isCanceled?: () => boolean;
  readonly onError?: (err: unknown) => void;
  /** Optional queue priority: `'high'` runs ahead of `'normal'` queued tasks (e.g. core UI overlay). */
  readonly priority?: 'high' | 'normal';
}

export interface BudgetedYieldQueue {
  enqueue(task: () => void, opts?: EnqueueTaskOptions): void;
  /** Number of jobs currently waiting to execute (useful for tests/diagnostics). */
  pendingCount(): number;
}

type QueuedYieldJob = {
  run: () => void;
  priority: 'high' | 'normal';
  isCanceled?: () => boolean;
  onError?: (err: unknown) => void;
};

function defaultNowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/**
 * Serializes heavy post-import or post-gesture tasks onto budgeted main-thread slices separated by
 * `yieldToMain()` (`scheduler.yield()`), preventing multiple callbacks from stacking into a >50 ms LoAF.
 */
export function createBudgetedYieldQueue(opts: BudgetedYieldQueueOptions = {}): BudgetedYieldQueue {
  const budgetMs =
    typeof opts.budgetMs === 'number' && Number.isFinite(opts.budgetMs) && opts.budgetMs >= 0
      ? opts.budgetMs
      : 8;
  const alwaysYield = opts.alwaysYieldBeforeJob === true;
  const yieldFn = typeof opts.yieldFn === 'function' ? opts.yieldFn : yieldToMain;
  const nowFn = typeof opts.now === 'function' ? opts.now : defaultNowMs;

  const queue: QueuedYieldJob[] = [];
  let draining = false;
  let sliceExhausted = false;
  let sliceStartMs = 0;
  let microtaskResetScheduled = false;
  let yieldResetPromise: Promise<void> | null = null;

  const isJobCanceled = (job: QueuedYieldJob): boolean => {
    if (typeof job.isCanceled !== 'function') return false;
    try {
      return job.isCanceled() === true;
    } catch {
      return false;
    }
  };

  const execJob = (job: QueuedYieldJob): void => {
    if (isJobCanceled(job)) return;
    try {
      job.run();
    } catch (err) {
      if (typeof job.onError === 'function') {
        try {
          job.onError(err);
        } catch {
          // Isolate error handler throws.
        }
      }
    }
  };

  const safeYield = (): Promise<void> => {
    try {
      return Promise.resolve(yieldFn()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  };

  const scheduleMicrotaskReset = (): void => {
    if (microtaskResetScheduled) return;
    microtaskResetScheduled = true;
    void Promise.resolve().then(() => {
      microtaskResetScheduled = false;
      if (!draining && !sliceExhausted && queue.length === 0) {
        sliceStartMs = 0;
      }
    });
  };

  const scheduleSliceReset = (): Promise<void> => {
    if (yieldResetPromise) return yieldResetPromise;
    const pending = safeYield().then(() => {
      if (yieldResetPromise === pending) {
        yieldResetPromise = null;
      }
      sliceExhausted = false;
      sliceStartMs = 0;
      if (queue.length > 0 && !draining) {
        void drain();
      }
    });
    yieldResetPromise = pending;
    return pending;
  };

  async function drain(): Promise<void> {
    if (draining) return;
    draining = true;
    try {
      while (queue.length > 0) {
        if (yieldResetPromise) {
          await yieldResetPromise;
          sliceStartMs = nowFn();
        } else if (alwaysYield || sliceExhausted) {
          await safeYield();
          sliceExhausted = false;
          sliceStartMs = nowFn();
        }
        const job = queue.shift();
        if (!job) continue;
        if (sliceStartMs === 0) sliceStartMs = nowFn();
        execJob(job);
        if (alwaysYield) {
          sliceExhausted = true;
        } else if (nowFn() - sliceStartMs >= budgetMs) {
          sliceExhausted = true;
        }
      }
    } finally {
      draining = false;
      if (queue.length > 0) {
        void drain();
      } else if (!alwaysYield && sliceExhausted) {
        void scheduleSliceReset();
      } else {
        sliceExhausted = false;
        scheduleMicrotaskReset();
      }
    }
  }

  return {
    enqueue(task, taskOpts = {}) {
      if (typeof task !== 'function') return;
      const priority: 'high' | 'normal' = taskOpts.priority === 'high' ? 'high' : 'normal';
      const job: QueuedYieldJob = {
        run: task,
        priority,
        isCanceled: taskOpts.isCanceled,
        onError: taskOpts.onError,
      };
      if (isJobCanceled(job)) return;

      if (!alwaysYield && !draining && !sliceExhausted && queue.length === 0) {
        if (sliceStartMs === 0) sliceStartMs = nowFn();
        execJob(job);
        if (nowFn() - sliceStartMs >= budgetMs) {
          sliceExhausted = true;
          void scheduleSliceReset();
        } else {
          // Reset the slice baseline after the current microtask turn without calling scheduler.yield().
          scheduleMicrotaskReset();
        }
        return;
      }

      if (priority === 'high') {
        const insertAt = queue.findIndex((queued) => queued.priority !== 'high');
        if (insertAt === -1) queue.push(job);
        else queue.splice(insertAt, 0, job);
      } else {
        queue.push(job);
      }
      if (!draining) {
        void drain();
      }
    },
    pendingCount() {
      return queue.length;
    },
  };
}

const flagMountQueue = createBudgetedYieldQueue({
  budgetMs: 8,
  alwaysYieldBeforeJob: false,
});

/**
 * Schedules a lazy flag attachment callback so concurrent `import().then(...)` resolutions never
 * exceed an 8 ms frame budget on the same animation frame (`configure.js` LoAF). Single/fast
 * mounts run synchronously in the current microtask turn with zero added timer delay.
 */
export function enqueueFlagMount(task: () => void, opts: EnqueueTaskOptions = {}): void {
  flagMountQueue.enqueue(task, opts);
}

export interface MountLazyFlagOptions {
  readonly isStopped?: () => boolean;
  readonly onError?: (err: unknown) => void;
  readonly priority?: 'high' | 'normal';
}

/**
 * Loads a flag's runtime module and schedules its attachment through the shared 8 ms frame-budget
 * queue (`enqueueFlagMount`) so concurrent `import().then(...)` resolutions never pile into a LoAF.
 */
export function mountLazyFlag<TMod>(
  loader: () => Promise<TMod>,
  mount: (mod: TMod) => void,
  opts: MountLazyFlagOptions = {},
): void {
  const isStopped = (): boolean => {
    try {
      return opts.isStopped?.() === true;
    } catch {
      return false;
    }
  };
  void loader()
    .then((mod) => {
      if (isStopped()) return;
      enqueueFlagMount(
        () => {
          if (isStopped()) return;
          mount(mod);
        },
        {
          isCanceled: isStopped,
          onError: opts.onError,
          ...(opts.priority !== undefined ? { priority: opts.priority } : {}),
        },
      );
    })
    .catch((err: unknown) => {
      if (isStopped()) return;
      if (reportIfStaleChunk(err, 'lazy-flag')) return;
      try {
        opts.onError?.(err);
      } catch {
        // Isolate flag import error reporters.
      }
    });
}
