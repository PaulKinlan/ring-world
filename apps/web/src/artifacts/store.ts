import type { RingKey } from '@arcward/core';
import { obs } from '@arcward/obs';
import { ARTIFACT_SNAPSHOT_VERSION, type ArtifactSnapshot, RingArtifactLog } from '@arcward/sim';
import { requestPersistentStorageOnce } from '../save-registry/persistence.ts';

export const ARTIFACTS_OPFS_DIR = 'arcward-artifacts';
export const ARTIFACTS_IDB_NAME = 'arcward-artifacts';
export const ARTIFACTS_IDB_VERSION = 1;
export const ARTIFACTS_IDB_STORE = 'rings';
/** Coalescing delay between debounced private persistence writes, ms. */
export const DEFAULT_ARTIFACT_SAVE_DEBOUNCE_MS = 5_000;
/** Maximum accepted persisted OPFS artifact snapshot size before rejecting prior to JSON.parse. */
export const MAX_ARTIFACT_SNAPSHOT_BYTES = 512 * 1024;
/** Maximum accepted `ringKey` length for artifact storage lookups. */
export const MAX_ARTIFACT_RING_KEY_LEN = 256;

const textEncoder = new TextEncoder();

function unrefTimer(handle: ReturnType<typeof setTimeout>): void {
  (handle as unknown as { unref?: () => void }).unref?.();
}

function isWithinByteBudget(raw: string): boolean {
  if (raw.length > MAX_ARTIFACT_SNAPSHOT_BYTES) return false;
  return textEncoder.encode(raw).byteLength <= MAX_ARTIFACT_SNAPSHOT_BYTES;
}

export type ArtifactStorageBackend = 'opfs' | 'idb' | 'memory';

export interface ArtifactStoreRejectInfo {
  readonly reason: 'parse-error' | 'invalid-snapshot';
}

export interface ArtifactStore {
  load(ringKey: RingKey, circumferenceM: number): Promise<ArtifactSnapshot | null>;
  save(snapshot: ArtifactSnapshot): void;
  flush(): Promise<void>;
  backend(): ArtifactStorageBackend;
  dispose(): void;
}

export interface OpfsWritableLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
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

export interface ArtifactStoreOptions {
  readonly debounceMs?: number;
  readonly getOpfsRoot?: (() => Promise<OpfsDirectoryHandleLike>) | null;
  readonly indexedDB?: IDBFactory | null;
  readonly dbName?: string;
  readonly eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  readonly onRejected?: (ringKey: RingKey, info: ArtifactStoreRejectInfo) => void;
}

/** Deterministic hex filename hash per `RingKey` (zero path traversal). */
export function artifactFileNameForRingKey(ringKey: RingKey): string {
  const safeKey = typeof ringKey === 'string' ? ringKey.slice(0, MAX_ARTIFACT_RING_KEY_LEN) : '';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < safeKey.length; i++) {
    const ch = safeKey.charCodeAt(i);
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
): ArtifactSnapshot | null {
  const probe = new RingArtifactLog(ringKey);
  if (!probe.importSnapshot(raw, circumferenceM)) return null;
  return probe.exportSnapshot();
}

function safeCloseDb(db: IDBDatabase): void {
  try {
    db.close();
  } catch {
    // Ignore close errors from already-closed or mocked handles.
  }
}

function reportRejected(
  ringKey: RingKey,
  info: ArtifactStoreRejectInfo,
  cb: ((ringKey: RingKey, info: ArtifactStoreRejectInfo) => void) | undefined,
): void {
  try {
    obs.event('artifacts.store.rejected', { reason: info.reason });
  } catch {
    // Isolate telemetry errors cleanly.
  }
  try {
    cb?.(ringKey, info);
  } catch {
    // Isolate caller rejection hook errors cleanly.
  }
}

/**
 * Private per-`RingKey` physical-artifact persistence store (`#194`):
 * OPFS (`arcward-artifacts/<hash>.json`) -> IndexedDB (`arcward-artifacts`) -> in-memory map.
 */
export function createArtifactStore(opts: ArtifactStoreOptions = {}): ArtifactStore {
  const safeOpts: ArtifactStoreOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const debounceMs =
    safeOpts.debounceMs !== undefined && Number.isFinite(safeOpts.debounceMs)
      ? Math.min(2_147_483_647, Math.max(0, safeOpts.debounceMs))
      : DEFAULT_ARTIFACT_SAVE_DEBOUNCE_MS;
  const getOpfsRoot =
    safeOpts.getOpfsRoot === undefined ? defaultGetOpfsRoot() : safeOpts.getOpfsRoot;
  const idb = safeOpts.indexedDB === undefined ? defaultIndexedDb() : safeOpts.indexedDB;
  const dbName = safeOpts.dbName ?? ARTIFACTS_IDB_NAME;
  const eventTarget =
    safeOpts.eventTarget === undefined ? defaultEventTarget() : safeOpts.eventTarget;
  const onRejected = safeOpts.onRejected;

  const memoryFallback = new Map<RingKey, ArtifactSnapshot>();
  const pending = new Map<RingKey, ArtifactSnapshot>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  let activeBackend: ArtifactStorageBackend =
    getOpfsRoot !== null ? 'opfs' : idb !== null ? 'idb' : 'memory';

  let opfsDir: OpfsDirectoryHandleLike | null = null;
  let opfsDirPromise: Promise<OpfsDirectoryHandleLike | null> | null = null;
  let opfsFailed = getOpfsRoot === null;

  let openDb: IDBDatabase | null = null;
  let openDbPromise: Promise<IDBDatabase | null> | null = null;
  let idbFailed = idb === null;
  let inFlightFlush: Promise<void> | null = null;

  const ensureOpfsDir = (): Promise<OpfsDirectoryHandleLike | null> => {
    if (opfsFailed || disposed || getOpfsRoot === null) return Promise.resolve(null);
    if (opfsDir !== null) return Promise.resolve(opfsDir);
    if (opfsDirPromise !== null) return opfsDirPromise;
    opfsDirPromise = getOpfsRoot()
      .then((root) => root.getDirectoryHandle(ARTIFACTS_OPFS_DIR, { create: true }))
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
        req = idb.open(dbName, ARTIFACTS_IDB_VERSION);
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
          if (!db.objectStoreNames.contains(ARTIFACTS_IDB_STORE)) {
            db.createObjectStore(ARTIFACTS_IDB_STORE, { keyPath: 'ringKey' });
          }
        } catch {
          // Handled via error/abort.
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

  const writeOpfsBatch = async (batch: readonly ArtifactSnapshot[]): Promise<boolean> => {
    const dir = await ensureOpfsDir();
    if (!dir) return false;
    try {
      for (const snap of batch) {
        const fh = await dir.getFileHandle(artifactFileNameForRingKey(snap.ringKey), {
          create: true,
        });
        const writable = await fh.createWritable();
        try {
          await writable.write(JSON.stringify(snap));
        } finally {
          await writable.close();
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
    batch: readonly ArtifactSnapshot[],
  ): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(ARTIFACTS_IDB_STORE, 'readwrite');
        const store = tx.objectStore(ARTIFACTS_IDB_STORE);
        for (const snap of batch) {
          store.put({
            version: ARTIFACT_SNAPSHOT_VERSION,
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

  const drainPending = (): ArtifactSnapshot[] => {
    const batch = [...pending.values()];
    pending.clear();
    return batch;
  };

  const runFlush = async (): Promise<void> => {
    while (pending.size > 0) {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      const batch = drainPending();
      for (const snap of batch) {
        memoryFallback.set(snap.ringKey, snap);
      }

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
          void requestPersistentStorageOnce('artifacts');
        }
        continue;
      }
      activeBackend = 'memory';
    }
  };

  const flush = (): Promise<void> => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    if (inFlightFlush !== null) {
      return inFlightFlush.then(() => (pending.size > 0 ? flush() : undefined));
    }
    if (pending.size === 0) return Promise.resolve();
    const p = runFlush().finally(() => {
      if (inFlightFlush === p) inFlightFlush = null;
    });
    inFlightFlush = p;
    return p;
  };

  const onPageHide = (): void => {
    void flush();
  };
  try {
    eventTarget?.addEventListener?.('pagehide', onPageHide);
  } catch {
    // Isolate pagehide listener errors on stub event targets.
  }

  return {
    async load(ringKey: RingKey, circumferenceM: number): Promise<ArtifactSnapshot | null> {
      if (
        disposed ||
        typeof ringKey !== 'string' ||
        ringKey.length === 0 ||
        ringKey.length > MAX_ARTIFACT_RING_KEY_LEN ||
        !Number.isFinite(circumferenceM) ||
        circumferenceM <= 0
      ) {
        return null;
      }
      const queued = pending.get(ringKey);
      if (queued !== undefined) return queued;

      if (!opfsFailed) {
        const dir = await ensureOpfsDir();
        if (disposed) return null;
        if (dir !== null) {
          let text: string | null = null;
          try {
            const fh = await dir.getFileHandle(artifactFileNameForRingKey(ringKey), {
              create: false,
            });
            const file = await fh.getFile();
            text = await file.text();
          } catch (err) {
            const name =
              typeof err === 'object' && err !== null && 'name' in err
                ? String((err as { name: unknown }).name)
                : '';
            if (name === 'NotFoundError') {
              return memoryFallback.get(ringKey) ?? null;
            }
            opfsFailed = true;
            opfsDir = null;
            activeBackend = !idbFailed ? 'idb' : 'memory';
          }
          if (text !== null) {
            if (!isWithinByteBudget(text)) {
              reportRejected(ringKey, { reason: 'parse-error' }, onRejected);
              return null;
            }
            let parsed: unknown;
            try {
              parsed = JSON.parse(text);
            } catch {
              reportRejected(ringKey, { reason: 'parse-error' }, onRejected);
              return null;
            }
            const valid = validateSnapshotForRing(parsed, ringKey, circumferenceM);
            if (valid === null) {
              reportRejected(ringKey, { reason: 'invalid-snapshot' }, onRejected);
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
        if (db !== null) {
          const raw = await new Promise<unknown>((resolve) => {
            try {
              const tx = db.transaction(ARTIFACTS_IDB_STORE, 'readonly');
              const req = tx.objectStore(ARTIFACTS_IDB_STORE).get(ringKey);
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => resolve(undefined);
              tx.onabort = () => resolve(undefined);
            } catch {
              resolve(undefined);
            }
          });
          if (disposed) return null;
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
              reportRejected(ringKey, { reason: 'invalid-snapshot' }, onRejected);
              return null;
            }
            memoryFallback.set(ringKey, valid);
            return valid;
          }
        }
      }

      return memoryFallback.get(ringKey) ?? null;
    },

    save(snapshot: ArtifactSnapshot): void {
      if (
        disposed ||
        !snapshot ||
        typeof snapshot !== 'object' ||
        Array.isArray(snapshot) ||
        typeof snapshot.ringKey !== 'string' ||
        snapshot.ringKey.length === 0 ||
        snapshot.ringKey.length > MAX_ARTIFACT_RING_KEY_LEN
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
        unrefTimer(timer);
      }
    },

    flush,

    backend(): ArtifactStorageBackend {
      return activeBackend;
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      try {
        eventTarget?.removeEventListener?.('pagehide', onPageHide);
      } catch {
        // Isolate teardown errors on stub event targets.
      }
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      pending.clear();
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
