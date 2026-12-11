// Frame & task yielding helpers (`#4797`: progressive `scheduler.yield()` with macrotask fallback).
// Keeps staggered setup and boot chunks from stacking onto the same animation frame
// (`long-animation-frame` >= 50 ms) while preserving task priority when Chrome's
// Prioritized Task Scheduling API (`globalThis.scheduler.yield`) is available.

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
