// Frame & task yielding helpers (`#4797`: progressive `scheduler.yield()` with macrotask fallback).
// Keeps staggered setup and boot chunks from stacking onto the same animation frame
// (`long-animation-frame` >= 50 ms) while preserving task priority when Chrome's
// Prioritized Task Scheduling API (`globalThis.scheduler.yield`) is available.
import { dispatchRegisteredStaleChunk } from './chunk-reload.ts';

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

    const isHidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
    if (!isHidden && typeof requestAnimationFrame === 'function') {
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
  /** Maximum synchronous budget per animation frame before yielding (ms, default `8`; ignored when `alwaysYieldBeforeJob` is true). */
  readonly budgetMs?: number;
  /** When true, always awaits `frameYieldFn()` before every queued task (keeps DOM event handlers minimal). */
  readonly alwaysYieldBeforeJob?: boolean;
  /** Async intra-frame yield primitive for `yieldBeforeJob` while frame budget remains (defaults to `yieldToMain`). */
  readonly yieldFn?: () => Promise<void>;
  /** Async frame-boundary yield primitive used once `budgetMs` is exhausted (defaults to `yieldFn`). */
  readonly frameYieldFn?: () => Promise<void>;
  /** Monotonic clock for frame budget measurement (defaults to `performance.now()` / `Date.now()`). */
  readonly now?: () => number;
}

export interface EnqueueTaskOptions {
  readonly isCanceled?: () => boolean;
  readonly onError?: (err: unknown) => void;
  /** Optional queue priority: `'high'` runs ahead of `'normal'` queued tasks (e.g. core UI overlay). */
  readonly priority?: 'high' | 'normal';
  /** When true, always awaits `yieldFn()` before executing this job so prior work cannot stack. */
  readonly yieldBeforeJob?: boolean;
}

export interface BudgetedYieldQueue {
  enqueue(task: () => void, opts?: EnqueueTaskOptions): void;
  /** Number of jobs currently waiting to execute (useful for tests/diagnostics). */
  pendingCount(): number;
}

type QueuedYieldJob = {
  run: () => void;
  priority: 'high' | 'normal';
  yieldBeforeJob: boolean;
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
  const hasSeparateFrameYield = typeof opts.frameYieldFn === 'function';
  const frameYieldFn = hasSeparateFrameYield ? (opts.frameYieldFn as () => Promise<void>) : yieldFn;
  const nowFn = typeof opts.now === 'function' ? opts.now : defaultNowMs;

  const queue: QueuedYieldJob[] = [];
  let draining = false;
  let sliceExhausted = false;
  let frameWorkMs = 0;
  let frameStartWallMs = 0;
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

  const safeYieldWith = (fn: () => Promise<void>): Promise<void> => {
    try {
      return Promise.resolve(fn()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  };

  const resetFrameBudgetIfElapsed = (now: number): void => {
    if (hasSeparateFrameYield && frameStartWallMs > 0 && now - frameStartWallMs >= 16) {
      frameWorkMs = 0;
      frameStartWallMs = 0;
    }
  };

  const scheduleMicrotaskReset = (): void => {
    if (hasSeparateFrameYield || microtaskResetScheduled) return;
    microtaskResetScheduled = true;
    void Promise.resolve().then(() => {
      microtaskResetScheduled = false;
      if (!draining && !sliceExhausted && queue.length === 0) {
        frameWorkMs = 0;
        frameStartWallMs = 0;
      }
    });
  };

  const scheduleSliceReset = (): Promise<void> => {
    if (yieldResetPromise) return yieldResetPromise;
    const pending = safeYieldWith(frameYieldFn).then(() => {
      if (yieldResetPromise === pending) {
        yieldResetPromise = null;
      }
      sliceExhausted = false;
      frameWorkMs = 0;
      frameStartWallMs = 0;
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
        const nextJob = queue[0];
        if (nextJob && isJobCanceled(nextJob)) {
          queue.shift();
          continue;
        }
        if (yieldResetPromise) {
          await yieldResetPromise;
        } else if (alwaysYield || sliceExhausted) {
          await safeYieldWith(frameYieldFn);
          sliceExhausted = false;
          frameWorkMs = 0;
          frameStartWallMs = 0;
        } else if (nextJob?.yieldBeforeJob === true) {
          await safeYieldWith(yieldFn);
          resetFrameBudgetIfElapsed(nowFn());
          if (sliceExhausted) continue;
        }
        const job = queue.shift();
        if (!job) continue;
        const jobStartMs = nowFn();
        resetFrameBudgetIfElapsed(jobStartMs);
        if (frameWorkMs === 0) frameStartWallMs = jobStartMs;
        execJob(job);
        frameWorkMs += Math.max(0, nowFn() - jobStartMs);
        if (alwaysYield || frameWorkMs >= budgetMs) {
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
      const yieldBeforeJob = taskOpts.yieldBeforeJob === true;
      const job: QueuedYieldJob = {
        run: task,
        priority,
        yieldBeforeJob,
        isCanceled: taskOpts.isCanceled,
        onError: taskOpts.onError,
      };
      if (isJobCanceled(job)) return;

      if (!alwaysYield && !yieldBeforeJob && !draining && !sliceExhausted && queue.length === 0) {
        const jobStartMs = nowFn();
        resetFrameBudgetIfElapsed(jobStartMs);
        if (frameWorkMs === 0) frameStartWallMs = jobStartMs;
        execJob(job);
        frameWorkMs += Math.max(0, nowFn() - jobStartMs);
        if (frameWorkMs >= budgetMs) {
          sliceExhausted = true;
          void scheduleSliceReset();
        } else {
          // Reset the slice baseline after the current microtask turn when no frameYieldFn is set.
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
  budgetMs: 4,
  alwaysYieldBeforeJob: false,
  yieldFn: yieldToMain,
  frameYieldFn: yieldAnimationFrame,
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
  /** Forces or suppresses an explicit yield after `loader()` resolves before running `mount()`. */
  readonly yieldBeforeMount?: boolean;
}

/**
 * Loads a flag's runtime module and schedules its attachment through the shared frame-budget
 * queue (`enqueueFlagMount`) so concurrent `import().then(...)` resolutions never pile into a LoAF.
 * In `scheduler.yield()`-capable browsers, non-`'high'` priority mounts yield cleanly off the
 * `import().then` turn (`#6281`).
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
      const yieldBeforeJob =
        opts.yieldBeforeMount ?? (opts.priority !== 'high' && getSchedulerYield() !== null);
      enqueueFlagMount(
        () => {
          if (isStopped()) return;
          mount(mod);
        },
        {
          isCanceled: isStopped,
          onError: opts.onError,
          yieldBeforeJob,
          ...(opts.priority !== undefined ? { priority: opts.priority } : {}),
        },
      );
    })
    .catch((err: unknown) => {
      if (isStopped()) return;
      if (dispatchRegisteredStaleChunk(err, 'lazy-flag')) return;
      try {
        opts.onError?.(err);
      } catch {
        // Isolate flag import error reporters.
      }
    });
}

export interface ScheduleIdleTaskOptions {
  /** Minimum idle deadline slack (`ms`) required to run inline; lower-slack callbacks defer. Default `8`. */
  readonly minRemainingMs?: number;
  /** Optional `requestIdleCallback` timeout (`ms`). Omitted by default so busy frames are not forced. */
  readonly timeoutMs?: number;
  /** Fallback `setTimeout` delay (`ms`) when `requestIdleCallback` is unavailable. Default `50`. */
  readonly fallbackDelayMs?: number;
  /** Maximum consecutive low-slack reschedules before yielding to a clean task. Default `12`. */
  readonly maxDefers?: number;
}

/**
 * Schedules background work in genuine idle slack (`requestIdleCallback`), deferring when
 * `IdleDeadline.timeRemaining() < minRemainingMs` and yielding to main via `yieldToMain()` on
 * timed-out or exhausted defers so `IdleRequestCallback` never stalls an animation frame (#6239).
 */
export function scheduleIdleTask(
  win:
    | Pick<Window, 'requestIdleCallback' | 'cancelIdleCallback'>
    | {
        requestIdleCallback?: Window['requestIdleCallback'];
        cancelIdleCallback?: Window['cancelIdleCallback'];
      }
    | undefined,
  work: () => void,
  opts: ScheduleIdleTaskOptions = {},
): () => void {
  const minRemainingMs =
    typeof opts.minRemainingMs === 'number' &&
    Number.isFinite(opts.minRemainingMs) &&
    opts.minRemainingMs >= 0
      ? opts.minRemainingMs
      : 8;
  const fallbackDelayMs =
    typeof opts.fallbackDelayMs === 'number' &&
    Number.isFinite(opts.fallbackDelayMs) &&
    opts.fallbackDelayMs >= 0
      ? opts.fallbackDelayMs
      : 50;
  const maxDefers =
    typeof opts.maxDefers === 'number' && Number.isFinite(opts.maxDefers) && opts.maxDefers >= 0
      ? Math.floor(opts.maxDefers)
      : 12;
  const timeoutMs =
    typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : undefined;

  let canceled = false;
  let idleId: number | undefined;
  let timerId: ReturnType<typeof setTimeout> | undefined;
  let defers = 0;

  if (win && typeof win.requestIdleCallback === 'function') {
    const requestIdle = win.requestIdleCallback.bind(win);
    const arm = (): void => {
      if (canceled) return;
      idleId =
        timeoutMs !== undefined ? requestIdle(onIdle, { timeout: timeoutMs }) : requestIdle(onIdle);
    };
    const onIdle = (deadline: IdleDeadline): void => {
      idleId = undefined;
      if (canceled) return;
      const hasRem = deadline && typeof deadline.timeRemaining === 'function';
      const rem = hasRem ? deadline.timeRemaining() : Number.POSITIVE_INFINITY;
      const timedOut = Boolean(deadline?.didTimeout);
      if (rem < minRemainingMs) {
        if (!timedOut && defers < maxDefers) {
          defers++;
          arm();
          return;
        }
        // Timed-out or exhausted idle callbacks must yield to the next animation frame before running.
        void yieldAnimationFrame().then(() => {
          if (!canceled) work();
        });
        return;
      }
      work();
    };
    arm();
    return () => {
      if (canceled) return;
      canceled = true;
      if (idleId !== undefined) {
        try {
          win.cancelIdleCallback?.(idleId);
        } catch {
          // Ignore cancel errors on detached windows.
        }
        idleId = undefined;
      }
    };
  }

  timerId = setTimeout(() => {
    timerId = undefined;
    if (!canceled) work();
  }, fallbackDelayMs);
  return () => {
    if (canceled) return;
    canceled = true;
    if (timerId !== undefined) {
      clearTimeout(timerId);
      timerId = undefined;
    }
  };
}
