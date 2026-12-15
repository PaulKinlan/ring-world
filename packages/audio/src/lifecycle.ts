// Shared lifecycle teardown and context-wide playbackStats underrun monitoring for audio worklets.
import { obs } from '@arcward/obs';

export { addTrustedAudioWorkletModule } from './trusted-worklet.ts';

/** How often `AudioContext.playbackStats.underrunEvents` is polled (the browser updates it ~1 Hz). */
export const UNDERRUN_POLL_MS = 1000;

export interface PlaybackUnderrunStats {
  readonly underrunEvents: number;
}

export interface ContextUnderrunTracker {
  readonly measured: boolean;
  readonly underruns: number | null;
  start(): boolean;
  sync(): void;
  stop(): void;
  reset(nextCtx: BaseAudioContext | null | undefined): void;
}

interface InternalTrackerEntry {
  syncLocal(): void;
}

interface SharedContextUnderrunMonitor {
  readonly trackers: Set<InternalTrackerEntry>;
  base: number;
  total: number;
  timer: ReturnType<typeof setInterval> | undefined;
  poll(syncTrackers?: boolean): void;
  add(entry: InternalTrackerEntry, stats: PlaybackUnderrunStats, pollMs: number): void;
  remove(entry: InternalTrackerEntry): void;
}

const sharedUnderrunMonitors = new WeakMap<BaseAudioContext, SharedContextUnderrunMonitor>();

function safeBaseCount(rawEvents: number): number {
  return Number.isFinite(rawEvents) && rawEvents > 0 ? rawEvents : 0;
}

/** Reads Chrome's `AudioContext.playbackStats` safely when supported by the host context. */
export function readPlaybackUnderrunStats(
  ctx: BaseAudioContext | null | undefined,
): PlaybackUnderrunStats | null {
  if (!ctx) return null;
  try {
    const s = (ctx as { playbackStats?: { underrunEvents?: unknown } }).playbackStats;
    return s && typeof s.underrunEvents === 'number' ? (s as PlaybackUnderrunStats) : null;
  } catch {
    return null;
  }
}

/** Computes sanitized non-negative underrun totals and deltas from host `playbackStats`. */
export function nextUnderrunDelta(
  rawEvents: number,
  base: number,
  prevTotal: number,
): { total: number; delta: number } {
  const safePrev = Number.isFinite(prevTotal) && prevTotal > 0 ? prevTotal : 0;
  if (!Number.isFinite(rawEvents)) return { total: safePrev, delta: 0 };
  const safeBase = Number.isFinite(base) && base > 0 ? base : 0;
  const total = Math.max(0, rawEvents - safeBase);
  const delta = total - safePrev;
  return { total, delta: Math.max(delta, 0) };
}

function getOrCreateSharedMonitor(
  ctx: BaseAudioContext,
  initialStats: PlaybackUnderrunStats,
): SharedContextUnderrunMonitor {
  const existing = sharedUnderrunMonitors.get(ctx);
  if (existing) return existing;

  const monitor: SharedContextUnderrunMonitor = {
    trackers: new Set(),
    base: safeBaseCount(initialStats.underrunEvents),
    total: 0,
    timer: undefined,
    poll(syncTrackers = true) {
      const live = readPlaybackUnderrunStats(ctx);
      if (!live) return;
      const { total, delta } = nextUnderrunDelta(live.underrunEvents, monitor.base, monitor.total);
      if (delta > 0) {
        try {
          obs.count('audio.underruns', delta);
          obs.event('audio.underrun', { events: delta, total, source: 'context' });
        } catch {
          // Isolate telemetry failures during underrun polling.
        }
      }
      monitor.total = total;
      if (syncTrackers) {
        for (const entry of monitor.trackers) {
          entry.syncLocal();
        }
      }
    },
    add(entry, currentStats, pollMs) {
      if (monitor.trackers.size === 0) {
        monitor.base = safeBaseCount(currentStats.underrunEvents);
        monitor.total = 0;
      }
      monitor.trackers.add(entry);
      if (monitor.timer === undefined) {
        monitor.timer = setInterval(() => {
          monitor.poll(true);
        }, pollMs);
        (monitor.timer as unknown as { unref?: () => void }).unref?.();
      }
    },
    remove(entry) {
      monitor.trackers.delete(entry);
      if (monitor.trackers.size === 0) {
        if (monitor.timer !== undefined) {
          clearInterval(monitor.timer);
          monitor.timer = undefined;
        }
        if (sharedUnderrunMonitors.get(ctx) === monitor) {
          sharedUnderrunMonitors.delete(ctx);
        }
      }
    },
  };
  sharedUnderrunMonitors.set(ctx, monitor);
  return monitor;
}

/**
 * Creates a per-engine underrun tracker backed by one ref-counted `setInterval` poller per
 * `BaseAudioContext`, eliminating duplicate timers and N-counted `audio.underrun` events.
 */
export function createContextUnderrunTracker(
  initialCtx: BaseAudioContext | null | undefined,
  pollMs: number = UNDERRUN_POLL_MS,
): ContextUnderrunTracker {
  let targetCtx: BaseAudioContext | null = initialCtx ?? null;
  let initialStats = readPlaybackUnderrunStats(targetCtx);
  let measured = initialStats !== null;
  let underruns: number | null = initialStats ? 0 : null;
  let base = initialStats ? safeBaseCount(initialStats.underrunEvents) : 0;
  let activeMonitor: SharedContextUnderrunMonitor | null = null;

  const syncLocal = () => {
    const live = readPlaybackUnderrunStats(targetCtx);
    if (!live) return;
    measured = true;
    const { total } = nextUnderrunDelta(live.underrunEvents, base, underruns ?? 0);
    underruns = total;
  };

  const entry: InternalTrackerEntry = { syncLocal };

  const stop = () => {
    if (activeMonitor) {
      activeMonitor.poll(false);
      syncLocal();
      activeMonitor.remove(entry);
      activeMonitor = null;
    } else if (measured) {
      syncLocal();
    }
  };

  return {
    get measured() {
      return measured;
    },
    get underruns() {
      return underruns;
    },
    start() {
      const live = readPlaybackUnderrunStats(targetCtx);
      if (!live) {
        if (activeMonitor) {
          activeMonitor.remove(entry);
          activeMonitor = null;
        }
        measured = false;
        underruns = null;
        base = 0;
        return false;
      }
      measured = true;
      base = safeBaseCount(live.underrunEvents);
      underruns = 0;
      if (activeMonitor) {
        activeMonitor.remove(entry);
      }
      activeMonitor = getOrCreateSharedMonitor(targetCtx as BaseAudioContext, live);
      activeMonitor.add(entry, live, pollMs);
      return true;
    },
    sync() {
      if (activeMonitor) {
        activeMonitor.poll(false);
      }
      if (measured) {
        syncLocal();
      }
    },
    stop,
    reset(nextCtx) {
      stop();
      targetCtx = nextCtx ?? null;
      initialStats = readPlaybackUnderrunStats(targetCtx);
      measured = initialStats !== null;
      underruns = initialStats ? 0 : null;
      base = initialStats ? safeBaseCount(initialStats.underrunEvents) : 0;
    },
  };
}

/**
 * Tears down an `AudioWorkletNode` and master `GainNode` safely so an error in one Web Audio
 * call (for example a closed port or already-disconnected node) never leaks remaining cleanup.
 */
export function safeTeardownWorklet(
  current: AudioWorkletNode | null,
  output: GainNode | null | undefined,
  disconnectOutput: boolean,
  sendStop: boolean,
): void {
  if (current) {
    let port: MessagePort | null = null;
    try {
      port = current.port ?? null;
    } catch {
      // Accessing .port can throw on a torn-down/hostile node proxy.
    }
    if (port) {
      if (sendStop) {
        try {
          port.postMessage({ type: 'stop' });
        } catch {
          // Port may already be closed or detached during error teardown.
        }
      }
      try {
        port.onmessage = null;
      } catch {
        // Ignore non-writable port handlers during teardown.
      }
      try {
        port.close();
      } catch {
        // Ignore closed/unclosable MessagePort errors on teardown.
      }
    }
    try {
      current.onprocessorerror = null;
    } catch {
      // Ignore non-writable handler on torn-down nodes.
    }
    try {
      current.disconnect();
    } catch {
      // Ignore InvalidStateError if the worklet node was already disconnected.
    }
  }
  if (disconnectOutput && output) {
    try {
      output.disconnect();
    } catch {
      // Ignore InvalidStateError if the output gain was already disconnected.
    }
  }
}
