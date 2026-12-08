// Unclean tab exit detection (task obs-unclean-exit, design 08).
// Keeps a small "still running" marker in localStorage (refreshed at most once a second)
// and clears it on `pagehide`. On start-up, any marker left behind by a dead tab becomes
// one `session.unclean-exit` event through the normal obs record path.

import type { Hub } from '../hub.ts';
import { nowEpoch, obs } from '../recorder.ts';
import { scrubText } from '../scrub.ts';
import type { Sink } from '../sink.ts';

export const MARKER_PREFIX = 'arcward.obs.alive:';
export const HEARTBEAT_MS = 1000;

export interface UncleanExitMemory {
  jsHeapUsedBytes?: number;
  jsHeapTotalBytes?: number;
  jsHeapLimitBytes?: number;
  [metric: string]: number | undefined;
}

export interface UncleanExitMarker {
  v: 1;
  session: string;
  address: string;
  at: number;
  memory?: UncleanExitMemory;
}

/** Minimal Web Locks subset used to distinguish live sibling tabs from dead crashed tabs. */
export interface LockLike {
  request(
    name: string,
    options: { ifAvailable?: boolean },
    callback: (lock: unknown | null) => Promise<void> | void,
  ): Promise<void>;
}

export interface UncleanExitOptions {
  /** Storage backing for markers (default: `globalThis.localStorage`). */
  storage?: Storage;
  /** Event target for `pagehide` / `pageshow` (default: `globalThis`). */
  target?: EventTarget;
  /** Web Locks API for multi-tab liveness checks (default: `navigator.locks`). */
  locks?: LockLike | null;
  /** Heartbeat period in ms. Enforced to at least 1000 ms in production (default: 1000). */
  intervalMs?: number;
  /** Clock returning epoch ms (default: `nowEpoch`). */
  now?: () => number;
  /** Unique per-tab marker id (default: random). */
  tabId?: string;
}

interface ChromePerformanceMemory {
  usedJSHeapSize: number;
  totalJSHeapSize: number;
  jsHeapSizeLimit: number;
}

function defaultStorage(): Storage | undefined {
  try {
    return globalThis.localStorage;
  } catch {
    return undefined;
  }
}

function defaultLocks(): LockLike | undefined {
  const nav = globalThis.navigator as { locks?: LockLike } | undefined;
  return nav?.locks;
}

function makeTabId(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === 'function') return c.randomUUID();
  return `${Math.floor(nowEpoch()).toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
}

/** Parses and validates a stored marker. Returns undefined for corrupt or unknown shapes. */
export function parseMarker(raw: string): UncleanExitMarker | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (typeof parsed !== 'object' || parsed === null) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) return undefined;
  if (typeof obj.session !== 'string' || obj.session.length === 0) return undefined;
  if (typeof obj.address !== 'string') return undefined;
  if (typeof obj.at !== 'number' || !Number.isFinite(obj.at)) return undefined;

  let memory: UncleanExitMemory | undefined;
  if (typeof obj.memory === 'object' && obj.memory !== null && !Array.isArray(obj.memory)) {
    const clean: UncleanExitMemory = {};
    let hasAny = false;
    for (const [k, v] of Object.entries(obj.memory as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        clean[k] = v;
        hasAny = true;
      }
    }
    if (hasAny) memory = clean;
  }

  return {
    v: 1,
    session: obj.session,
    address: obj.address,
    at: obj.at,
    ...(memory ? { memory } : {}),
  };
}

function readMemorySnapshot(tracked: Record<string, number>): UncleanExitMemory | undefined {
  let out: UncleanExitMemory | undefined;
  const perf = globalThis.performance as
    | (Performance & { memory?: ChromePerformanceMemory })
    | undefined;
  const m = perf?.memory;
  if (m && Number.isFinite(m.usedJSHeapSize)) {
    out = {
      jsHeapUsedBytes: m.usedJSHeapSize,
      jsHeapTotalBytes: m.totalJSHeapSize,
      jsHeapLimitBytes: m.jsHeapSizeLimit,
    };
  }
  for (const [k, v] of Object.entries(tracked)) {
    if (!out) out = {};
    out[k] = v;
  }
  return out;
}

/** Serialises and writes one heartbeat marker snapshot into `storage`. */
export function writeHeartbeatMarker(
  storage: Storage,
  key: string,
  session: string,
  address: string,
  at: number,
  trackedMem: Record<string, number>,
): void {
  const memory = readMemorySnapshot(trackedMem);
  const marker: UncleanExitMarker = {
    v: 1,
    session,
    address,
    at,
    ...(memory ? { memory } : {}),
  };
  safeSet(storage, key, JSON.stringify(marker));
}

function listMarkerKeys(storage: Storage, excludeKey: string): string[] {
  const keys: string[] = [];
  try {
    const len = storage.length;
    for (let i = 0; i < len; i++) {
      const k = storage.key(i);
      if (k?.startsWith(MARKER_PREFIX) && k !== excludeKey) keys.push(k);
    }
  } catch {
    // Storage unavailable or restricted.
  }
  return keys;
}

function safeGet(storage: Storage, key: string): string | null {
  try {
    return storage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(storage: Storage, key: string, value: string): void {
  try {
    storage.setItem(key, value);
  } catch {
    // QuotaExceededError / SecurityError must never break the page.
  }
}

function safeRemove(storage: Storage, key: string): void {
  try {
    storage.removeItem(key);
  } catch {
    // Ignore restricted storage errors.
  }
}

function emitUncleanExit(marker: UncleanExitMarker): void {
  obs.event('session.unclean-exit', {
    session: marker.session,
    address: scrubText(marker.address),
    at: marker.at,
    ...(marker.memory ? { memory: marker.memory } : {}),
  });
}

/**
 * Watches the current page for an unclean exit (crash or kill without `pagehide`).
 *
 * On start-up, inspects `localStorage` for any leftover marker from a dead prior session
 * and reports each as a `session.unclean-exit` event via `obs.event`. While running,
 * refreshes this tab's marker at most once per second and removes it on `pagehide`.
 *
 * Returns a stop function that cleans up timers, listeners, and the current marker.
 */
export function watchUncleanExit(hub: Hub, opts: UncleanExitOptions = {}): () => void {
  const storage = opts.storage ?? defaultStorage();
  if (!storage) return () => {};

  const target = opts.target ?? globalThis;
  const locks = opts.locks === null ? undefined : (opts.locks ?? defaultLocks());
  const intervalMs = Math.max(opts.intervalMs ?? HEARTBEAT_MS, HEARTBEAT_MS);
  const now = opts.now ?? nowEpoch;
  const tabId = opts.tabId ?? makeTabId();
  const myKey = `${MARKER_PREFIX}${tabId}`;

  let stopped = false;
  let hidden = false;
  let lastBeatAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setInterval> | undefined;
  let releaseLock: (() => void) | undefined;

  // Passively capture latest memory counter figures (e.g. `mem.ua.bytes`) emitted through obs.
  const trackedMem: Record<string, number> = {};
  const memSink: Sink = {
    name: 'unclean-exit-mem',
    write(records) {
      for (const r of records) {
        if (r.k === 'count' && r.n.startsWith('mem.') && Number.isFinite(r.v)) {
          trackedMem[r.n] = r.v;
        }
      }
    },
  };
  hub.addSink(memSink);

  function acquireOwnLock(): void {
    if (!locks || releaseLock) return;
    try {
      void locks
        .request(
          myKey,
          {},
          () =>
            new Promise<void>((resolve) => {
              if (stopped || hidden) {
                resolve();
                return;
              }
              releaseLock = () => {
                releaseLock = undefined;
                resolve();
              };
            }),
        )
        .catch(() => {});
    } catch {
      // Ignore lock acquisition errors.
    }
  }

  function dropOwnLock(): void {
    releaseLock?.();
  }

  function writeMarker(force = false): void {
    if (stopped || hidden) return;
    const t = Math.round(now());
    if (!force && t - lastBeatAt < intervalMs) return;
    lastBeatAt = t;
    writeHeartbeatMarker(
      storage as Storage,
      myKey,
      hub.ctx.session,
      hub.ctx.address,
      t,
      trackedMem,
    );
  }

  function startTimer(): void {
    if (timer !== undefined) return;
    timer = setInterval(() => writeMarker(false), intervalMs);
  }

  function stopTimer(): void {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function reportKeyIfOrphaned(key: string): void {
    const claimAndEmit = () => {
      if (stopped) return;
      const raw = safeGet(storage as Storage, key);
      if (raw === null) return;
      safeRemove(storage as Storage, key);
      const marker = parseMarker(raw);
      if (marker) emitUncleanExit(marker);
    };

    if (!locks) {
      claimAndEmit();
      return;
    }

    try {
      void locks
        .request(key, { ifAvailable: true }, (lock) => {
          // If lock is null, another live tab still holds this lock: not a crash.
          if (lock !== null) claimAndEmit();
        })
        .catch(() => {});
    } catch {
      claimAndEmit();
    }
  }

  // Snapshot leftover keys before writing our own marker.
  const leftoverKeys = listMarkerKeys(storage, myKey);
  acquireOwnLock();
  writeMarker(true);
  startTimer();

  for (const key of leftoverKeys) {
    reportKeyIfOrphaned(key);
  }

  const onPageHide = () => {
    hidden = true;
    stopTimer();
    safeRemove(storage, myKey);
    dropOwnLock();
  };

  const onPageShow = (ev: Event) => {
    if (stopped) return;
    if ((ev as PageTransitionEvent).persisted) {
      hidden = false;
      acquireOwnLock();
      writeMarker(true);
      startTimer();
    }
  };

  target.addEventListener('pagehide', onPageHide);
  target.addEventListener('pageshow', onPageShow);

  return () => {
    if (stopped) return;
    stopped = true;
    hidden = true;
    stopTimer();
    target.removeEventListener('pagehide', onPageHide);
    target.removeEventListener('pageshow', onPageShow);
    hub.removeSink(memSink);
    safeRemove(storage, myKey);
    dropOwnLock();
  };
}
