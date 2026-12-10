// Private per-ring OPFS store for the Expedition Field Journal with automatic IndexedDB and
// in-memory fallback (docs/tasks/field-journal.md, #1109). Never throws on storage failures.
import type { RingKey } from '@arcward/core';
import { FIELD_JOURNAL_SNAPSHOT_VERSION, type FieldJournalSnapshot } from '@arcward/sim';

const OPFS_DIR = 'arcward-field-journal';
const IDB_NAME = 'arcward-field-journal-v1';
const IDB_STORE = 'journals';
const DEFAULT_DEBOUNCE_MS = 5_000;
/** Hard UTF-8 byte cap before `JSON.parse` / persistence for a ring's private field journal. */
export const MAX_JOURNAL_SAVE_BYTES = 1_048_576;
/** Maximum accepted `ringKey` length for journal persistence lookups. */
export const MAX_JOURNAL_RING_KEY_LEN = 256;

const textEncoder = new TextEncoder();

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isWithinByteBudget(raw: string): boolean {
  if (raw.length > MAX_JOURNAL_SAVE_BYTES) return false;
  return textEncoder.encode(raw).byteLength <= MAX_JOURNAL_SAVE_BYTES;
}

function isValidRingKey(ringKey: unknown): ringKey is RingKey {
  return (
    typeof ringKey === 'string' && ringKey.length > 0 && ringKey.length <= MAX_JOURNAL_RING_KEY_LEN
  );
}

export type JournalStorageBackend = 'opfs' | 'idb' | 'memory';

export interface FieldJournalStore {
  readonly backend: JournalStorageBackend;
  load(ringKey: RingKey): Promise<FieldJournalSnapshot | null>;
  save(ringKey: RingKey, snapshot: FieldJournalSnapshot): Promise<boolean>;
  scheduleSave(ringKey: RingKey, getSnapshot: () => FieldJournalSnapshot | null): void;
  flush(): Promise<void>;
  dispose(): void;
}

export interface FieldJournalStoreOptions {
  readonly debounceMs?: number;
  readonly forceBackend?: JournalStorageBackend;
  readonly opfsRoot?: FileSystemDirectoryHandle | null;
  readonly idbName?: string;
}

function hashRingKey(ringKey: string): string {
  const safeKey = typeof ringKey === 'string' ? ringKey.slice(0, MAX_JOURNAL_RING_KEY_LEN) : '';
  let h = 0x811c9dc5;
  for (let i = 0; i < safeKey.length; i++) {
    h ^= safeKey.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function isNotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  return name === 'NotFoundError';
}

function parseSnapshotText(raw: string, expectedRingKey: RingKey): FieldJournalSnapshot | null {
  if (typeof raw !== 'string' || !isWithinByteBudget(raw)) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const rec = parsed as Record<string, unknown>;
    if (ownField(rec, 'version') !== FIELD_JOURNAL_SNAPSHOT_VERSION) return null;
    if (ownField(rec, 'ringKey') !== expectedRingKey) return null;
    if (!Array.isArray(ownField(rec, 'entries'))) return null;
    return parsed as FieldJournalSnapshot;
  } catch {
    return null;
  }
}

async function resolveOpfsDir(
  providedRoot?: FileSystemDirectoryHandle | null,
): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root =
      providedRoot !== undefined
        ? providedRoot
        : typeof navigator !== 'undefined' && navigator.storage?.getDirectory
          ? await navigator.storage.getDirectory()
          : null;
    if (!root || typeof root.getDirectoryHandle !== 'function') return null;
    return await root.getDirectoryHandle(OPFS_DIR, { create: true });
  } catch {
    return null;
  }
}

function openIdb(name: string): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(name, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbGet(db: IDBDatabase, key: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(key);
      req.onsuccess = () => resolve(typeof req.result === 'string' ? req.result : null);
      req.onerror = () => resolve(null);
      tx.onabort = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function idbPut(db: IDBDatabase, key: string, value: string): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
}

export async function createFieldJournalStore(
  opts: FieldJournalStoreOptions = {},
): Promise<FieldJournalStore> {
  const safeOpts: FieldJournalStoreOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const debounceMs =
    safeOpts.debounceMs !== undefined &&
    Number.isFinite(safeOpts.debounceMs) &&
    safeOpts.debounceMs >= 0
      ? Math.min(2_147_483_647, safeOpts.debounceMs)
      : DEFAULT_DEBOUNCE_MS;
  const mem = new Map<string, string>();
  let opfsDir: FileSystemDirectoryHandle | null = null;
  let idb: IDBDatabase | null = null;
  let backend: JournalStorageBackend = 'memory';

  if (safeOpts.forceBackend !== 'memory') {
    if (safeOpts.forceBackend === undefined || safeOpts.forceBackend === 'opfs') {
      opfsDir = await resolveOpfsDir(safeOpts.opfsRoot);
      if (opfsDir) backend = 'opfs';
    }
    if (!opfsDir && (safeOpts.forceBackend === undefined || safeOpts.forceBackend === 'idb')) {
      idb = await openIdb(safeOpts.idbName ?? IDB_NAME);
      if (idb) backend = 'idb';
    }
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  const pending = new Map<RingKey, () => FieldJournalSnapshot | null>();
  let inFlightFlush: Promise<void> | null = null;
  let disposed = false;

  async function readRaw(ringKey: RingKey): Promise<string | null> {
    const fileKey = `${hashRingKey(ringKey)}.json`;
    if (opfsDir) {
      try {
        const handle = await opfsDir.getFileHandle(fileKey);
        const file = await handle.getFile();
        return await file.text();
      } catch (err) {
        if (isNotFoundError(err)) return null;
      }
    }
    if (idb) {
      const text = await idbGet(idb, fileKey);
      if (text !== null) return text;
    }
    return mem.get(fileKey) ?? null;
  }

  async function writeRaw(ringKey: RingKey, text: string): Promise<boolean> {
    const fileKey = `${hashRingKey(ringKey)}.json`;
    if (opfsDir) {
      let writable: FileSystemWritableFileStream | null = null;
      try {
        const handle = await opfsDir.getFileHandle(fileKey, { create: true });
        writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
        mem.delete(fileKey);
        return true;
      } catch {
        if (writable) {
          try {
            await writable.abort?.();
          } catch {
            // Ignore abort errors on already-closed or stubbed streams.
          }
        }
        // Fall through to IDB / memory safely without throwing.
      }
    }
    if (idb) {
      const ok = await idbPut(idb, fileKey, text);
      if (ok) {
        mem.delete(fileKey);
        return true;
      }
    }
    mem.set(fileKey, text);
    return true;
  }

  async function drainPending(): Promise<void> {
    while (pending.size > 0) {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      const entries = [...pending.entries()];
      pending.clear();
      for (const [rk, getter] of entries) {
        let raw: string | null = null;
        try {
          const snap = getter();
          if (!snap || typeof snap !== 'object' || Array.isArray(snap)) continue;
          const serialized = JSON.stringify(snap);
          if (typeof serialized !== 'string' || !isWithinByteBudget(serialized)) continue;
          raw = serialized;
        } catch {
          continue;
        }
        await writeRaw(rk, raw);
      }
    }
  }

  async function flush(): Promise<void> {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    while (inFlightFlush !== null || pending.size > 0) {
      if (inFlightFlush !== null) {
        await inFlightFlush;
        continue;
      }
      const run = drainPending().finally(() => {
        if (inFlightFlush === run) inFlightFlush = null;
      });
      inFlightFlush = run;
      await run;
    }
  }

  const onPageHide = (): void => {
    void flush();
  };
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    try {
      window.addEventListener('pagehide', onPageHide);
    } catch {
      // Isolate pagehide listener failures on stub host windows.
    }
  }

  return {
    get backend() {
      return backend;
    },
    async load(ringKey: RingKey): Promise<FieldJournalSnapshot | null> {
      if (!isValidRingKey(ringKey)) return null;
      const raw = await readRaw(ringKey);
      if (!raw) return null;
      return parseSnapshotText(raw, ringKey);
    },
    async save(ringKey: RingKey, snapshot: FieldJournalSnapshot): Promise<boolean> {
      if (
        disposed ||
        !isValidRingKey(ringKey) ||
        !snapshot ||
        typeof snapshot !== 'object' ||
        Array.isArray(snapshot)
      ) {
        return false;
      }
      try {
        const serialized = JSON.stringify(snapshot);
        if (typeof serialized !== 'string' || !isWithinByteBudget(serialized)) return false;
        return await writeRaw(ringKey, serialized);
      } catch {
        return false;
      }
    },
    scheduleSave(ringKey: RingKey, getSnapshot: () => FieldJournalSnapshot | null): void {
      if (disposed || !isValidRingKey(ringKey) || typeof getSnapshot !== 'function') {
        return;
      }
      pending.set(ringKey, getSnapshot);
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        void flush();
      }, debounceMs);
    },
    flush,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pending.clear();
      if (typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
        try {
          window.removeEventListener('pagehide', onPageHide);
        } catch {
          // Isolate teardown listener errors on stub host windows.
        }
      }
      if (idb) {
        try {
          idb.close();
        } catch {
          // ignore close errors
        }
        idb = null;
      }
    },
  };
}
