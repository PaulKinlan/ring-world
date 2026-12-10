// Shared single-rAF main-thread scheduler (`m2-world` Rank #5):
// Collapses per-feature `requestAnimationFrame` loops (`thermal-plumes`, `sky-trails`,
// `warp-streaks`, `rim-aurora`, `fauna`, `weather`, etc.) into ONE `requestAnimationFrame`
// loop per `Window`, automatically pausing on `document.hidden` / `visibilityState === 'hidden'`
// and cancelling immediately when zero active subscribers remain.

export type SharedRafWindowLike = Pick<Window, 'requestAnimationFrame' | 'cancelAnimationFrame'>;

export type SharedRafDocLike = {
  readonly hidden?: boolean;
  readonly visibilityState?: DocumentVisibilityState | string;
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
};

export type SharedRafCallback = (nowMs: number, dtMs: number) => void;

export interface SharedRafSubscribeOptions {
  readonly win?: SharedRafWindowLike | null;
  readonly doc?: SharedRafDocLike | null;
  /** Minimum interval in ms between invocations of `callback` (`0` = every animation frame). */
  readonly intervalMs?: number;
  /** Start paused until `resume()` is called. */
  readonly startPaused?: boolean;
}

export interface SharedRafHandle {
  pause(): void;
  resume(): void;
  dispose(): void;
  readonly active: boolean;
}

export interface SharedRafStats {
  readonly subscriberCount: number;
  readonly activeCount: number;
  readonly running: boolean;
  readonly frameCount: number;
}

interface SubscriberEntry {
  readonly callback: SharedRafCallback;
  readonly doc: SharedRafDocLike | null;
  readonly intervalMs: number;
  paused: boolean;
  disposed: boolean;
  hasRun: boolean;
  lastRunMs: number;
}

interface DocVisibilityWatch {
  refs: number;
  readonly listener: EventListener;
}

interface WindowScheduler {
  readonly win: SharedRafWindowLike;
  readonly entries: Set<SubscriberEntry>;
  readonly docWatches: Map<SharedRafDocLike, DocVisibilityWatch>;
  snapshot: SubscriberEntry[];
  dirty: boolean;
  rafId: number | null;
  frameCount: number;
  dispatching: boolean;
  sync(): void;
}

const schedulers = new WeakMap<object, WindowScheduler>();

function isDocHidden(doc: SharedRafDocLike | null): boolean {
  if (!doc) return false;
  try {
    return doc.hidden === true || doc.visibilityState === 'hidden';
  } catch {
    return false;
  }
}

function normalizeIntervalMs(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(3_600_000, raw);
}

function getOrCreateScheduler(win: SharedRafWindowLike): WindowScheduler {
  const existing = schedulers.get(win as object);
  if (existing) return existing;

  const scheduler: WindowScheduler = {
    win,
    entries: new Set(),
    docWatches: new Map(),
    snapshot: [],
    dirty: false,
    rafId: null,
    frameCount: 0,
    dispatching: false,
    sync() {
      let hasRunnable = false;
      for (const entry of scheduler.entries) {
        if (!entry.disposed && !entry.paused && !isDocHidden(entry.doc)) {
          hasRunnable = true;
          break;
        }
      }
      if (!hasRunnable) {
        if (scheduler.rafId !== null) {
          const id = scheduler.rafId;
          scheduler.rafId = null;
          if (typeof scheduler.win.cancelAnimationFrame === 'function') {
            try {
              scheduler.win.cancelAnimationFrame(id);
            } catch {
              // Isolate stub/teardown cancelAnimationFrame throws.
            }
          }
        }
        return;
      }
      if (scheduler.rafId === null && !scheduler.dispatching) {
        scheduleNext();
      }
    },
  };

  const scheduleNext = (): void => {
    if (scheduler.rafId !== null) return;
    if (typeof scheduler.win.requestAnimationFrame !== 'function') return;
    try {
      scheduler.rafId = scheduler.win.requestAnimationFrame(onFrame);
    } catch {
      scheduler.rafId = null;
    }
  };

  const onFrame = (frameMs: number): void => {
    scheduler.rafId = null;
    const nowMs = typeof frameMs === 'number' && Number.isFinite(frameMs) ? frameMs : 0;
    scheduler.frameCount += 1;
    if (scheduler.dirty) {
      scheduler.snapshot = Array.from(scheduler.entries);
      scheduler.dirty = false;
    }
    const list = scheduler.snapshot;
    scheduler.dispatching = true;
    try {
      for (let i = 0; i < list.length; i++) {
        const entry = list[i];
        if (!entry || entry.disposed || entry.paused || isDocHidden(entry.doc)) continue;
        const dtMs = entry.hasRun ? Math.max(0, nowMs - entry.lastRunMs) : 0;
        if (entry.intervalMs > 0 && entry.hasRun) {
          const elapsed = nowMs - entry.lastRunMs;
          if (elapsed >= 0 && elapsed < entry.intervalMs) continue;
        }
        entry.hasRun = true;
        entry.lastRunMs = nowMs;
        try {
          entry.callback(nowMs, dtMs);
        } catch {
          // Isolate one throwing subscriber so sibling rAF callbacks continue smoothly.
        }
      }
    } finally {
      scheduler.dispatching = false;
    }
    scheduler.sync();
  };

  schedulers.set(win as object, scheduler);
  return scheduler;
}

function attachDocWatch(scheduler: WindowScheduler, doc: SharedRafDocLike | null): void {
  if (!doc || typeof doc.addEventListener !== 'function') return;
  const existing = scheduler.docWatches.get(doc);
  if (existing) {
    existing.refs += 1;
    return;
  }
  const listener: EventListener = () => {
    scheduler.sync();
  };
  try {
    doc.addEventListener('visibilitychange', listener);
    scheduler.docWatches.set(doc, { refs: 1, listener });
  } catch {
    // Isolate non-standard document mocks.
  }
}

function detachDocWatch(scheduler: WindowScheduler, doc: SharedRafDocLike | null): void {
  if (!doc) return;
  const existing = scheduler.docWatches.get(doc);
  if (!existing) return;
  existing.refs -= 1;
  if (existing.refs <= 0) {
    scheduler.docWatches.delete(doc);
    if (typeof doc.removeEventListener === 'function') {
      try {
        doc.removeEventListener('visibilitychange', existing.listener);
      } catch {
        // Isolate non-standard document mocks.
      }
    }
  }
}

/**
 * Subscribes a callback to the per-window shared `requestAnimationFrame` loop.
 * Returns an idempotent handle with `pause()`, `resume()`, and `dispose()`.
 */
export function subscribeSharedRaf(
  callback: SharedRafCallback,
  opts: SharedRafSubscribeOptions = {},
): SharedRafHandle {
  const safeOpts: SharedRafSubscribeOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const win =
    safeOpts.win !== undefined
      ? safeOpts.win
      : typeof window !== 'undefined'
        ? (window as SharedRafWindowLike)
        : null;
  const doc =
    safeOpts.doc !== undefined
      ? safeOpts.doc
      : typeof document !== 'undefined'
        ? (document as SharedRafDocLike)
        : null;

  if (typeof callback !== 'function' || !win || typeof win.requestAnimationFrame !== 'function') {
    return {
      pause() {},
      resume() {},
      dispose() {},
      get active() {
        return false;
      },
    };
  }

  const scheduler = getOrCreateScheduler(win);
  const entry: SubscriberEntry = {
    callback,
    doc,
    intervalMs: normalizeIntervalMs(safeOpts.intervalMs),
    paused: Boolean(safeOpts.startPaused),
    disposed: false,
    hasRun: false,
    lastRunMs: 0,
  };

  scheduler.entries.add(entry);
  scheduler.dirty = true;
  attachDocWatch(scheduler, doc);
  scheduler.sync();

  return {
    get active(): boolean {
      return !entry.disposed && !entry.paused;
    },
    pause(): void {
      if (entry.disposed || entry.paused) return;
      entry.paused = true;
      scheduler.sync();
    },
    resume(): void {
      if (entry.disposed || !entry.paused) return;
      entry.paused = false;
      entry.hasRun = false;
      scheduler.sync();
    },
    dispose(): void {
      if (entry.disposed) return;
      entry.disposed = true;
      entry.paused = true;
      scheduler.entries.delete(entry);
      scheduler.dirty = true;
      detachDocWatch(scheduler, entry.doc);
      scheduler.sync();
      if (scheduler.entries.size === 0) {
        scheduler.snapshot = [];
        scheduler.dirty = false;
      }
    },
  };
}

/** Returns live diagnostic counts for a window's shared rAF scheduler. */
export function getSharedRafStats(win?: SharedRafWindowLike | null): SharedRafStats {
  const target =
    win !== undefined
      ? win
      : typeof window !== 'undefined'
        ? (window as SharedRafWindowLike)
        : null;
  if (!target) {
    return { subscriberCount: 0, activeCount: 0, running: false, frameCount: 0 };
  }
  const scheduler = schedulers.get(target as object);
  if (!scheduler) {
    return { subscriberCount: 0, activeCount: 0, running: false, frameCount: 0 };
  }
  let activeCount = 0;
  for (const entry of scheduler.entries) {
    if (!entry.disposed && !entry.paused) activeCount += 1;
  }
  return {
    subscriberCount: scheduler.entries.size,
    activeCount,
    running: scheduler.rafId !== null,
    frameCount: scheduler.frameCount,
  };
}
