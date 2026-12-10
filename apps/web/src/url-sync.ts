// Keeps the address bar on the place you are looking at (07), without adding history.
// Writes at most once per `minIntervalMs`; the latest view always gets written in the end.

export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(id: unknown): void;
}

export const realClock: Clock = {
  now: () => (typeof performance !== 'undefined' ? performance.now() : Date.now()),
  setTimeout: (fn, ms) => {
    const id = setTimeout(fn, ms);
    (id as { unref?: () => void }).unref?.();
    return id;
  },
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
  try {
    const t = clock.now();
    return Number.isFinite(t) ? t : fallback;
  } catch {
    return fallback;
  }
}

function resolveClock(clock: Clock | null | undefined): Clock {
  if (!clock || typeof clock !== 'object') return realClock;
  return {
    now: typeof clock.now === 'function' ? () => clock.now() : realClock.now,
    setTimeout:
      typeof clock.setTimeout === 'function'
        ? (fn, ms) => clock.setTimeout(fn, ms)
        : realClock.setTimeout,
    clearTimeout:
      typeof clock.clearTimeout === 'function'
        ? (id) => clock.clearTimeout(id)
        : realClock.clearTimeout,
  };
}

/** Leading and trailing throttle: the first value is written at once, then at most one per interval. */
export function throttle<T>(
  write: (value: T) => void,
  minIntervalMs: number,
  clock: Clock = realClock,
): Throttle<T> {
  const safeWrite = typeof write === 'function' ? write : undefined;
  const safeClock = resolveClock(clock);
  const interval = Number.isFinite(minIntervalMs)
    ? Math.min(MAX_TIMEOUT_MS, Math.max(0, minIntervalMs))
    : 0;
  let last = Number.NEGATIVE_INFINITY;
  let lastFiniteNow = 0;
  let pending: { value: T } | undefined;
  let timer: unknown;
  let stopped = false;

  const clearPendingTimer = (): void => {
    const active = timer;
    timer = undefined;
    if (active === undefined) return;
    try {
      safeClock.clearTimeout(active);
    } catch {
      // Isolate timer teardown errors so flush()/stop() always complete.
    }
  };

  const fire = (): void => {
    timer = undefined;
    if (stopped || !pending) return;
    const { value } = pending;
    pending = undefined;
    const now = safeClockNow(safeClock, lastFiniteNow);
    lastFiniteNow = now;
    last = now;
    if (!safeWrite) return;
    try {
      safeWrite(value);
    } catch {
      // Isolate write errors (e.g. opaque-origin SecurityError on history.replaceState).
    }
  };

  return {
    push(value) {
      if (stopped) return;
      pending = { value };
      if (timer !== undefined) return;
      const now = safeClockNow(safeClock, lastFiniteNow);
      lastFiniteNow = now;
      if (Number.isFinite(last) && now < last) {
        // Rebase on backward clock jumps so URL syncing never stalls past `interval`.
        last = Number.NEGATIVE_INFINITY;
      }
      const rawWait = last + interval - now;
      if (!Number.isFinite(rawWait) || rawWait <= 0) {
        fire();
      } else {
        const wait = Math.min(interval, rawWait);
        try {
          timer = safeClock.setTimeout(fire, wait);
        } catch {
          timer = undefined;
          fire();
        }
      }
    },
    flush() {
      if (stopped) return;
      clearPendingTimer();
      fire();
    },
    stop() {
      if (stopped) return;
      stopped = true;
      clearPendingTimer();
      pending = undefined;
    },
  };
}
