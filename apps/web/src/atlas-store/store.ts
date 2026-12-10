import { ATLAS_VERSION, type AtlasSnapshot, type RingKey } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  type AtlasRejectInfo,
  type AtlasRingSummary,
  readRingSummary,
  type StoredAtlasRecord,
  validateAtlasRecord,
} from './validate.ts';

export const ATLAS_DB_NAME = 'arcward-atlas';
export const ATLAS_DB_VERSION = 1;
export const ATLAS_STORE_NAME = 'rings';
/** Coalescing delay between debounced IndexedDB writes, milliseconds. */
export const DEFAULT_SAVE_DEBOUNCE_MS = 5_000;
/** Maximum coalescing delay so `setTimeout` never wraps 32-bit signed int limits. */
const MAX_SAVE_DEBOUNCE_MS = 3_600_000;
/** Maximum distinct ring snapshots held in the pending write map while IDB is unavailable/blocked. */
export const MAX_PENDING_RINGS = 128;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
  }
  return false;
}

export interface AtlasStore {
  load(ringKey: RingKey): Promise<AtlasSnapshot | null>;
  save(snapshot: AtlasSnapshot): void;
  rings(): Promise<AtlasRingSummary[]>;
  /** Writes any debounced snapshots immediately; never rejects on storage failure. */
  flush(): Promise<void>;
  /** Removes the `pagehide` listener, cancels pending timers, and closes the database handle. */
  dispose(): void;
}

export interface AtlasStoreOptions {
  /** IndexedDB database name. Default `'arcward-atlas'`. */
  readonly dbName?: string;
  /** Coalescing window for `save()` writes in ms. Default `5000`. */
  readonly debounceMs?: number;
  /** Override `globalThis.indexedDB` (`null` simulates unavailable storage in tests). */
  readonly indexedDB?: IDBFactory | null;
  /** Override the `pagehide` event target (`null` disables automatic listener registration). */
  readonly eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  /** Wall clock used for `savedAtMs`. Default `Date.now`. */
  readonly now?: () => number;
  /** Monotonic clock used to bound synchronous validation slices. Default `performance.now`. */
  readonly perfNow?: () => number;
  /** Maximum synchronous validation duration (ms) before yielding. Default `8`. */
  readonly sliceBudgetMs?: number;
  /** Optional observer called right after emitting `obs.event('atlas.store.rejected', ...)`. */
  readonly onRejected?: (ringKey: RingKey, info: AtlasRejectInfo) => void;
}

function defaultIndexedDb(): IDBFactory | null {
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

function defaultEventTarget(): Pick<
  EventTarget,
  'addEventListener' | 'removeEventListener'
> | null {
  return typeof globalThis.addEventListener === 'function' ? globalThis : null;
}

function reportRejected(
  ringKey: RingKey,
  info: AtlasRejectInfo,
  cb: ((ringKey: RingKey, info: AtlasRejectInfo) => void) | undefined,
): void {
  const data: Record<string, unknown> = { reason: info.reason };
  if (info.foundVersion !== undefined) data.foundVersion = info.foundVersion;
  try {
    obs.event('atlas.store.rejected', data);
  } catch {
    // Telemetry failures must never break storage reads.
  }
  try {
    cb?.(ringKey, info);
  } catch {
    // Observer callback errors must never turn load() into a rejection.
  }
}

/**
 * Browser-local IndexedDB persistence for per-ring atlases (task `app-atlas-store`).
 * One record is stored per `ringKey` stamped with `ATLAS_VERSION`. Writes coalesce to at most
 * one transaction every `debounceMs` (5 s default) and flush synchronously on `pagehide` once
 * the database handle is open. Storage errors never throw or reject so the game keeps running
 * with an in-visit atlas only, and nothing leaves the browser.
 */
export function createAtlasStore(opts: AtlasStoreOptions = {}): AtlasStore {
  const safeOpts: AtlasStoreOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const rawDbName = typeof safeOpts.dbName === 'string' ? safeOpts.dbName.trim() : '';
  const dbName =
    rawDbName.length > 0 && rawDbName.length <= 128 && !hasControlChar(rawDbName)
      ? rawDbName
      : ATLAS_DB_NAME;
  const debounceMs =
    typeof safeOpts.debounceMs === 'number' && Number.isFinite(safeOpts.debounceMs)
      ? Math.min(MAX_SAVE_DEBOUNCE_MS, Math.max(0, safeOpts.debounceMs))
      : DEFAULT_SAVE_DEBOUNCE_MS;
  const rawIdb = safeOpts.indexedDB === undefined ? defaultIndexedDb() : safeOpts.indexedDB;
  const idb =
    rawIdb && typeof rawIdb === 'object' && typeof rawIdb.open === 'function' ? rawIdb : null;
  const eventTarget =
    safeOpts.eventTarget === undefined ? defaultEventTarget() : safeOpts.eventTarget;
  const now = typeof safeOpts.now === 'function' ? safeOpts.now : () => Date.now();
  const perfNow =
    typeof safeOpts.perfNow === 'function' ? safeOpts.perfNow : () => performance.now();
  const sliceBudgetMs = safeOpts.sliceBudgetMs;
  const onRejected = typeof safeOpts.onRejected === 'function' ? safeOpts.onRejected : undefined;

  const pending = new Map<RingKey, AtlasSnapshot>();
  const inFlightSnapshots = new Map<RingKey, AtlasSnapshot>();
  let openDb: IDBDatabase | null = null;
  let openPromise: Promise<IDBDatabase | null> | null = null;
  let inFlightFlush: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unavailable = idb === null;
  let disposed = false;

  const safeNow = (): number => {
    try {
      const t = now();
      if (typeof t === 'number' && Number.isFinite(t)) return t;
    } catch {
      // Fall back to wall clock if custom clock throws.
    }
    return Date.now();
  };

  const latestBuffered = (ringKey: RingKey): AtlasSnapshot | undefined =>
    pending.get(ringKey) ?? inFlightSnapshots.get(ringKey);

  const markUnavailable = (): void => {
    unavailable = true;
    openPromise = null;
    pending.clear();
    inFlightSnapshots.clear();
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };

  const ensureOpen = (): Promise<IDBDatabase | null> => {
    if (unavailable || disposed || idb === null) return Promise.resolve(null);
    if (openDb !== null) return Promise.resolve(openDb);
    if (openPromise !== null) return openPromise;
    openPromise = new Promise<IDBDatabase | null>((resolve) => {
      let req: IDBOpenDBRequest;
      try {
        req = idb.open(dbName, ATLAS_DB_VERSION);
      } catch {
        markUnavailable();
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(ATLAS_STORE_NAME)) {
            db.createObjectStore(ATLAS_STORE_NAME, { keyPath: 'ringKey' });
          }
        } catch {
          // Handled via transaction abort / open error below.
        }
      };
      req.onsuccess = () => {
        let db: IDBDatabase;
        try {
          db = req.result;
        } catch {
          openPromise = null;
          resolve(null);
          return;
        }
        if (disposed) {
          try {
            db.close();
          } catch {
            // Ignore close errors during teardown.
          }
          openPromise = null;
          resolve(null);
          return;
        }
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close errors on version change.
          }
          if (openDb === db) openDb = null;
          openPromise = null;
        };
        db.onclose = () => {
          if (openDb === db) openDb = null;
          openPromise = null;
        };
        openDb = db;
        openPromise = null;
        resolve(db);
      };
      req.onerror = () => {
        markUnavailable();
        resolve(null);
      };
      req.onblocked = () => {
        openPromise = null;
        resolve(null);
      };
    });
    return openPromise;
  };

  const writeBatchSync = (db: IDBDatabase, batch: readonly AtlasSnapshot[]): Promise<void> => {
    if (batch.length === 0) return Promise.resolve();
    const savedAtMs = safeNow();
    for (const snapshot of batch) {
      inFlightSnapshots.set(snapshot.ringKey, snapshot);
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        for (const snapshot of batch) {
          if (inFlightSnapshots.get(snapshot.ringKey) === snapshot) {
            inFlightSnapshots.delete(snapshot.ringKey);
          }
        }
        resolve();
      };
      try {
        const tx = db.transaction(ATLAS_STORE_NAME, 'readwrite');
        const store = tx.objectStore(ATLAS_STORE_NAME);
        for (const snapshot of batch) {
          const record: StoredAtlasRecord = {
            version: ATLAS_VERSION,
            ringKey: snapshot.ringKey,
            savedAtMs,
            snapshot,
          };
          store.put(record);
        }
        tx.oncomplete = finish;
        tx.onerror = finish;
        tx.onabort = finish;
      } catch {
        finish();
      }
    });
  };

  const drainPending = (): AtlasSnapshot[] => {
    const batch = [...pending.values()];
    pending.clear();
    return batch;
  };

  const runFlushPass = (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (unavailable || disposed || pending.size === 0) return Promise.resolve();
    // When the database handle is already open, begin the readwrite transaction synchronously
    // so writes initiated inside a `pagehide` handler stay eligible to commit before unload.
    const pass =
      openDb !== null
        ? writeBatchSync(openDb, drainPending())
        : ensureOpen().then((db) => {
            if (db === null || disposed || pending.size === 0) return;
            return writeBatchSync(db, drainPending());
          });
    return pass.then(() => {
      if (!unavailable && !disposed && pending.size > 0) {
        return runFlushPass();
      }
    });
  };

  const flush = (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (inFlightFlush !== null) {
      return inFlightFlush.then(() => flush());
    }
    if (unavailable || disposed || pending.size === 0) return Promise.resolve();
    const current = runFlushPass().finally(() => {
      if (inFlightFlush === current) inFlightFlush = null;
    });
    inFlightFlush = current;
    return current;
  };

  const onPageHide = (): void => {
    void flush();
  };
  try {
    eventTarget?.addEventListener('pagehide', onPageHide);
  } catch {
    // Isolate restricted eventTarget environments so persistence still works.
  }

  return {
    async load(ringKey: RingKey): Promise<AtlasSnapshot | null> {
      if (unavailable || disposed || typeof ringKey !== 'string' || ringKey.length === 0) {
        return null;
      }
      const queued = latestBuffered(ringKey);
      if (queued !== undefined) return queued;
      const db = await ensureOpen();
      if (disposed) return null;
      const queuedAfterOpen = latestBuffered(ringKey);
      if (queuedAfterOpen !== undefined) return queuedAfterOpen;
      if (db === null) return null;
      const raw = await new Promise<unknown>((resolve) => {
        let settled = false;
        const finish = (value: unknown): void => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        try {
          const tx = db.transaction(ATLAS_STORE_NAME, 'readonly');
          const req = tx.objectStore(ATLAS_STORE_NAME).get(ringKey);
          req.onsuccess = () => finish(req.result);
          req.onerror = () => finish(undefined);
          tx.onerror = () => finish(undefined);
          tx.onabort = () => finish(undefined);
        } catch {
          finish(undefined);
        }
      });
      if (disposed) return null;
      const queuedAfterRead = latestBuffered(ringKey);
      if (queuedAfterRead !== undefined) return queuedAfterRead;
      if (raw === undefined) return null;
      const checked = await validateAtlasRecord(raw, ringKey, {
        sliceBudgetMs,
        now: perfNow,
      });
      if (disposed) return null;
      const queuedAfterValidate = latestBuffered(ringKey);
      if (queuedAfterValidate !== undefined) return queuedAfterValidate;
      if (!checked.ok) {
        reportRejected(ringKey, checked.info, onRejected);
        return null;
      }
      return checked.snapshot;
    },

    save(snapshot: AtlasSnapshot): void {
      if (
        unavailable ||
        disposed ||
        !snapshot ||
        typeof snapshot !== 'object' ||
        Array.isArray(snapshot) ||
        !Object.hasOwn(snapshot, 'ringKey')
      ) {
        return;
      }
      if (typeof snapshot.ringKey !== 'string' || snapshot.ringKey.length === 0) return;
      if (!pending.has(snapshot.ringKey) && pending.size >= MAX_PENDING_RINGS) {
        const oldestKey = pending.keys().next().value;
        if (oldestKey !== undefined) pending.delete(oldestKey);
      }
      pending.set(snapshot.ringKey, snapshot);
      if (openDb === null && openPromise === null) void ensureOpen();
      if (timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined;
          void flush();
        }, debounceMs);
      }
    },

    async rings(): Promise<AtlasRingSummary[]> {
      if (unavailable || disposed) return [];
      const db = await ensureOpen();
      if (db === null || disposed) return [];
      const rows = await new Promise<unknown[]>((resolve) => {
        let settled = false;
        const finish = (value: unknown[]): void => {
          if (settled) return;
          settled = true;
          resolve(value);
        };
        try {
          const tx = db.transaction(ATLAS_STORE_NAME, 'readonly');
          const req = tx.objectStore(ATLAS_STORE_NAME).getAll();
          req.onsuccess = () => finish(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => finish([]);
          tx.onerror = () => finish([]);
          tx.onabort = () => finish([]);
        } catch {
          finish([]);
        }
      });
      const summaries: AtlasRingSummary[] = [];
      for (const row of rows) {
        if (disposed) return [];
        const summary = readRingSummary(row);
        if (summary === null) continue;
        const checked = await validateAtlasRecord(row, summary.ringKey, {
          sliceBudgetMs,
          now: perfNow,
        });
        if (disposed) return [];
        if (checked.ok) summaries.push(summary);
      }
      return summaries;
    },

    flush,

    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        eventTarget?.removeEventListener('pagehide', onPageHide);
      } catch {
        // Isolate listener teardown so db handle still closes.
      }
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending.clear();
      inFlightSnapshots.clear();
      if (openDb !== null) {
        const db = openDb;
        openDb = null;
        try {
          db.close();
        } catch {
          // Ignore close errors during disposal.
        }
      }
      openPromise = null;
    },
  };
}
