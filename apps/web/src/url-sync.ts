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

/** Leading and trailing throttle: the first value is written at once, then at most one per interval. */
export function throttle<T>(
  write: (value: T) => void,
  minIntervalMs: number,
  clock: Clock = realClock,
): Throttle<T> {
  const interval = Number.isFinite(minIntervalMs) ? Math.max(0, minIntervalMs) : 0;
  let last = Number.NEGATIVE_INFINITY;
  let pending: { value: T } | undefined;
  let timer: unknown;

  const fire = (): void => {
    timer = undefined;
    if (!pending) return;
    const { value } = pending;
    pending = undefined;
    last = clock.now();
    write(value);
  };

  return {
    push(value) {
      pending = { value };
      if (timer !== undefined) return;
      const wait = last + interval - clock.now();
      if (wait <= 0) fire();
      else timer = clock.setTimeout(fire, wait);
    },
    flush() {
      if (timer !== undefined) clock.clearTimeout(timer);
      fire();
    },
    stop() {
      if (timer !== undefined) clock.clearTimeout(timer);
      timer = undefined;
      pending = undefined;
    },
  };
}
