import type { RingKey } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  ECHO_STONE_SNAPSHOT_VERSION,
  type EchoStoneSnapshot,
  RingEchoStoneLog,
} from '@arcward/sim';
import type { UiEchoPlaybackPolicy } from '@arcward/ui';
import { requestPersistentStorageOnce } from '../save-registry/persistence.ts';

export const ECHO_STONES_OPFS_DIR = 'arcward-echo-stones';
export const ECHO_STONES_IDB_NAME = 'arcward-echo-stones';
export const ECHO_STONES_IDB_VERSION = 1;
export const ECHO_STONES_IDB_STORE = 'rings';
export const ECHO_STONES_POLICY_STORAGE_KEY = 'arcward.echoStones.policy';
/** Coalescing delay between debounced private persistence writes, ms. */
export const DEFAULT_ECHO_STONE_SAVE_DEBOUNCE_MS = 5_000;
/** Hard UTF-8 byte cap before `JSON.parse` when loading a private Echo-Stone ring snapshot. */
export const MAX_ECHO_STONE_SNAPSHOT_BYTES = 65_536;

const textEncoder = new TextEncoder();

export type EchoStoneStorageBackend = 'opfs' | 'idb' | 'memory';

export interface EchoStoneStoreRejectInfo {
  readonly reason: 'parse-error' | 'invalid-snapshot';
}

export interface EchoStoneStore {
  load(ringKey: RingKey, circumferenceM: number): Promise<EchoStoneSnapshot | null>;
  save(snapshot: EchoStoneSnapshot): void;
  /** Writes any pending snapshots immediately; never rejects on storage failure. */
  flush(): Promise<void>;
  /** Active persistence backend selected at runtime (`'opfs' | 'idb' | 'memory'`). */
  backend(): EchoStoneStorageBackend;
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

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface EchoStoneStoreOptions {
  /** Debounce window for `save()` writes in ms. Default `5000`. */
  readonly debounceMs?: number;
  /** Override OPFS root getter (`null` forces fallback to IndexedDB / memory). */
  readonly getOpfsRoot?: (() => Promise<OpfsDirectoryHandleLike>) | null;
  /** Override `globalThis.indexedDB` (`null` forces fallback to in-memory). */
  readonly indexedDB?: IDBFactory | null;
  /** Override IndexedDB database name. Default `'arcward-echo-stones'`. */
  readonly dbName?: string;
  /** Override `pagehide` event target (`null` disables automatic listener registration). */
  readonly eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  /** Optional observer invoked when a persisted file/record fails validation. */
  readonly onRejected?: (ringKey: RingKey, info: EchoStoneStoreRejectInfo) => void;
}

/** Deterministic, filesystem-safe hex filename hash for any `RingKey` (zero path traversal). */
export function echoStoneFileNameForRingKey(ringKey: RingKey): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < ringKey.length; i++) {
    const ch = ringKey.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}.json`;
}

/**
 * Loads the user's playback policy (`'manual'` press-to-play default vs opt-in `'auto'`).
 * Never throws on private-browsing `localStorage` errors.
 */
export function loadEchoPlaybackPolicy(storage?: StorageLike | null): UiEchoPlaybackPolicy {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    const raw = target?.getItem(ECHO_STONES_POLICY_STORAGE_KEY);
    return raw === 'auto' ? 'auto' : 'manual';
  } catch {
    return 'manual';
  }
}

/** Persists the user's playback policy without throwing on storage restrictions. */
export function saveEchoPlaybackPolicy(
  policy: UiEchoPlaybackPolicy,
  storage?: StorageLike | null,
): void {
  try {
    const target = storage === undefined ? globalThis.localStorage : storage;
    target?.setItem(ECHO_STONES_POLICY_STORAGE_KEY, policy === 'auto' ? 'auto' : 'manual');
  } catch {
    // Non-fatal in private browsing / quota-restricted sessions.
  }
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
): EchoStoneSnapshot | null {
  const probe = new RingEchoStoneLog(ringKey);
  if (!probe.importSnapshot(raw, circumferenceM)) return null;
  return probe.exportSnapshot();
}

function safeCloseDb(db: IDBDatabase | null): void {
  if (!db) return;
  try {
    db.close();
  } catch {
    // Ignore close errors on already-closed or closing IDB handles.
  }
}

function reportRejected(
  ringKey: RingKey,
  info: EchoStoneStoreRejectInfo,
  cb: ((ringKey: RingKey, info: EchoStoneStoreRejectInfo) => void) | undefined,
): void {
  obs.event('echo_stones.store.rejected', { reason: info.reason });
  if (!cb) return;
  try {
    cb(ringKey, info);
  } catch {
    // Isolate observer callback errors from storage recovery.
  }
}

/**
 * Private per-`RingKey` Echo-Stone persistence store (`docs/tasks/audio-echo-stones.md`, #193):
 *   1. Prefers browser-private OPFS (`arcward-echo-stones/<hash>.json`),
 *   2. Automatically falls back to IndexedDB (`arcward-echo-stones`) when OPFS is unavailable,
 *   3. Falls back to an in-memory map if both persistent stores fail (private mode / quota).
 *
 * Writes coalesce over `debounceMs` (5 s default) and flush on `pagehide`. Storage failures
 * never throw or reject, and corrupt/tampered records are validated atomically via
 * `RingEchoStoneLog.importSnapshot`.
 */
export function createEchoStoneStore(opts: EchoStoneStoreOptions = {}): EchoStoneStore {
  const debounceMs =
    opts.debounceMs !== undefined && Number.isFinite(opts.debounceMs)
      ? Math.max(0, opts.debounceMs)
      : DEFAULT_ECHO_STONE_SAVE_DEBOUNCE_MS;
  const getOpfsRoot = opts.getOpfsRoot === undefined ? defaultGetOpfsRoot() : opts.getOpfsRoot;
  const idb = opts.indexedDB === undefined ? defaultIndexedDb() : opts.indexedDB;
  const dbName = opts.dbName ?? ECHO_STONES_IDB_NAME;
  const eventTarget = opts.eventTarget === undefined ? defaultEventTarget() : opts.eventTarget;

  const memoryFallback = new Map<RingKey, EchoStoneSnapshot>();
  const pending = new Map<RingKey, EchoStoneSnapshot>();
  const inFlightSnapshots = new Map<RingKey, EchoStoneSnapshot>();
  let inFlightFlush: Promise<void> | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const latestBuffered = (rk: RingKey): EchoStoneSnapshot | undefined =>
    pending.get(rk) ?? inFlightSnapshots.get(rk);

  let activeBackend: EchoStoneStorageBackend =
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
      .then((root) => root.getDirectoryHandle(ECHO_STONES_OPFS_DIR, { create: true }))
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
        req = idb.open(dbName, ECHO_STONES_IDB_VERSION);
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
          if (!db.objectStoreNames.contains(ECHO_STONES_IDB_STORE)) {
            db.createObjectStore(ECHO_STONES_IDB_STORE, { keyPath: 'ringKey' });
          }
        } catch {
          // Handled via error/abort below.
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        if (disposed) {
          safeCloseDb(db);
          resolve(null);
          return;
        }
        db.onversionchange = () => {
          safeCloseDb(db);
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

  const writeOpfsBatch = async (batch: readonly EchoStoneSnapshot[]): Promise<boolean> => {
    const dir = await ensureOpfsDir();
    if (!dir) return false;
    try {
      for (const snap of batch) {
        const fh = await dir.getFileHandle(echoStoneFileNameForRingKey(snap.ringKey), {
          create: true,
        });
        const writable = await fh.createWritable();
        let writeOk = false;
        try {
          await writable.write(JSON.stringify(snap));
          await writable.close();
          writeOk = true;
        } finally {
          if (!writeOk) {
            try {
              await writable.abort?.();
            } catch {
              // Ignore abort errors after a failed OPFS write.
            }
          }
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

  const writeIdbBatch = (
    db: IDBDatabase,
    batch: readonly EchoStoneSnapshot[],
  ): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(ECHO_STONES_IDB_STORE, 'readwrite');
        const store = tx.objectStore(ECHO_STONES_IDB_STORE);
        for (const snap of batch) {
          store.put({
            version: ECHO_STONE_SNAPSHOT_VERSION,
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

  const drainPending = (): EchoStoneSnapshot[] => {
    const batch = [...pending.values()];
    pending.clear();
    return batch;
  };

  const flushOnce = async (): Promise<void> => {
    while (pending.size > 0) {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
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
            persisted = await writeIdbBatch(db, batch);
          }
        }
        if (!persisted) {
          activeBackend = 'memory';
        } else if (batch.some((snap) => snap.ops.length > 0)) {
          void requestPersistentStorageOnce('echo-stones');
        }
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
    async load(ringKey: RingKey, circumferenceM: number): Promise<EchoStoneSnapshot | null> {
      if (
        disposed ||
        typeof ringKey !== 'string' ||
        ringKey.length === 0 ||
        !Number.isFinite(circumferenceM) ||
        circumferenceM <= 0
      ) {
        return null;
      }
      const queued = latestBuffered(ringKey);
      if (queued !== undefined) return queued;

      if (!opfsFailed) {
        const dir = await ensureOpfsDir();
        if (disposed) return null;
        const queuedAfterOpfsDir = latestBuffered(ringKey);
        if (queuedAfterOpfsDir !== undefined) return queuedAfterOpfsDir;
        if (dir !== null) {
          let text: string | null = null;
          try {
            const fh = await dir.getFileHandle(echoStoneFileNameForRingKey(ringKey), {
              create: false,
            });
            const file = await fh.getFile();
            text = await file.text();
          } catch (err) {
            const name = err instanceof Error ? err.name : '';
            if (name === 'NotFoundError') {
              return latestBuffered(ringKey) ?? memoryFallback.get(ringKey) ?? null;
            }
            opfsFailed = true;
            opfsDir = null;
            activeBackend = !idbFailed ? 'idb' : 'memory';
          }
          if (disposed) return null;
          const queuedAfterOpfsRead = latestBuffered(ringKey);
          if (queuedAfterOpfsRead !== undefined) return queuedAfterOpfsRead;
          if (text !== null) {
            if (
              text.length > MAX_ECHO_STONE_SNAPSHOT_BYTES ||
              textEncoder.encode(text).byteLength > MAX_ECHO_STONE_SNAPSHOT_BYTES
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
            const valid = validateSnapshotForRing(parsed, ringKey, circumferenceM);
            if (valid === null) {
              reportRejected(ringKey, { reason: 'invalid-snapshot' }, opts.onRejected);
              return null;
            }
            memoryFallback.set(ringKey, valid);
            return valid;
          }
        }
      }

      if (!idbFailed) {
        const db = await ensureIdb();
        if (disposed) return null;
        const queuedAfterIdbOpen = latestBuffered(ringKey);
        if (queuedAfterIdbOpen !== undefined) return queuedAfterIdbOpen;
        if (db !== null) {
          const raw = await new Promise<unknown>((resolve) => {
            try {
              const tx = db.transaction(ECHO_STONES_IDB_STORE, 'readonly');
              const req = tx.objectStore(ECHO_STONES_IDB_STORE).get(ringKey);
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => resolve(undefined);
              tx.onabort = () => resolve(undefined);
            } catch {
              resolve(undefined);
            }
          });
          if (disposed) return null;
          const queuedAfterIdbGet = latestBuffered(ringKey);
          if (queuedAfterIdbGet !== undefined) return queuedAfterIdbGet;
          if (raw !== undefined) {
            const candidate =
              typeof raw === 'object' &&
              raw !== null &&
              !Array.isArray(raw) &&
              Object.hasOwn(raw, 'snapshot')
                ? (raw as { snapshot: unknown }).snapshot
                : raw;
            const valid = validateSnapshotForRing(candidate, ringKey, circumferenceM);
            if (valid === null) {
              reportRejected(ringKey, { reason: 'invalid-snapshot' }, opts.onRejected);
              return null;
            }
            memoryFallback.set(ringKey, valid);
            return valid;
          }
        }
      }

      return latestBuffered(ringKey) ?? memoryFallback.get(ringKey) ?? null;
    },

    save(snapshot: EchoStoneSnapshot): void {
      if (
        disposed ||
        !snapshot ||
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

    backend(): EchoStoneStorageBackend {
      return activeBackend;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        eventTarget?.removeEventListener('pagehide', onPageHide);
      } catch {
        // Ignore target teardown errors.
      }
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending.clear();
      inFlightSnapshots.clear();
      if (openDb !== null) {
        safeCloseDb(openDb);
        openDb = null;
      }
      openDbPromise = null;
      opfsDir = null;
      opfsDirPromise = null;
    },
  };
}
