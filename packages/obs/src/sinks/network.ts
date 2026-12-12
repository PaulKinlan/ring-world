// Sends ObsBatch JSON to the collector: fetch(keepalive) on the timer, sendBeacon on
// page hide (plan section 10). Records are grouped by the context they were made under,
// so a batch never carries an address from after its records.
import { OBS_MAX_BATCH_BYTES, type ObsContext, type ObsRecord } from '@arcward/core';
import { type NextBatchResult, splitBatches, takeNextBatch, utf8Length } from '../batch.ts';
import type { Sink } from '../sink.ts';

/** Records held while the network is slow; beyond this the oldest non-errors go. */
export const NETWORK_BUFFER_MAX = 20000;
/** After an error, send within this many ms rather than waiting for the timer. */
const ERROR_FLUSH_MS = 1000;
/** Initial backoff after a transient network failure before exponential doubling. */
export const NETWORK_FAILURE_BACKOFF_MS = 1000;
/** After a 429 or 503 with no usable Retry-After, wait this long before sending again. */
export const NETWORK_BACKOFF_MS = 30_000;
/** Never wait longer than this, whatever Retry-After or failure streak says. */
export const NETWORK_MAX_BACKOFF_MS = 5 * 60_000;

export interface NetworkSinkOptions {
  endpoint: string;
  fetch?: typeof fetch;
  beacon?: (url: string, body: string) => boolean;
  maxBytes?: number;
  /** Clock for the back-off, ms. Default performance.now. */
  now?: () => number;
}

interface Group {
  ctx: ObsContext;
  records: ObsRecord[];
  nonErrors: number;
}

export interface NetworkSink extends Sink {
  /** Bodies that failed or records dropped so far; reported as `obs.net.*` counts. */
  readonly stats: { sent: number; failed: number; dropped: number };
  /** Resolves when the outbox is drained and no request is in flight. For tests. */
  idle(): Promise<void>;
}

function defaultBeacon(url: string, body: string): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.sendBeacon !== 'function') {
    return false;
  }
  return navigator.sendBeacon(url, new Blob([body], { type: 'application/json' }));
}

function isOffline(): boolean {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch {
    return false;
  }
}

export function networkSink(opts: NetworkSinkOptions): NetworkSink {
  const doFetch: typeof fetch | undefined =
    typeof opts.fetch === 'function'
      ? opts.fetch
      : typeof globalThis.fetch === 'function'
        ? globalThis.fetch.bind(globalThis)
        : undefined;
  const beacon = typeof opts.beacon === 'function' ? opts.beacon : defaultBeacon;
  const maxBytes =
    typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0
      ? Math.floor(opts.maxBytes)
      : OBS_MAX_BATCH_BYTES;
  let groups: Group[] = [];
  let held = 0;
  let errorTimer: ReturnType<typeof setTimeout> | undefined;
  const stats = { sent: 0, failed: 0, dropped: 0 };
  const now =
    typeof opts.now === 'function'
      ? opts.now
      : () =>
          typeof performance !== 'undefined' && typeof performance.now === 'function'
            ? performance.now()
            : Date.now();
  function safeNow(): number {
    try {
      const t = now();
      return Number.isFinite(t) ? t : Number.NaN;
    } catch {
      return Number.NaN;
    }
  }
  /**
   * When the collector says it is busy (429, 503) or transient network failures occur,
   * nothing more is sent until this time: the rest of the outbox stays queued (bounded
   * by `trim`) for a later flush, so one busy/offline answer never turns into a burst
   * of further rejected requests (issue #145, #5377).
   */
  let backoffSetAt = Number.NEGATIVE_INFINITY;
  let backoffUntil = Number.NEGATIVE_INFINITY;
  let backoffReason: 'server' | 'network' | undefined;
  let failureStreak = 0;
  let onlineEpoch = 0;

  function clearErrorTimer(): void {
    if (errorTimer !== undefined) clearTimeout(errorTimer);
    errorTimer = undefined;
  }

  function clearBackoff(resetStreak = true): void {
    backoffSetAt = Number.NEGATIVE_INFINITY;
    backoffUntil = Number.NEGATIVE_INFINITY;
    backoffReason = undefined;
    if (resetStreak) failureStreak = 0;
  }

  function applyBackoff(ms: number, reason: 'server' | 'network'): void {
    const t = safeNow();
    if (!Number.isFinite(t)) return;
    if (t < backoffSetAt || t >= backoffUntil) clearBackoff(false);
    const clamped = Math.min(Math.max(0, ms), NETWORK_MAX_BACKOFF_MS);
    backoffSetAt = t;
    backoffUntil = Math.max(backoffUntil, t + clamped);
    if (backoffReason !== 'server' || reason === 'server') backoffReason = reason;
  }

  function recordFailureBackoff(): void {
    failureStreak++;
    // Cap exponent shift so extended offline streaks stay finite before clamping.
    const exp = Math.min(failureStreak - 1, 16);
    applyBackoff(NETWORK_FAILURE_BACKOFF_MS * 2 ** exp, 'network');
  }

  function trim(): void {
    // Pass 1: drop non-errors from the oldest groups first, pruning emptied groups.
    for (let i = 0; i < groups.length && held > NETWORK_BUFFER_MAX; ) {
      const g = groups[i] as Group;
      if (g.nonErrors === 0) {
        if (g.records.length === 0) groups.splice(i, 1);
        else i++;
        continue;
      }
      const before = g.records.length;
      g.records = g.records.filter((r) => r.k === 'error');
      const removed = before - g.records.length;
      g.nonErrors = 0;
      held -= removed;
      stats.dropped += removed;
      if (g.records.length === 0) groups.splice(i, 1);
      else i++;
    }
    // Pass 2: if errors alone still exceed NETWORK_BUFFER_MAX, evict oldest errors first.
    while (held > NETWORK_BUFFER_MAX && groups.length > 0) {
      const g = groups[0] as Group;
      const excess = held - NETWORK_BUFFER_MAX;
      if (g.records.length <= excess) {
        held -= g.records.length;
        stats.dropped += g.records.length;
        groups.shift();
      } else {
        g.records.splice(0, excess);
        held -= excess;
        stats.dropped += excess;
      }
    }
  }

  /**
   * Requests go one at a time, because the 64 KB keepalive quota is shared by all in
   * flight. Unsent records stay in `groups` (bounded by `trim`) until their request
   * starts, so page hide can still beacon them and nothing is sent twice.
   */
  let inFlight: Promise<void> | undefined;
  let draining = false;
  let closed = false;

  function post(body: string): Promise<void> {
    if (!doFetch) {
      stats.failed++;
      draining = false;
      return Promise.resolve();
    }
    const reqEpoch = onlineEpoch;
    let req: Promise<Response>;
    try {
      req = doFetch(opts.endpoint, {
        method: 'POST',
        body,
        keepalive: true,
        headers: { 'content-type': 'application/json' },
      });
    } catch {
      stats.failed++;
      draining = false;
      return Promise.resolve();
    }
    if (!req || typeof req.then !== 'function') {
      stats.failed++;
      draining = false;
      return Promise.resolve();
    }
    return req.then(
      (res) => {
        if (!res || typeof res !== 'object') {
          stats.failed++;
          draining = false;
          return;
        }
        if (res.ok) {
          stats.sent++;
          clearBackoff(true);
          return;
        }
        stats.failed++;
        if (res.status === 429 || res.status === 503) {
          let rawAfter: string | null = null;
          try {
            rawAfter = res.headers?.get?.('retry-after') ?? null;
          } catch {
            rawAfter = null;
          }
          const after = rawAfter === null ? Number.NaN : Number(rawAfter);
          const ms =
            Number.isFinite(after) && after > 0
              ? Math.min(after * 1000, NETWORK_MAX_BACKOFF_MS)
              : NETWORK_BACKOFF_MS;
          applyBackoff(ms, 'server');
          draining = false;
        } else if (res.status >= 500) {
          if (!isOffline() && reqEpoch === onlineEpoch) recordFailureBackoff();
          draining = false;
        }
      },
      () => {
        stats.failed++;
        if (!isOffline() && reqEpoch === onlineEpoch) recordFailureBackoff();
        draining = false;
      },
    );
  }

  /** Takes the next body off the front of the outbox, or undefined when it is empty. */
  function next(): string | undefined {
    while (groups.length > 0) {
      const g = groups[0];
      if (!g || g.records.length === 0) {
        groups.shift();
        continue;
      }
      let r: NextBatchResult;
      try {
        r = takeNextBatch(g.ctx, g.records, maxBytes);
      } catch {
        // One bad group must not block the others.
        stats.dropped += g.records.length;
        held -= g.records.length;
        groups.shift();
        continue;
      }
      for (let i = 0; i < r.consumed; i++) {
        if (g.records[i]?.k !== 'error' && g.nonErrors > 0) g.nonErrors--;
      }
      g.records.splice(0, r.consumed);
      held -= r.consumed;
      stats.dropped += r.dropped;
      if (g.records.length === 0) groups.shift();
      if (r.body === undefined) continue;
      return r.body;
    }
    return undefined;
  }

  function pump(): void {
    if (closed || inFlight || !draining) return;
    if (isOffline()) {
      draining = false;
      return;
    }
    const t = safeNow();
    if (Number.isFinite(t)) {
      if (t < backoffSetAt) {
        // Non-monotonic clock jump backward: clear stale backoff so sending does not stall.
        clearBackoff(true);
      } else if (t < backoffUntil) {
        draining = false;
        return;
      }
    }
    const body = next();
    if (body === undefined) {
      draining = false;
      return;
    }
    const finish = () => {
      inFlight = undefined;
      pump();
    };
    inFlight = post(body).then(finish, finish);
  }

  function send(final: boolean): void {
    clearErrorTimer();
    if (!final) {
      draining = true;
      pump();
      return;
    }
    // Page hide: there is no later. Everything not yet started goes by beacon. Beacons
    // share one quota of about 64 KB, so errors go first, then the rest while it fits.
    // While offline, suppress futile beacon requests; keep queued records on visibility
    // hides while still open, and release buffer on close().
    draining = false;
    if (isOffline()) {
      if (closed) {
        groups = [];
        held = 0;
      }
      return;
    }
    const gs = groups;
    groups = [];
    held = 0;
    const bodiesOf = (pick: (r: ObsRecord) => boolean): string[] => {
      const out: string[] = [];
      for (const g of gs) {
        const recs = g.records.filter(pick);
        if (recs.length === 0) continue;
        try {
          const r = splitBatches(g.ctx, recs, maxBytes);
          stats.dropped += r.dropped;
          out.push(...r.bodies);
        } catch {
          stats.dropped += recs.length;
        }
      }
      return out;
    };
    let budget = maxBytes;
    for (const body of [...bodiesOf((r) => r.k === 'error'), ...bodiesOf((r) => r.k !== 'error')]) {
      const len = utf8Length(body);
      if (len > budget) {
        stats.failed++;
        continue;
      }
      let ok = false;
      try {
        ok = beacon(opts.endpoint, body);
      } catch {
        ok = false;
      }
      if (!ok) {
        stats.failed++;
        continue;
      }
      budget -= len;
      stats.sent++;
    }
  }

  const onOnline = (): void => {
    if (closed || isOffline()) return;
    onlineEpoch++;
    failureStreak = 0;
    if (backoffReason === 'network') {
      clearBackoff(true);
    }
    if (groups.length > 0) send(false);
  };
  const onOffline = (): void => {
    clearErrorTimer();
    draining = false;
  };
  let attachedOnline = false;
  let attachedOffline = false;
  function teardownListeners(): void {
    if (typeof globalThis.removeEventListener !== 'function') {
      attachedOnline = false;
      attachedOffline = false;
      return;
    }
    try {
      if (attachedOnline) globalThis.removeEventListener('online', onOnline);
      if (attachedOffline) globalThis.removeEventListener('offline', onOffline);
    } catch {
      // Ignore listener removal errors during shutdown.
    } finally {
      attachedOnline = false;
      attachedOffline = false;
    }
  }
  try {
    if (typeof globalThis.addEventListener === 'function') {
      globalThis.addEventListener('online', onOnline);
      attachedOnline = true;
      globalThis.addEventListener('offline', onOffline);
      attachedOffline = true;
    }
  } catch {
    // Ignore restricted environments without standard EventTarget listeners.
  }

  return {
    name: 'network',
    stats,
    async idle() {
      while (inFlight) await inFlight;
    },
    write(records, ctx) {
      if (closed || !Array.isArray(records) || records.length === 0) return;
      let g = groups[groups.length - 1];
      if (!g || g.ctx !== ctx) {
        g = { ctx, records: [], nonErrors: 0 };
        groups.push(g);
      }
      let hasError = false;
      let added = 0;
      for (const r of records) {
        if (!r || typeof r !== 'object') continue;
        g.records.push(r);
        added++;
        if (r.k === 'error') hasError = true;
        else g.nonErrors++;
      }
      if (added === 0) {
        if (g.records.length === 0) groups.pop();
        return;
      }
      held += added;
      if (held > NETWORK_BUFFER_MAX) trim();
      if (hasError && errorTimer === undefined && !isOffline()) {
        errorTimer = setTimeout(() => {
          errorTimer = undefined;
          if (!closed && !isOffline()) send(false);
        }, ERROR_FLUSH_MS);
        (errorTimer as { unref?: () => void }).unref?.();
      }
    },
    flush(final) {
      if (closed) return;
      send(final);
    },
    close() {
      if (closed) return;
      closed = true;
      clearErrorTimer();
      teardownListeners();
      send(true);
    },
  };
}
