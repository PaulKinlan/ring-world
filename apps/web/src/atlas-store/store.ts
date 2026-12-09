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
  obs.event('atlas.store.rejected', data);
  cb?.(ringKey, info);
}

/**
 * Browser-local IndexedDB persistence for per-ring atlases (task `app-atlas-store`).
 * One record is stored per `ringKey` stamped with `ATLAS_VERSION`. Writes coalesce to at most
 * one transaction every `debounceMs` (5 s default) and flush synchronously on `pagehide` once
 * the database handle is open. Storage errors never throw or reject so the game keeps running
 * with an in-visit atlas only, and nothing leaves the browser.
 */
export function createAtlasStore(opts: AtlasStoreOptions = {}): AtlasStore {
  const dbName = opts.dbName ?? ATLAS_DB_NAME;
  const debounceMs =
    opts.debounceMs !== undefined && Number.isFinite(opts.debounceMs)
      ? Math.max(0, opts.debounceMs)
      : DEFAULT_SAVE_DEBOUNCE_MS;
  const idb = opts.indexedDB === undefined ? defaultIndexedDb() : opts.indexedDB;
  const eventTarget = opts.eventTarget === undefined ? defaultEventTarget() : opts.eventTarget;
  const now = opts.now ?? (() => Date.now());
  const perfNow = opts.perfNow ?? (() => performance.now());

  const pending = new Map<RingKey, AtlasSnapshot>();
  let openDb: IDBDatabase | null = null;
  let openPromise: Promise<IDBDatabase | null> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unavailable = idb === null;
  let disposed = false;

  const markUnavailable = (): void => {
    unavailable = true;
    openPromise = null;
    pending.clear();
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
        const db = req.result;
        if (disposed) {
          db.close();
          resolve(null);
          return;
        }
        db.onversionchange = () => {
          db.close();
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
    const savedAtMs = now();
    return new Promise<void>((resolve) => {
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
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
        tx.onabort = () => resolve();
      } catch {
        resolve();
      }
    });
  };

  const drainPending = (): AtlasSnapshot[] => {
    const batch = [...pending.values()];
    pending.clear();
    return batch;
  };

  const flush = (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (unavailable || pending.size === 0) return Promise.resolve();
    // When the database handle is already open, begin the readwrite transaction synchronously
    // so writes initiated inside a `pagehide` handler stay eligible to commit before unload.
    if (openDb !== null) {
      return writeBatchSync(openDb, drainPending());
    }
    return ensureOpen().then((db) => {
      if (db === null || pending.size === 0) return;
      return writeBatchSync(db, drainPending());
    });
  };

  const onPageHide = (): void => {
    void flush();
  };
  eventTarget?.addEventListener('pagehide', onPageHide);

  return {
    async load(ringKey: RingKey): Promise<AtlasSnapshot | null> {
      if (unavailable || disposed || ringKey.length === 0) return null;
      const queued = pending.get(ringKey);
      if (queued !== undefined) return queued;
      const db = await ensureOpen();
      if (disposed) return null;
      const queuedAfterOpen = pending.get(ringKey);
      if (queuedAfterOpen !== undefined) return queuedAfterOpen;
      if (db === null) return null;
      const raw = await new Promise<unknown>((resolve) => {
        try {
          const tx = db.transaction(ATLAS_STORE_NAME, 'readonly');
          const req = tx.objectStore(ATLAS_STORE_NAME).get(ringKey);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(undefined);
          tx.onabort = () => resolve(undefined);
        } catch {
          resolve(undefined);
        }
      });
      if (disposed) return null;
      const queuedAfterRead = pending.get(ringKey);
      if (queuedAfterRead !== undefined) return queuedAfterRead;
      if (raw === undefined) return null;
      const checked = await validateAtlasRecord(raw, ringKey, {
        sliceBudgetMs: opts.sliceBudgetMs,
        now: perfNow,
      });
      if (disposed) return null;
      const queuedAfterValidate = pending.get(ringKey);
      if (queuedAfterValidate !== undefined) return queuedAfterValidate;
      if (!checked.ok) {
        reportRejected(ringKey, checked.info, opts.onRejected);
        return null;
      }
      return checked.snapshot;
    },

    save(snapshot: AtlasSnapshot): void {
      if (unavailable || disposed) return;
      if (typeof snapshot.ringKey !== 'string' || snapshot.ringKey.length === 0) return;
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
        try {
          const tx = db.transaction(ATLAS_STORE_NAME, 'readonly');
          const req = tx.objectStore(ATLAS_STORE_NAME).getAll();
          req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
          req.onerror = () => resolve([]);
          tx.onabort = () => resolve([]);
        } catch {
          resolve([]);
        }
      });
      const summaries: AtlasRingSummary[] = [];
      for (const row of rows) {
        if (disposed) return [];
        const summary = readRingSummary(row);
        if (summary === null) continue;
        const checked = await validateAtlasRecord(row, summary.ringKey, {
          sliceBudgetMs: opts.sliceBudgetMs,
          now: perfNow,
        });
        if (checked.ok) summaries.push(summary);
      }
      return summaries;
    },

    flush,

    dispose(): void {
      if (disposed) return;
      disposed = true;
      eventTarget?.removeEventListener('pagehide', onPageHide);
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending.clear();
      if (openDb !== null) {
        openDb.close();
        openDb = null;
      }
      openPromise = null;
    },
  };
}
