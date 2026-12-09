// Keeps the address bar on the place you are looking at (07), without adding history.
// Writes at most once per `minIntervalMs`; the latest view always gets written in the end.

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (id) => clearTimeout(id as ReturnType<typeof setTimeout>),
};

export interface Throttle<T> {
  /** Offers a new value. Written now if the interval has passed, otherwise later. */
  push(value: T): void;
  /** Writes a pending value now (for page hide), if there is one. */
  flush(): void;
  stop(): void;
}

const MAX_TIMEOUT_MS = 2_147_483_647;

function safeClockNow(clock: Clock, fallback: number): number {
  if (typeof clock?.now !== 'function') return fallback;
  try {
    const t = clock.now();
    return Number.isFinite(t) ? t : fallback;
  } catch {
    return fallback;
  }
}

/** Leading and trailing throttle: the first value is written at once, then at most one per interval. */
export function throttle<T>(
  write: (value: T) => void,
  minIntervalMs: number,
  clock: Clock = realClock,
): Throttle<T> {
  if (typeof write !== 'function') {
    throw new TypeError('throttle requires a write callback');
  }
  const safeClock = clock && typeof clock === 'object' ? clock : realClock;
  const interval = Number.isFinite(minIntervalMs)
    ? Math.min(MAX_TIMEOUT_MS, Math.max(0, minIntervalMs))
    : 0;
  let last = Number.NEGATIVE_INFINITY;
  let lastFiniteNow = 0;
  let pending: { value: T } | undefined;
  let timer: unknown;

  const clearPendingTimer = (): void => {
    const active = timer;
    timer = undefined;
    if (active === undefined || typeof safeClock.clearTimeout !== 'function') return;
    try {
      safeClock.clearTimeout(active);
    } catch {
      // Isolate timer teardown errors so flush()/stop() always complete.
    }
  };

  const fire = (): void => {
    timer = undefined;
    if (!pending) return;
    const { value } = pending;
    pending = undefined;
    const now = safeClockNow(safeClock, lastFiniteNow);
    lastFiniteNow = now;
    last = now;
    try {
      write(value);
    } catch {
      // Isolate write errors (e.g. opaque-origin SecurityError on history.replaceState).
    }
  };

  return {
    push(value) {
      pending = { value };
      if (timer !== undefined) return;
      const now = safeClockNow(safeClock, lastFiniteNow);
      lastFiniteNow = now;
      if (Number.isFinite(last) && now < last) {
        // Rebase on backward clock jumps so URL syncing never stalls past `interval`.
        last = Number.NEGATIVE_INFINITY;
      }
      const rawWait = last + interval - now;
      if (!Number.isFinite(rawWait) || rawWait <= 0 || typeof safeClock.setTimeout !== 'function') {
        fire();
      } else {
        const wait = Math.max(0, Math.min(interval, rawWait));
        try {
          timer = safeClock.setTimeout(fire, wait);
        } catch {
          timer = undefined;
          fire();
        }
      }
    },
    flush() {
      clearPendingTimer();
      fire();
    },
    stop() {
      clearPendingTimer();
      pending = undefined;
    },
  };
}
