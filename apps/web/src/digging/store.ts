// Private per-ring OPFS edit-log persistence for `?flags=digging` with automatic IndexedDB
// and in-memory fallback (`world-markings/store.ts` & `journal/store.ts` conventions).
// Validates every brush operation on load, isolates tampering/corruption, and never throws.
import type { RingKey } from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  type DigBrushKind,
  type DigBrushPatch,
  MAX_DIG_RADIUS_M,
  MAX_DIG_STRENGTH,
  MIN_DIG_RADIUS_M,
  MIN_DIG_STRENGTH,
} from '@arcward/sim';
import type { VolumeBrushOp } from '@arcward/worldgen';
import { requestPersistentStorageOnce } from '../save-registry/persistence.ts';

export const DIG_EDIT_LOG_STORE_VERSION = 1;
export const DIGGING_OPFS_DIR = 'arcward-digging';
export const DIGGING_IDB_NAME = 'arcward-digging-v1';
export const DIGGING_IDB_VERSION = 1;
export const DIGGING_IDB_STORE = 'rings';
/** Coalescing delay between debounced persistence writes, ms. */
export const DEFAULT_DIG_SAVE_DEBOUNCE_MS = 1_500;
/** Hard cap on persisted edit entries per ring to bound storage footprint cleanly. */
export const MAX_PERSISTED_DIG_EDITS = 512;

/** Maximum accepted persisted OPFS digging save size before rejecting prior to JSON.parse. */
export const MAX_DIGGING_SAVE_BYTES = 1024 * 1024;

export type DiggingStorageBackend = 'opfs' | 'idb' | 'memory';

export interface DiggingPersistedEntry {
  readonly seq: number;
  readonly tick: number;
  readonly op: VolumeBrushOp;
}

export interface DiggingRingSave {
  readonly version: typeof DIG_EDIT_LOG_STORE_VERSION;
  readonly ringKey: RingKey;
  readonly updatedAtMs: number;
  readonly tool?: DigBrushPatch;
  readonly entries: readonly DiggingPersistedEntry[];
}

export interface DiggingStoreRejectInfo {
  readonly reason: 'parse-error' | 'invalid-record';
}

export interface DiggingStore {
  load(ringKey: RingKey): Promise<DiggingRingSave | null>;
  save(record: DiggingRingSave): void;
  /** Writes all pending saves immediately; never rejects on storage failure. */
  flush(): Promise<void>;
  /** Current active persistence backend (`'opfs' | 'idb' | 'memory'`). */
  backend(): DiggingStorageBackend;
  /** Detaches `pagehide` listeners, cancels pending timers, and closes handles. */
  dispose(): void;
}

/** Minimal OPFS file/directory handles so tests can inject deterministic mock storage. */
export interface DigOpfsWritableLike {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

export interface DigOpfsFileHandleLike {
  getFile(): Promise<{ text(): Promise<string> }>;
  createWritable(): Promise<DigOpfsWritableLike>;
}

export interface DigOpfsDirectoryHandleLike {
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<DigOpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<DigOpfsFileHandleLike>;
}

export interface DiggingStoreOptions {
  /** Debounce window for `save()` writes in ms. Default `1500`. */
  readonly debounceMs?: number;
  /** Override OPFS root getter (`null` forces fallback to IndexedDB / memory). */
  readonly getOpfsRoot?: (() => Promise<DigOpfsDirectoryHandleLike>) | null;
  /** Override `globalThis.indexedDB` (`null` forces fallback to in-memory). */
  readonly indexedDB?: IDBFactory | null;
  /** Override IndexedDB database name. Default `'arcward-digging-v1'`. */
  readonly dbName?: string;
  /** Override `pagehide` event target (`null` disables automatic listener registration). */
  readonly eventTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | null;
  /** Optional observer invoked when a persisted file/record fails validation. */
  readonly onRejected?: (ringKey: RingKey, info: DiggingStoreRejectInfo) => void;
}

const VALID_KINDS = new Set<DigBrushKind>(['dig', 'fill', 'flatten', 'smooth']);
const MAX_COORD_ABS = 1_000_000_000;
const MAX_DIGGING_RING_KEY_LEN = 256;
const textEncoder = new TextEncoder();

function ownField(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Deterministic, filesystem-safe hex filename hash for any `RingKey` (zero path traversal). */
export function diggingFileNameForRingKey(rk: RingKey): string {
  const safeKey = typeof rk === 'string' ? rk.slice(0, MAX_DIGGING_RING_KEY_LEN) : '';
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < safeKey.length; i++) {
    const ch = safeKey.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
  }
  return `${h1.toString(16).padStart(8, '0')}${h2.toString(16).padStart(8, '0')}.json`;
}

function defaultGetOpfsRoot(): (() => Promise<DigOpfsDirectoryHandleLike>) | null {
  try {
    const storage = globalThis.navigator?.storage;
    if (storage && typeof storage.getDirectory === 'function') {
      return () => storage.getDirectory() as unknown as Promise<DigOpfsDirectoryHandleLike>;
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

function clampNum(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export function sanitizeBrushOp(raw: unknown): VolumeBrushOp | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const rawKind = ownField(r, 'kind');
  if (typeof rawKind !== 'string' || !VALID_KINDS.has(rawKind as DigBrushKind)) return null;
  const rawCentre = ownField(r, 'centre');
  if (!rawCentre || typeof rawCentre !== 'object' || Array.isArray(rawCentre)) return null;
  const c = rawCentre as Record<string, unknown>;
  const ts0 = ownField(c, 'ts0');
  const s = ownField(c, 's');
  const u = ownField(c, 'u');
  const h = ownField(c, 'h');
  if (
    typeof ts0 !== 'number' ||
    typeof s !== 'number' ||
    typeof u !== 'number' ||
    typeof h !== 'number' ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h) ||
    Math.abs(ts0) > Number.MAX_SAFE_INTEGER ||
    Math.abs(s) > Number.MAX_SAFE_INTEGER ||
    Math.abs(u) > MAX_COORD_ABS ||
    Math.abs(h) > MAX_COORD_ABS
  ) {
    return null;
  }
  const rawRadiusM = ownField(r, 'radiusM');
  if (typeof rawRadiusM !== 'number' || !Number.isFinite(rawRadiusM) || rawRadiusM <= 0) {
    return null;
  }
  const radiusM = clampNum(rawRadiusM, MIN_DIG_RADIUS_M, MAX_DIG_RADIUS_M);
  let strength: number | undefined;
  const rawStrength = ownField(r, 'strength');
  if (rawStrength !== undefined) {
    if (typeof rawStrength !== 'number' || !Number.isFinite(rawStrength) || rawStrength <= 0) {
      return null;
    }
    strength = clampNum(rawStrength, MIN_DIG_STRENGTH, MAX_DIG_STRENGTH);
  }
  const centre = { ts0, s, u, h };
  switch (rawKind as DigBrushKind) {
    case 'dig':
      return {
        kind: 'dig',
        centre,
        radiusM,
        ...(strength !== undefined ? { strength } : {}),
      };
    case 'smooth':
      return {
        kind: 'smooth',
        centre,
        radiusM,
        ...(strength !== undefined ? { strength } : {}),
      };
    case 'flatten': {
      const rawTargetHM = ownField(r, 'targetHM');
      if (
        typeof rawTargetHM !== 'number' ||
        !Number.isFinite(rawTargetHM) ||
        Math.abs(rawTargetHM) > MAX_COORD_ABS
      ) {
        return null;
      }
      return {
        kind: 'flatten',
        centre,
        radiusM,
        targetHM: rawTargetHM,
        ...(strength !== undefined ? { strength } : {}),
      };
    }
    case 'fill': {
      const rawMaterial = ownField(r, 'material');
      if (
        typeof rawMaterial !== 'number' ||
        !Number.isInteger(rawMaterial) ||
        rawMaterial < 0 ||
        rawMaterial > 254
      ) {
        return null;
      }
      return {
        kind: 'fill',
        centre,
        radiusM,
        material: rawMaterial,
        ...(strength !== undefined ? { strength } : {}),
      };
    }
  }
}

function sanitizeToolPatch(raw: unknown): DigBrushPatch | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: {
    kind?: DigBrushKind;
    radiusM?: number;
    strength?: number;
    fillMaterial?: number;
  } = {};
  const rawKind = ownField(r, 'kind');
  if (typeof rawKind === 'string' && VALID_KINDS.has(rawKind as DigBrushKind)) {
    out.kind = rawKind as DigBrushKind;
  }
  const rawRadiusM = ownField(r, 'radiusM');
  if (typeof rawRadiusM === 'number' && Number.isFinite(rawRadiusM)) {
    out.radiusM = clampNum(rawRadiusM, MIN_DIG_RADIUS_M, MAX_DIG_RADIUS_M);
  }
  const rawStrength = ownField(r, 'strength');
  if (typeof rawStrength === 'number' && Number.isFinite(rawStrength)) {
    out.strength = clampNum(rawStrength, MIN_DIG_STRENGTH, MAX_DIG_STRENGTH);
  }
  const rawFillMaterial = ownField(r, 'fillMaterial');
  if (
    typeof rawFillMaterial === 'number' &&
    Number.isInteger(rawFillMaterial) &&
    rawFillMaterial >= 0 &&
    rawFillMaterial <= 254
  ) {
    out.fillMaterial = rawFillMaterial;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Validates a parsed persisted digging edit-log record against `expectedRingKey`. */
export function sanitizeDiggingSave(
  raw: unknown,
  expectedRingKey: RingKey,
): DiggingRingSave | null {
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    typeof expectedRingKey !== 'string' ||
    expectedRingKey.length === 0 ||
    expectedRingKey.length > MAX_DIGGING_RING_KEY_LEN
  ) {
    return null;
  }
  const rec = raw as Record<string, unknown>;
  if (ownField(rec, 'version') !== DIG_EDIT_LOG_STORE_VERSION) return null;
  const recRingKey = ownField(rec, 'ringKey');
  if (typeof recRingKey !== 'string' || recRingKey !== expectedRingKey) return null;
  const rawEntries = ownField(rec, 'entries');
  if (!Array.isArray(rawEntries)) return null;

  const cleanEntries: DiggingPersistedEntry[] = [];
  const startIdx = Math.max(0, rawEntries.length - MAX_PERSISTED_DIG_EDITS);
  for (let i = startIdx; i < rawEntries.length; i++) {
    const item = rawEntries[i];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
    const e = item as Record<string, unknown>;
    const op = sanitizeBrushOp(ownField(e, 'op'));
    if (!op) return null;
    const rawSeq = ownField(e, 'seq');
    const seq =
      typeof rawSeq === 'number' && Number.isSafeInteger(rawSeq) && rawSeq > 0
        ? rawSeq
        : cleanEntries.length + 1;
    const rawTick = ownField(e, 'tick');
    const tick =
      typeof rawTick === 'number' && Number.isFinite(rawTick) && rawTick >= 0
        ? Math.trunc(rawTick)
        : 0;
    cleanEntries.push({ seq, tick, op });
  }

  const rawUpdatedAtMs = ownField(rec, 'updatedAtMs');
  const updatedAtMs =
    typeof rawUpdatedAtMs === 'number' && Number.isFinite(rawUpdatedAtMs) && rawUpdatedAtMs >= 0
      ? rawUpdatedAtMs
      : 0;
  const tool = sanitizeToolPatch(ownField(rec, 'tool'));

  return {
    version: DIG_EDIT_LOG_STORE_VERSION,
    ringKey: expectedRingKey,
    updatedAtMs,
    ...(tool !== undefined ? { tool } : {}),
    entries: cleanEntries,
  };
}

function reportRejected(
  rk: RingKey,
  info: DiggingStoreRejectInfo,
  cb: ((ringKey: RingKey, info: DiggingStoreRejectInfo) => void) | undefined,
): void {
  try {
    obs.count('dig.store.rejected', 1);
    obs.event('dig.store.rejected', { reason: info.reason });
  } catch {
    // Isolate telemetry errors cleanly.
  }
  try {
    cb?.(rk, info);
  } catch {
    // Isolate caller rejection hook errors cleanly.
  }
}

/**
 * Private per-`RingKey` digging edit-log persistence store:
 * 1. Prefers browser-private OPFS (`arcward-digging/<hash>.json`),
 * 2. Automatically falls back to IndexedDB (`arcward-digging-v1`) if OPFS is unavailable/blocked,
 * 3. Falls back cleanly to in-memory storage when both persistent stores fail.
 */
export function createDiggingStore(opts: DiggingStoreOptions = {}): DiggingStore {
  const debounceMs =
    opts.debounceMs !== undefined && Number.isFinite(opts.debounceMs)
      ? Math.max(0, opts.debounceMs)
      : DEFAULT_DIG_SAVE_DEBOUNCE_MS;
  const getOpfsRoot = opts.getOpfsRoot === undefined ? defaultGetOpfsRoot() : opts.getOpfsRoot;
  const idb = opts.indexedDB === undefined ? defaultIndexedDb() : opts.indexedDB;
  const dbName = opts.dbName ?? DIGGING_IDB_NAME;
  const eventTarget = opts.eventTarget === undefined ? defaultEventTarget() : opts.eventTarget;

  const memoryFallback = new Map<RingKey, DiggingRingSave>();
  const pending = new Map<RingKey, DiggingRingSave>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let activeFlush: Promise<void> | null = null;
  let disposed = false;

  let activeBackend: DiggingStorageBackend =
    getOpfsRoot !== null ? 'opfs' : idb !== null ? 'idb' : 'memory';

  let opfsDir: DigOpfsDirectoryHandleLike | null = null;
  let opfsDirPromise: Promise<DigOpfsDirectoryHandleLike | null> | null = null;
  let opfsFailed = getOpfsRoot === null;

  let openDb: IDBDatabase | null = null;
  let openDbPromise: Promise<IDBDatabase | null> | null = null;
  let idbFailed = idb === null;

  const ensureOpfsDir = (): Promise<DigOpfsDirectoryHandleLike | null> => {
    if (opfsFailed || disposed || getOpfsRoot === null) return Promise.resolve(null);
    if (opfsDir !== null) return Promise.resolve(opfsDir);
    if (opfsDirPromise !== null) return opfsDirPromise;
    opfsDirPromise = getOpfsRoot()
      .then((root) => root.getDirectoryHandle(DIGGING_OPFS_DIR, { create: true }))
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
        req = idb.open(dbName, DIGGING_IDB_VERSION);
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
          if (!db.objectStoreNames.contains(DIGGING_IDB_STORE)) {
            db.createObjectStore(DIGGING_IDB_STORE, { keyPath: 'ringKey' });
          }
        } catch {
          // Handled via onerror/onabort.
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

  const writeOpfsBatch = async (batch: readonly DiggingRingSave[]): Promise<boolean> => {
    const dir = await ensureOpfsDir();
    if (!dir) return false;
    try {
      for (const snap of batch) {
        if (disposed) return false;
        const fh = await dir.getFileHandle(diggingFileNameForRingKey(snap.ringKey), {
          create: true,
        });
        if (disposed) return false;
        const writable = await fh.createWritable();
        try {
          if (disposed) return false;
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

  const writeIdbBatch = (db: IDBDatabase, batch: readonly DiggingRingSave[]): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      try {
        const tx = db.transaction(DIGGING_IDB_STORE, 'readwrite');
        const store = tx.objectStore(DIGGING_IDB_STORE);
        for (const snap of batch) {
          store.put({
            version: DIG_EDIT_LOG_STORE_VERSION,
            ringKey: snap.ringKey,
            save: snap,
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

  const performFlush = async (): Promise<void> => {
    while (pending.size > 0 && !disposed) {
      const batch = [...pending.values()];
      pending.clear();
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
          persisted = await writeIdbBatch(db, batch);
        }
      }
      if (persisted) {
        if (batch.some((snap) => snap.entries.length > 0)) {
          void requestPersistentStorageOnce('digging');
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
    if (activeFlush) {
      return activeFlush.then(() => (pending.size > 0 && !disposed ? flush() : undefined));
    }
    if (pending.size === 0) return Promise.resolve();
    activeFlush = performFlush().finally(() => {
      activeFlush = null;
    });
    return activeFlush;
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
    async load(rk: RingKey): Promise<DiggingRingSave | null> {
      if (
        disposed ||
        typeof rk !== 'string' ||
        rk.length === 0 ||
        rk.length > MAX_DIGGING_RING_KEY_LEN
      ) {
        return null;
      }
      const queued = pending.get(rk);
      if (queued !== undefined) return queued;

      if (!opfsFailed) {
        const dir = await ensureOpfsDir();
        if (disposed) return null;
        if (dir !== null) {
          let text: string | null = null;
          try {
            const fh = await dir.getFileHandle(diggingFileNameForRingKey(rk), { create: false });
            const file = await fh.getFile();
            text = await file.text();
          } catch (err) {
            const name = err instanceof Error ? err.name : '';
            if (name === 'NotFoundError') {
              return memoryFallback.get(rk) ?? null;
            }
            opfsFailed = true;
            opfsDir = null;
            activeBackend = !idbFailed ? 'idb' : 'memory';
          }
          if (text !== null) {
            if (
              text.length > MAX_DIGGING_SAVE_BYTES ||
              textEncoder.encode(text).byteLength > MAX_DIGGING_SAVE_BYTES
            ) {
              reportRejected(rk, { reason: 'parse-error' }, opts.onRejected);
              return null;
            }
            let parsed: unknown;
            try {
              parsed = JSON.parse(text);
            } catch {
              reportRejected(rk, { reason: 'parse-error' }, opts.onRejected);
              return null;
            }
            const valid = sanitizeDiggingSave(parsed, rk);
            if (valid === null) {
              reportRejected(rk, { reason: 'invalid-record' }, opts.onRejected);
              return null;
            }
            memoryFallback.set(rk, valid);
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
              const tx = db.transaction(DIGGING_IDB_STORE, 'readonly');
              const req = tx.objectStore(DIGGING_IDB_STORE).get(rk);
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
              Object.hasOwn(raw, 'save')
                ? (raw as { save: unknown }).save
                : raw;
            const valid = sanitizeDiggingSave(candidate, rk);
            if (valid === null) {
              reportRejected(rk, { reason: 'invalid-record' }, opts.onRejected);
              return null;
            }
            memoryFallback.set(rk, valid);
            return valid;
          }
        }
      }

      return memoryFallback.get(rk) ?? null;
    },

    save(record: DiggingRingSave): void {
      if (
        disposed ||
        !record ||
        typeof record !== 'object' ||
        Array.isArray(record) ||
        typeof record.ringKey !== 'string' ||
        record.ringKey.length === 0 ||
        record.ringKey.length > MAX_DIGGING_RING_KEY_LEN ||
        !Array.isArray(record.entries)
      ) {
        return;
      }
      const safeUpdatedAtMs =
        typeof record.updatedAtMs === 'number' &&
        Number.isFinite(record.updatedAtMs) &&
        record.updatedAtMs >= 0
          ? record.updatedAtMs
          : 0;
      const trimmed: DiggingRingSave = {
        version: DIG_EDIT_LOG_STORE_VERSION,
        ringKey: record.ringKey,
        updatedAtMs: safeUpdatedAtMs,
        ...(record.tool !== undefined ? { tool: record.tool } : {}),
        entries:
          record.entries.length > MAX_PERSISTED_DIG_EDITS
            ? record.entries.slice(record.entries.length - MAX_PERSISTED_DIG_EDITS)
            : record.entries.slice(),
      };
      pending.set(trimmed.ringKey, trimmed);
      memoryFallback.set(trimmed.ringKey, trimmed);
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

    backend(): DiggingStorageBackend {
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
        openDb.close();
        openDb = null;
      }
      openDbPromise = null;
      opfsDir = null;
      opfsDirPromise = null;
    },
  };
}
