import type { RingKey } from '@arcward/core';
import { obs } from '@arcward/obs';
import { MARKING_SNAPSHOT_VERSION, RingMarkingLog, type WorldMarkingSnapshot } from '@arcward/sim';
import { requestPersistentStorageOnce } from '../save-registry/persistence.ts';

export const WORLD_MARKINGS_OPFS_DIR = 'arcward-world-markings';
export const WORLD_MARKINGS_IDB_NAME = 'arcward-world-markings';
export const WORLD_MARKINGS_IDB_VERSION = 1;
export const WORLD_MARKINGS_IDB_STORE = 'rings';
/** Coalescing delay between debounced private persistence writes, ms. */
export const DEFAULT_MARKING_SAVE_DEBOUNCE_MS = 5_000;
/** Hard UTF-8 byte cap before `JSON.parse` when loading a private World Markings snapshot. */
export const MAX_MARKING_SNAPSHOT_BYTES = 262_144;

const textEncoder = new TextEncoder();

export type WorldMarkingStorageBackend = 'opfs' | 'idb' | 'memory';

export interface WorldMarkingStoreRejectInfo {
  readonly reason: 'parse-error' | 'invalid-snapshot';
}

export interface WorldMarkingStore {
  load(
    ringKey: RingKey,
    circumferenceM: number,
    halfWidthM?: number,
  ): Promise<WorldMarkingSnapshot | null>;
  save(snapshot: WorldMarkingSnapshot): void;
  /** Writes any pending snapshots immediately; never rejects on storage failure. */
  flush(): Promise<void>;
  /** Active persistence backend selected at runtime (`'opfs' | 'idb' | 'memory'`). */
  backend(): WorldMarkingStorageBackend;
  /** Removes the `pagehide` listener, cancels pending timers, and closes open handles. */
  dispose(): void;
}

/** Minimal OPFS file/directory interfaces so tests can inject deterministic mock handles. */
export interface OpfsWritableLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
  abort?(): Promise<void>;
}

export interface OpfsFileHandleLike {
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<OpfsWritableLike>;
}

export interface OpfsDirectoryHandleLike {
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
}

export interface WorldMarkingStoreOptions {
  /** Debounce window for `save()` writes in ms. Default `5000`. */
  readonly debounceMs?: number;
  /** Override OPFS root getter (`null` forces fallback to IndexedDB / memory). */
  readonly getOpfsRoot?: (() => Promise<OpfsDirectoryHandleLike>) | null;
  /** Override `globalThis.indexedDB` (`null` forces fallback to in-memory). */
  readonly indexedDB?: IDBFactory | null;
  /** Override IndexedDB database name. Default `'arcward-world-markings'`. */
  readonly dbName?: string;
  /** Override `pagehide` event target (`null` disables automatic listener registration). */
  readonly eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  /** Optional observer invoked when a persisted file/record fails validation. */
  readonly onRejected?: (ringKey: RingKey, info: WorldMarkingStoreRejectInfo) => void;
}

/** Deterministic, filesystem-safe hex filename hash for any `RingKey` (zero path traversal). */
export function markingFileNameForRingKey(ringKey: RingKey): string {
  const key = typeof ringKey === 'string' ? ringKey : '';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < key.length; i++) {
    const ch = key.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}.json`;
}

function defaultGetOpfsRoot(): (() => Promise<OpfsDirectoryHandleLike>) | null {
  try {
    const storage = globalThis.navigator?.storage;
    if (storage && typeof storage.getDirectory === 'function') {
      return () => storage.getDirectory() as unknown as Promise<OpfsDirectoryHandleLike>;
    }
    return null;
  } catch {
    return null;
  }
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

function validateSnapshotForRing(
  raw: unknown,
  ringKey: RingKey,
  circumferenceM: number,
  halfWidthM?: number,
): WorldMarkingSnapshot | null {
  const probe = new RingMarkingLog(ringKey);
  if (!probe.importSnapshot(raw, circumferenceM, halfWidthM)) return null;
  return probe.exportSnapshot();
}

function reportRejected(
  ringKey: RingKey,
  info: WorldMarkingStoreRejectInfo,
  cb: ((ringKey: RingKey, info: WorldMarkingStoreRejectInfo) => void) | undefined,
): void {
  obs.count('markings.store.rejected', 1);
  obs.event('markings.store.rejected', { reason: info.reason });
  if (cb) {
    try {
      cb(ringKey, info);
    } catch {
      // Never allow observer errors to break snapshot load fallback.
    }
  }
}

/**
 * Private per-`RingKey` world-markings persistence store (task `world-markings`, #172):
 *   1. Prefers browser-private OPFS (`arcward-world-markings/<hash>.json`),
 *   2. Automatically falls back to IndexedDB (`arcward-world-markings`) when OPFS is unavailable/blocked,
 *   3. Falls back to an in-memory map if both persistent stores fail (private browsing / quota).
 *
 * Writes coalesce over `debounceMs` (5 s default) and flush on `pagehide`. Storage failures
 * never throw or reject, corrupt/tampered records are validated atomically via
 * `RingMarkingLog.importSnapshot`, and nothing ever leaves the browser (`22-multiplayer.md`).
 */
export function createWorldMarkingStore(opts: WorldMarkingStoreOptions = {}): WorldMarkingStore {
  const debounceMs =
    opts.debounceMs !== undefined && Number.isFinite(opts.debounceMs)
      ? Math.max(0, opts.debounceMs)
      : DEFAULT_MARKING_SAVE_DEBOUNCE_MS;
  const getOpfsRoot = opts.getOpfsRoot === undefined ? defaultGetOpfsRoot() : opts.getOpfsRoot;
  const idb = opts.indexedDB === undefined ? defaultIndexedDb() : opts.indexedDB;
  const dbName = opts.dbName ?? WORLD_MARKINGS_IDB_NAME;
  const eventTarget = opts.eventTarget === undefined ? defaultEventTarget() : opts.eventTarget;

  const memoryFallback = new Map<RingKey, WorldMarkingSnapshot>();
  const pending = new Map<RingKey, WorldMarkingSnapshot>();
  const inFlightSnapshots = new Map<RingKey, WorldMarkingSnapshot>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inFlightFlush: Promise<void> | null = null;
  let disposed = false;

  let activeBackend: WorldMarkingStorageBackend =
    getOpfsRoot !== null ? 'opfs' : idb !== null ? 'idb' : 'memory';

  let opfsDir: OpfsDirectoryHandleLike | null = null;
  let opfsDirPromise: Promise<OpfsDirectoryHandleLike | null> | null = null;
  let opfsFailed = getOpfsRoot === null;

  let openDb: IDBDatabase | null = null;
  let openDbPromise: Promise<IDBDatabase | null> | null = null;
  let idbFailed = idb === null;

  const ensureOpfsDir = (): Promise<OpfsDirectoryHandleLike | null> => {
    if (opfsFailed || disposed || getOpfsRoot === null) return Promise.resolve(null);
    if (opfsDir !== null) return Promise.resolve(opfsDir);
    if (opfsDirPromise !== null) return opfsDirPromise;
    opfsDirPromise = getOpfsRoot()
      .then((root) => root.getDirectoryHandle(WORLD_MARKINGS_OPFS_DIR, { create: true }))
      .then((dir) => {
        if (disposed) return null;
        opfsDir = dir;
        opfsDirPromise = null;
        activeBackend = 'opfs';
        return dir;
      })
      .catch(() => {
        opfsFailed = true;
        opfsDir = null;
        opfsDirPromise = null;
        activeBackend = !idbFailed ? 'idb' : 'memory';
        return null;
      });
    return opfsDirPromise;
  };

  const ensureIdb = (): Promise<IDBDatabase | null> => {
    if (idbFailed || disposed || idb === null) return Promise.resolve(null);
    if (openDb !== null) return Promise.resolve(openDb);
    if (openDbPromise !== null) return openDbPromise;
    openDbPromise = new Promise<IDBDatabase | null>((resolve) => {
      let req: IDBOpenDBRequest;
      try {
        req = idb.open(dbName, WORLD_MARKINGS_IDB_VERSION);
      } catch {
        idbFailed = true;
        openDbPromise = null;
        activeBackend = 'memory';
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(WORLD_MARKINGS_IDB_STORE)) {
            db.createObjectStore(WORLD_MARKINGS_IDB_STORE, { keyPath: 'ringKey' });
          }
        } catch {
          // Handled via error/abort below.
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
          openDbPromise = null;
        };
        db.onclose = () => {
          if (openDb === db) openDb = null;
          openDbPromise = null;
        };
        openDb = db;
        openDbPromise = null;
        if (opfsFailed) activeBackend = 'idb';
        resolve(db);
      };
      req.onerror = () => {
        idbFailed = true;
        openDbPromise = null;
        activeBackend = 'memory';
        resolve(null);
      };
      req.onblocked = () => {
        openDbPromise = null;
        resolve(null);
      };
    });
    return openDbPromise;
  };

  const writeOpfsBatch = async (batch: readonly WorldMarkingSnapshot[]): Promise<boolean> => {
    const dir = await ensureOpfsDir();
    if (!dir) return false;
    try {
      for (const snap of batch) {
        const fh = await dir.getFileHandle(markingFileNameForRingKey(snap.ringKey), {
          create: true,
        });
        const writable = await fh.createWritable();
        try {
          await writable.write(JSON.stringify(snap));
          await writable.close();
        } catch (writeErr) {
          try {
            await writable.abort?.();
          } catch {
            // Ignore abort failures on already-aborted/closed streams.
          }
          throw writeErr;
        }
      }
      return true;
    } catch {
      opfsFailed = true;
      opfsDir = null;
      activeBackend = !idbFailed ? 'idb' : 'memory';
      return false;
    }
  };

  const writeIdbBatchSync = (
    db: IDBDatabase,
    batch: readonly WorldMarkingSnapshot[],
  ): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(WORLD_MARKINGS_IDB_STORE, 'readwrite');
        const store = tx.objectStore(WORLD_MARKINGS_IDB_STORE);
        for (const snap of batch) {
          store.put({
            version: MARKING_SNAPSHOT_VERSION,
            ringKey: snap.ringKey,
            snapshot: snap,
          });
        }
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => resolve(false);
        tx.onabort = () => resolve(false);
      } catch {
        resolve(false);
      }
    });
  };

  const drainPending = (): WorldMarkingSnapshot[] => {
    const batch = [...pending.values()];
    pending.clear();
    return batch;
  };

  const flushOnce = async (): Promise<void> => {
    while (pending.size > 0) {
      const batch = drainPending();
      for (const snap of batch) {
        memoryFallback.set(snap.ringKey, snap);
        inFlightSnapshots.set(snap.ringKey, snap);
      }
      try {
        let persisted = false;
        if (!opfsFailed) {
          persisted = await writeOpfsBatch(batch);
        }
        if (!persisted && !idbFailed) {
          const db = openDb ?? (await ensureIdb());
          if (db !== null) {
            persisted = await writeIdbBatchSync(db, batch);
          }
        }
        if (persisted) {
          if (batch.some((snap) => snap.ops.length > 0)) {
            void requestPersistentStorageOnce('world-markings');
          }
          continue;
        }
        activeBackend = 'memory';
      } finally {
        for (const snap of batch) {
          if (inFlightSnapshots.get(snap.ringKey) === snap) {
            inFlightSnapshots.delete(snap.ringKey);
          }
        }
      }
    }
  };

  const flush = async (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    while (inFlightFlush !== null) {
      await inFlightFlush;
    }
    if (pending.size === 0) return;
    const run = flushOnce().finally(() => {
      if (inFlightFlush === run) inFlightFlush = null;
    });
    inFlightFlush = run;
    await run;
  };

  const onPageHide = (): void => {
    void flush();
  };
  eventTarget?.addEventListener('pagehide', onPageHide);

  return {
    async load(
      ringKey: RingKey,
      circumferenceM: number,
      halfWidthM?: number,
    ): Promise<WorldMarkingSnapshot | null> {
      if (
        disposed ||
        typeof ringKey !== 'string' ||
        ringKey.length === 0 ||
        !Number.isFinite(circumferenceM) ||
        circumferenceM <= 0
      ) {
        return null;
      }
      const queued = pending.get(ringKey) ?? inFlightSnapshots.get(ringKey);
      if (queued !== undefined) return queued;

      if (!opfsFailed) {
        const dir = await ensureOpfsDir();
        if (disposed) return null;
        if (dir !== null) {
          let text: string | null = null;
          try {
            const fh = await dir.getFileHandle(markingFileNameForRingKey(ringKey), {
              create: false,
            });
            const file = await fh.getFile();
            text = await file.text();
          } catch (err) {
            const name = err instanceof Error ? err.name : '';
            if (name === 'NotFoundError') {
              return memoryFallback.get(ringKey) ?? null;
            }
            opfsFailed = true;
            opfsDir = null;
            activeBackend = !idbFailed ? 'idb' : 'memory';
          }
          if (text !== null) {
            const queuedAfterOpfsRead = pending.get(ringKey) ?? inFlightSnapshots.get(ringKey);
            if (queuedAfterOpfsRead !== undefined) return queuedAfterOpfsRead;
            if (
              text.length > MAX_MARKING_SNAPSHOT_BYTES ||
              textEncoder.encode(text).byteLength > MAX_MARKING_SNAPSHOT_BYTES
            ) {
              reportRejected(ringKey, { reason: 'invalid-snapshot' }, opts.onRejected);
              return null;
            }
            let parsed: unknown;
            try {
              parsed = JSON.parse(text);
            } catch {
              reportRejected(ringKey, { reason: 'parse-error' }, opts.onRejected);
              return null;
            }
            const valid = validateSnapshotForRing(parsed, ringKey, circumferenceM, halfWidthM);
            if (valid === null) {
              reportRejected(ringKey, { reason: 'invalid-snapshot' }, opts.onRejected);
              return null;
            }
            const queuedAfterOpfsValidate = pending.get(ringKey) ?? inFlightSnapshots.get(ringKey);
            if (queuedAfterOpfsValidate !== undefined) return queuedAfterOpfsValidate;
            memoryFallback.set(ringKey, valid);
            return valid;
          }
        }
      }

      if (!idbFailed) {
        const db = await ensureIdb();
        if (disposed) return null;
        if (db !== null) {
          const raw = await new Promise<unknown>((resolve) => {
            try {
              const tx = db.transaction(WORLD_MARKINGS_IDB_STORE, 'readonly');
              const req = tx.objectStore(WORLD_MARKINGS_IDB_STORE).get(ringKey);
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => resolve(undefined);
              tx.onabort = () => resolve(undefined);
            } catch {
              resolve(undefined);
            }
          });
          if (disposed) return null;
          const queuedAfterIdbGet = pending.get(ringKey) ?? inFlightSnapshots.get(ringKey);
          if (queuedAfterIdbGet !== undefined) return queuedAfterIdbGet;
          if (raw !== undefined) {
            const candidate =
              typeof raw === 'object' &&
              raw !== null &&
              !Array.isArray(raw) &&
              Object.hasOwn(raw, 'snapshot')
                ? (raw as { snapshot: unknown }).snapshot
                : raw;
            const valid = validateSnapshotForRing(candidate, ringKey, circumferenceM, halfWidthM);
            if (valid === null) {
              reportRejected(ringKey, { reason: 'invalid-snapshot' }, opts.onRejected);
              return null;
            }
            const queuedAfterIdbValidate = pending.get(ringKey) ?? inFlightSnapshots.get(ringKey);
            if (queuedAfterIdbValidate !== undefined) return queuedAfterIdbValidate;
            memoryFallback.set(ringKey, valid);
            return valid;
          }
        }
      }

      return memoryFallback.get(ringKey) ?? null;
    },

    save(snapshot: WorldMarkingSnapshot): void {
      if (
        disposed ||
        !snapshot ||
        typeof snapshot !== 'object' ||
        Array.isArray(snapshot) ||
        typeof snapshot.ringKey !== 'string' ||
        snapshot.ringKey.length === 0
      ) {
        return;
      }
      pending.set(snapshot.ringKey, snapshot);
      memoryFallback.set(snapshot.ringKey, snapshot);
      if (!opfsFailed && opfsDir === null && opfsDirPromise === null) {
        void ensureOpfsDir();
      } else if (opfsFailed && !idbFailed && openDb === null && openDbPromise === null) {
        void ensureIdb();
      }
      if (timer === undefined) {
        timer = setTimeout(() => {
          timer = undefined;
          void flush();
        }, debounceMs);
      }
    },

    flush,

    backend(): WorldMarkingStorageBackend {
      return activeBackend;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      eventTarget?.removeEventListener('pagehide', onPageHide);
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending.clear();
      inFlightSnapshots.clear();
      if (openDb !== null) {
        try {
          openDb.close();
        } catch {
          // Ignore already-closed IndexedDB handles.
        }
        openDb = null;
      }
      openDbPromise = null;
      opfsDir = null;
      opfsDirPromise = null;
    },
  };
}
