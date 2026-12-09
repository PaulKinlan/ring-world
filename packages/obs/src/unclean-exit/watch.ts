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
/** Without Web Locks, a marker is considered dead only after missing at least 3 heartbeats. */
export const DEFAULT_STALE_MS = HEARTBEAT_MS * 3;

export interface UncleanExitMemory {
  jsHeapUsedBytes?: number;
  jsHeapTotalBytes?: number;
  jsHeapLimitBytes?: number;
  [metric: string]: number | undefined;
}

const MAX_REPLAY_CHARS = 3584;
const MAX_MEMORY_KEYS = 32;
const REPLAY_BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

function isSafeMetricKey(k: string): boolean {
  return k.length > 0 && k !== '__proto__' && k !== 'constructor' && k !== 'prototype';
}

function sanitizeReplay(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  if (raw.length === 0 || raw.length > MAX_REPLAY_CHARS) return undefined;
  if (!REPLAY_BASE64URL_RE.test(raw)) return undefined;
  return raw;
}

export interface UncleanExitMarker {
  v: 1;
  session: string;
  address: string;
  at: number;
  memory?: UncleanExitMemory;
  /** Optional sanitized base64url crash replay (`?flags=crash-replay` in dev/preview only). */
  replay?: string;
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
  /** Heartbeat period in ms. Clamped to >= 1000 ms so writes happen at most once a second. */
  intervalMs?: number;
  /**
   * Fallback staleness threshold in ms when Web Locks are unavailable (default: 3 * intervalMs).
   * Fresh markers younger than this are re-checked after `staleMs` so live sibling tabs are
   * never falsely reported as crashed.
   */
  staleMs?: number;
  /** Clock returning epoch ms (default: `nowEpoch`). */
  now?: () => number;
  /** Unique per-tab marker id (default: random). */
  tabId?: string;
  /**
   * Optional provider returning a compact sanitized base64url crash replay (`<= 3,584 B`).
   * Stored in the marker and emitted on `session.unclean-exit` ONLY when `attachCrashReplay`
   * is explicitly true (dev/preview `?flags=crash-replay`; never in production).
   */
  getCrashReplay?: () => string | undefined;
  /** Explicit opt-in gate for storing/emitting `replay` on unclean-exit markers. Default false. */
  attachCrashReplay?: boolean;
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
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (obj.v !== 1) return undefined;
  if (typeof obj.session !== 'string' || obj.session.length === 0 || obj.session.length > 256) {
    return undefined;
  }
  if (typeof obj.address !== 'string') return undefined;
  if (typeof obj.at !== 'number' || !Number.isFinite(obj.at)) return undefined;

  let memory: UncleanExitMemory | undefined;
  if (typeof obj.memory === 'object' && obj.memory !== null && !Array.isArray(obj.memory)) {
    const clean: UncleanExitMemory = {};
    let hasAny = false;
    let count = 0;
    for (const [k, v] of Object.entries(obj.memory as Record<string, unknown>)) {
      if (count >= MAX_MEMORY_KEYS) break;
      if (!isSafeMetricKey(k)) continue;
      if (typeof v === 'number' && Number.isFinite(v)) {
        clean[k] = v;
        hasAny = true;
        count++;
      }
    }
    if (hasAny) memory = clean;
  }

  const replay = sanitizeReplay(obj.replay);

  return {
    v: 1,
    session: obj.session,
    address: obj.address,
    at: obj.at,
    ...(memory ? { memory } : {}),
    ...(replay ? { replay } : {}),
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
  replay?: string,
): void {
  const memory = readMemorySnapshot(trackedMem);
  const cleanReplay = sanitizeReplay(replay);
  const marker: UncleanExitMarker = {
    v: 1,
    session,
    address,
    at,
    ...(memory ? { memory } : {}),
    ...(cleanReplay ? { replay: cleanReplay } : {}),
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

function emitUncleanExit(marker: UncleanExitMarker, attachReplay = false): void {
  const replay = attachReplay ? sanitizeReplay(marker.replay) : undefined;
  obs.event('session.unclean-exit', {
    session: marker.session,
    address: scrubText(marker.address),
    at: marker.at,
    ...(marker.memory ? { memory: marker.memory } : {}),
    ...(replay ? { replay } : {}),
  });
}

/**
 * Watches the current page for an unclean exit (crash or kill without `pagehide`).
 *
 * On start-up, inspects `localStorage` for any leftover marker from a dead prior session
 * and reports each as a `session.unclean-exit` event via `obs.event`. When Web Locks are
 * unavailable, fresh markers younger than `staleMs` are deferred and re-checked so live
 * sibling tabs are never falsely reported as crashed. While running, refreshes this tab's
 * marker at most once per second and removes it on `pagehide`.
 *
 * Returns a stop function that cleans up timers, listeners, and the current marker.
 */
export function watchUncleanExit(hub: Hub, opts: UncleanExitOptions = {}): () => void {
  const storage = opts.storage ?? defaultStorage();
  if (!storage) return () => {};

  const target = opts.target ?? globalThis;
  const locks = opts.locks === null ? undefined : (opts.locks ?? defaultLocks());
  const MAX_TIMER_MS = 2_147_483_647;
  const rawInterval = opts.intervalMs ?? HEARTBEAT_MS;
  const intervalMs = Number.isFinite(rawInterval)
    ? Math.min(MAX_TIMER_MS, Math.max(rawInterval, HEARTBEAT_MS))
    : HEARTBEAT_MS;
  const rawStale = opts.staleMs ?? intervalMs * 3;
  const staleMs = Number.isFinite(rawStale)
    ? Math.min(MAX_TIMER_MS, Math.max(rawStale, intervalMs * 2))
    : Math.min(MAX_TIMER_MS, intervalMs * 3);
  const now = opts.now ?? nowEpoch;
  const tabId = typeof opts.tabId === 'string' && opts.tabId.length > 0 ? opts.tabId : makeTabId();
  const myKey = `${MARKER_PREFIX}${tabId}`;
  const attachCrashReplay = opts.attachCrashReplay === true;
  const getCrashReplay = attachCrashReplay ? opts.getCrashReplay : undefined;

  let stopped = false;
  let hidden = false;
  let lastBeatAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setInterval> | undefined;
  let releaseLock: (() => void) | undefined;
  let lockGen = 0;
  let lockPending = false;
  const pendingRechecks = new Set<ReturnType<typeof setTimeout>>();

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
    if (!locks || releaseLock || lockPending) return;
    const gen = ++lockGen;
    lockPending = true;
    try {
      void locks
        .request(
          myKey,
          {},
          () =>
            new Promise<void>((resolve) => {
              if (gen === lockGen) lockPending = false;
              if (stopped || hidden || gen !== lockGen) {
                resolve();
                return;
              }
              releaseLock = () => {
                releaseLock = undefined;
                resolve();
              };
            }),
        )
        .catch(() => {
          if (gen === lockGen) lockPending = false;
        });
    } catch {
      if (gen === lockGen) lockPending = false;
    }
  }

  function dropOwnLock(): void {
    lockGen++;
    lockPending = false;
    releaseLock?.();
  }

  function writeMarker(force = false): void {
    if (stopped || hidden) return;
    const t = Math.round(now());
    if (!Number.isFinite(t)) return;
    if (!force && t - lastBeatAt < intervalMs) return;
    lastBeatAt = t;
    let replay: string | undefined;
    if (getCrashReplay) {
      try {
        replay = sanitizeReplay(getCrashReplay());
      } catch {
        replay = undefined;
      }
    }
    writeHeartbeatMarker(
      storage as Storage,
      myKey,
      hub.ctx.session,
      hub.ctx.address,
      t,
      trackedMem,
      replay,
    );
  }

  function startTimer(): void {
    if (timer !== undefined) return;
    timer = setInterval(() => writeMarker(false), intervalMs);
    (timer as { unref?: () => void }).unref?.();
  }

  function stopTimer(): void {
    if (timer !== undefined) {
      clearInterval(timer);
      timer = undefined;
    }
  }

  function clearPendingRechecks(): void {
    for (const id of pendingRechecks) clearTimeout(id);
    pendingRechecks.clear();
  }

  function checkWithoutLocks(key: string): void {
    if (stopped) return;
    const raw = safeGet(storage as Storage, key);
    if (raw === null) return;
    const marker = parseMarker(raw);
    if (!marker) {
      // Corrupt / non-v1 marker: remove without emitting.
      safeRemove(storage as Storage, key);
      return;
    }
    const tNow = now();
    if (!Number.isFinite(tNow)) return;
    const age = tNow - marker.at;
    if (age >= staleMs) {
      safeRemove(storage as Storage, key);
      emitUncleanExit(marker, attachCrashReplay);
      return;
    }
    // Fresh marker without Web Locks: wait until it would become stale, then re-check whether
    // a live sibling tab kept advancing its heartbeat.
    const waitMs = Math.min(MAX_TIMER_MS, Math.max(staleMs - Math.max(age, 0), intervalMs));
    const id = setTimeout(() => {
      pendingRechecks.delete(id);
      if (stopped) return;
      const tLatest = now();
      if (!Number.isFinite(tLatest)) return;
      const latestRaw = safeGet(storage as Storage, key);
      if (latestRaw === null) return;
      const latest = parseMarker(latestRaw);
      if (!latest) {
        safeRemove(storage as Storage, key);
        return;
      }
      if (tLatest - latest.at >= staleMs) {
        safeRemove(storage as Storage, key);
        emitUncleanExit(latest, attachCrashReplay);
      }
    }, waitMs);
    (id as { unref?: () => void }).unref?.();
    pendingRechecks.add(id);
  }

  function reportKeyIfOrphaned(key: string): void {
    if (!locks) {
      checkWithoutLocks(key);
      return;
    }

    const claimAndEmit = () => {
      if (stopped) return;
      const raw = safeGet(storage as Storage, key);
      if (raw === null) return;
      safeRemove(storage as Storage, key);
      const marker = parseMarker(raw);
      if (marker) emitUncleanExit(marker, attachCrashReplay);
    };

    try {
      void locks
        .request(key, { ifAvailable: true }, (lock) => {
          // If lock is null, another live tab still holds this lock: not a crash.
          if (lock !== null) claimAndEmit();
        })
        .catch(() => {});
    } catch {
      checkWithoutLocks(key);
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
    clearPendingRechecks();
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
    clearPendingRechecks();
    target.removeEventListener('pagehide', onPageHide);
    target.removeEventListener('pageshow', onPageShow);
    hub.removeSink(memSink);
    safeRemove(storage, myKey);
    dropOwnLock();
  };
}
