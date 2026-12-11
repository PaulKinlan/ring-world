// Reads and writes whole stores at the storage layer (localStorage keys, IndexedDB
// databases, private file system folders), so a store with no "give me everything"
// function of its own can still be dumped and restored without changing its files
// (decision 2026-12-11-save-registry-reads-storage-directly, proposed).
//
// Every store sanitises what it loads, so a restored record still passes through its
// owner's own checks the next time the game reads it. Restore while the game is running
// can be overwritten by a store's pending debounced write: the caller reloads the page
// after a restore.
import { locationMatches } from './registry.ts';
import {
  isExportedKind,
  type ObservedStore,
  type RestoreMode,
  type RestoreReport,
  type SaveDefinition,
  type SaveEnv,
  type SaveKind,
  type SaveLocation,
  type SaveRecord,
  type ValidationResult,
} from './types.ts';

/** Default cap on one record, when a store does not state its own. */
export const DEFAULT_MAX_RECORD_BYTES = 1024 * 1024;
/** Default cap on how many records one store may hold in a file. */
export const DEFAULT_MAX_RECORDS = 512;
/** Longest key, database, object store or path name accepted. */
export const MAX_SAVE_NAME_CHARS = 512;
/** Deepest folder nesting read from the private file system. */
const MAX_OPFS_DEPTH = 4;

export interface StorageSaveSpec {
  readonly name: string;
  readonly version: number;
  readonly kind: SaveKind;
  readonly owner: string;
  readonly holds: string;
  readonly locations: readonly SaveLocation[];
  readonly holdsText?: boolean;
  readonly perRing?: boolean;
  /** Default: true for per-ring stores of an exported kind, false otherwise. */
  readonly canMerge?: boolean;
  /** Cap on one record's size. Default `DEFAULT_MAX_RECORD_BYTES`. */
  readonly maxRecordBytes?: number;
  /** Cap on the number of records. Default `DEFAULT_MAX_RECORDS`. */
  readonly maxRecords?: number;
  /**
   * How localStorage values and private files must read: `json` (must parse) or `text`.
   * Default `json`.
   */
  readonly text?: 'json' | 'text';
}

const encoder = new TextEncoder();

/** Rough size of a structured-clone value in bytes. Stops counting past `limit`. */
export function approxBytes(value: unknown, limit = Number.POSITIVE_INFINITY): number {
  let total = 0;
  const seen = new Set<object>();
  const stack: unknown[] = [value];
  while (stack.length > 0 && total <= limit) {
    const v = stack.pop();
    if (v === null || v === undefined) total += 4;
    else if (typeof v === 'string') total += v.length * 2;
    else if (typeof v === 'number') total += 8;
    else if (typeof v === 'boolean') total += 4;
    else if (typeof v === 'bigint') total += 16;
    else if (v instanceof ArrayBuffer) total += v.byteLength;
    else if (ArrayBuffer.isView(v)) total += v.byteLength;
    else if (v instanceof Blob) total += v.size;
    else if (typeof v === 'object') {
      if (seen.has(v)) continue;
      seen.add(v);
      if (v instanceof Map) {
        for (const [k, x] of v) stack.push(k, x);
      } else if (v instanceof Set) {
        for (const x of v) stack.push(x);
      } else if (Array.isArray(v)) {
        for (const x of v) stack.push(x);
      } else {
        for (const k of Object.keys(v)) {
          total += k.length * 2;
          stack.push((v as Record<string, unknown>)[k]);
        }
      }
    }
  }
  return total;
}

/** Size of one record in bytes: its payload plus its name. */
export function recordBytes(rec: SaveRecord, limit = Number.POSITIVE_INFINITY): number {
  if (rec.area === 'local') return encoder.encode(rec.value).byteLength + rec.key.length;
  if (rec.area === 'opfs') return rec.bytes.byteLength + rec.path.length;
  return approxBytes(rec.value, limit) + String(rec.key).length;
}

/** A stable name for a record inside its store: used to spot duplicates and to merge. */
export function recordId(rec: SaveRecord): string {
  if (rec.area === 'local') return `local\n${rec.key}`;
  if (rec.area === 'opfs') return `opfs\n${rec.path}`;
  return `idb\n${rec.db}\n${rec.store}\n${typeof rec.key}\n${rec.key}`;
}

function resolveLocal(env: SaveEnv): Storage | null {
  if (env.local !== undefined) return env.local;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveSession(env: SaveEnv): Storage | null {
  if (env.session !== undefined) return env.session;
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

function resolveIdb(env: SaveEnv): IDBFactory | null {
  if (env.idb !== undefined) return env.idb;
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

async function resolveOpfsRoot(env: SaveEnv): Promise<FileSystemDirectoryHandle | null> {
  try {
    if (env.opfsRoot !== undefined) return env.opfsRoot ? await env.opfsRoot() : null;
    const storage = globalThis.navigator?.storage;
    if (!storage || typeof storage.getDirectory !== 'function') return null;
    return await storage.getDirectory();
  } catch {
    return null;
  }
}

function resolveCaches(env: SaveEnv): CacheStorage | null {
  if (env.caches !== undefined) return env.caches;
  try {
    return globalThis.caches ?? null;
  } catch {
    return null;
  }
}

function storageKeys(storage: Storage | null): string[] {
  const keys: string[] = [];
  if (!storage) return keys;
  try {
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i);
      if (typeof k === 'string') keys.push(k);
    }
  } catch {
    // Blocked storage reads as empty.
  }
  return keys;
}

async function idbNames(idb: IDBFactory | null): Promise<string[]> {
  if (!idb || typeof idb.databases !== 'function') return [];
  try {
    const list = await idb.databases();
    return list.map((d) => d.name).filter((n): n is string => typeof n === 'string');
  } catch {
    return [];
  }
}

type DirEntries = AsyncIterable<[string, FileSystemHandle]>;

async function opfsEntries(dir: FileSystemDirectoryHandle): Promise<[string, FileSystemHandle][]> {
  const out: [string, FileSystemHandle][] = [];
  try {
    for await (const entry of (dir as unknown as { entries(): DirEntries }).entries()) {
      out.push(entry);
    }
  } catch {
    // An unreadable folder reads as empty.
  }
  return out;
}

/** Everything the browser holds for this origin, by area and name. */
export async function observeBrowserStorage(env: SaveEnv = {}): Promise<ObservedStore[]> {
  const out: ObservedStore[] = [];
  for (const name of storageKeys(resolveLocal(env))) out.push({ area: 'local', name });
  for (const name of storageKeys(resolveSession(env))) out.push({ area: 'session', name });
  for (const name of await idbNames(resolveIdb(env))) out.push({ area: 'idb', name });
  const root = await resolveOpfsRoot(env);
  if (root) for (const [name] of await opfsEntries(root)) out.push({ area: 'opfs', name });
  const caches = resolveCaches(env);
  if (caches) {
    try {
      for (const name of await caches.keys()) out.push({ area: 'cache', name });
    } catch {
      // Blocked Cache Storage reads as empty.
    }
  }
  return out;
}

function reqDone<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });
}

/** Opens a database that already exists, without ever creating or upgrading it. */
function openExisting(idb: IDBFactory, name: string): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(name);
    } catch {
      resolve(null);
      return;
    }
    req.onupgradeneeded = () => {
      // It did not exist: back out so the owner still gets to create it properly.
      try {
        req.transaction?.abort();
      } catch {
        // Already aborted.
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = (ev) => {
      ev.preventDefault?.();
      resolve(null);
    };
    req.onblocked = () => resolve(null);
  });
}

/** Opens a database for writing, creating it the way its owner would if it is missing. */
function openForRestore(
  idb: IDBFactory,
  name: string,
  schema: NonNullable<SaveLocation['idb']>,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = idb.open(name, schema.version);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of schema.stores) {
        if (!db.objectStoreNames.contains(s.name)) {
          db.createObjectStore(s.name, s.keyPath === null ? undefined : { keyPath: s.keyPath });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error(`could not open database ${name}`));
    req.onblocked = () => reject(new Error(`database ${name} is in use by another tab`));
  });
}

function isSimpleKey(k: unknown): k is string | number {
  return typeof k === 'string' || (typeof k === 'number' && Number.isFinite(k));
}

async function dumpIdb(idb: IDBFactory, name: string, out: SaveRecord[]): Promise<void> {
  const db = await openExisting(idb, name);
  if (!db) return;
  try {
    const stores = [...db.objectStoreNames];
    if (stores.length === 0) return;
    const tx = db.transaction(stores, 'readonly');
    const done = txDone(tx);
    const reads = stores.map(async (store) => {
      const os = tx.objectStore(store);
      const [keys, values] = await Promise.all([reqDone(os.getAllKeys()), reqDone(os.getAll())]);
      keys.forEach((key, i) => {
        // Every store here keys by a ring key or a file name. Other key types are skipped.
        if (isSimpleKey(key)) out.push({ area: 'idb', db: name, store, key, value: values[i] });
      });
    });
    await Promise.all(reads);
    await done;
  } finally {
    db.close();
  }
}

async function dumpOpfs(
  handle: FileSystemHandle,
  path: string,
  depth: number,
  out: SaveRecord[],
): Promise<void> {
  if (handle.kind === 'file') {
    const file = await (handle as FileSystemFileHandle).getFile();
    out.push({ area: 'opfs', path, bytes: new Uint8Array(await file.arrayBuffer()) });
    return;
  }
  if (depth >= MAX_OPFS_DEPTH) return;
  for (const [name, child] of await opfsEntries(handle as FileSystemDirectoryHandle)) {
    await dumpOpfs(child, `${path}/${name}`, depth + 1, out);
  }
}

async function writeOpfsFile(
  root: FileSystemDirectoryHandle,
  path: string,
  bytes: Uint8Array,
): Promise<void> {
  const parts = path.split('/');
  const fileName = parts.pop() as string;
  let dir = root;
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create: true });
  const fh = await dir.getFileHandle(fileName, { create: true });
  const writable = await fh.createWritable();
  try {
    await writable.write(bytes as unknown as BufferSource);
    await writable.close();
  } catch (e) {
    await writable.abort().catch(() => {});
    throw e;
  }
}

function safeName(s: unknown): s is string {
  if (typeof s !== 'string' || s.length === 0 || s.length > MAX_SAVE_NAME_CHARS) return false;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return false;
  }
  return true;
}

function safeOpfsPath(path: unknown): path is string {
  if (!safeName(path)) return false;
  const parts = path.split('/');
  if (parts.length > MAX_OPFS_DEPTH + 1) return false;
  return parts.every((p) => p.length > 0 && p !== '.' && p !== '..' && !p.includes('\\'));
}

/**
 * Builds a full registry entry from a list of storage locations. Kinds that are never
 * exported (`device`, `cache`, `session`) get an entry that dumps nothing and refuses to
 * restore: they are on the list so the completeness tests know them.
 */
export function defineStorageSave(spec: StorageSaveSpec, env: SaveEnv = {}): SaveDefinition {
  const exported = isExportedKind(spec.kind);
  const perRing = spec.perRing ?? false;
  const canMerge = exported && (spec.canMerge ?? perRing);
  const maxRecordBytes = spec.maxRecordBytes ?? DEFAULT_MAX_RECORD_BYTES;
  const maxRecords = spec.maxRecords ?? DEFAULT_MAX_RECORDS;
  const textMode = spec.text ?? 'json';
  const decoder = new TextDecoder('utf-8', { fatal: true });

  const locFor = (area: SaveLocation['area'], name: string): SaveLocation | undefined =>
    spec.locations.find((loc) => locationMatches(loc, area, name));

  const checkText = (what: string, text: string, problems: string[]): void => {
    if (textMode !== 'json') return;
    try {
      JSON.parse(text);
    } catch {
      problems.push(`${what} is not valid JSON`);
    }
  };

  const validate = (records: readonly SaveRecord[]): ValidationResult => {
    const problems: string[] = [];
    if (!exported) return { ok: false, problems: [`"${spec.name}" is never loaded from a file`] };
    if (!Array.isArray(records)) return { ok: false, problems: ['records is not a list'] };
    if (records.length > maxRecords) {
      return { ok: false, problems: [`${records.length} records, the limit is ${maxRecords}`] };
    }
    const seen = new Set<string>();
    records.forEach((rec, i) => {
      const what = `record ${i}`;
      if (!rec || typeof rec !== 'object') {
        problems.push(`${what} is not a record`);
        return;
      }
      if (rec.area === 'local') {
        if (!safeName(rec.key) || !locFor('local', rec.key)) {
          problems.push(`${what} has a key this store does not use`);
          return;
        }
        if (typeof rec.value !== 'string') {
          problems.push(`${what} is not text`);
          return;
        }
        if (rec.value.length > maxRecordBytes) {
          problems.push(`${what} is larger than ${maxRecordBytes} bytes`);
          return;
        }
        checkText(what, rec.value, problems);
      } else if (rec.area === 'idb') {
        const loc = safeName(rec.db) ? locFor('idb', rec.db) : undefined;
        const schema = loc?.idb?.stores.find((s) => s.name === rec.store);
        if (!schema) {
          problems.push(`${what} names a database or table this store does not use`);
          return;
        }
        if (!isSimpleKey(rec.key) || (typeof rec.key === 'string' && !safeName(rec.key))) {
          problems.push(`${what} has a bad key`);
          return;
        }
        if (schema.keyPath !== null) {
          const v = rec.value as Record<string, unknown> | null;
          const plain = v !== null && typeof v === 'object' && !Array.isArray(v);
          if (!plain || !Object.hasOwn(v, schema.keyPath) || v[schema.keyPath] !== rec.key) {
            problems.push(`${what} does not carry its own key`);
            return;
          }
        }
        if (approxBytes(rec.value, maxRecordBytes) > maxRecordBytes) {
          problems.push(`${what} is larger than ${maxRecordBytes} bytes`);
          return;
        }
      } else if (rec.area === 'opfs') {
        if (!safeOpfsPath(rec.path) || !locFor('opfs', rec.path.split('/')[0] as string)) {
          problems.push(`${what} has a path this store does not use`);
          return;
        }
        if (!(rec.bytes instanceof Uint8Array)) {
          problems.push(`${what} is not bytes`);
          return;
        }
        if (rec.bytes.byteLength > maxRecordBytes) {
          problems.push(`${what} is larger than ${maxRecordBytes} bytes`);
          return;
        }
        try {
          checkText(what, decoder.decode(rec.bytes), problems);
        } catch {
          problems.push(`${what} is not valid UTF-8 text`);
          return;
        }
      } else {
        problems.push(`${what} has an unknown storage area`);
        return;
      }
      const id = recordId(rec);
      if (seen.has(id)) problems.push(`${what} appears twice`);
      seen.add(id);
    });
    return { ok: problems.length === 0, problems };
  };

  const dump = async (): Promise<SaveRecord[]> => {
    const out: SaveRecord[] = [];
    if (!exported) return out;
    const local = resolveLocal(env);
    if (local && spec.locations.some((l) => l.area === 'local')) {
      for (const key of storageKeys(local)) {
        if (!locFor('local', key)) continue;
        const value = local.getItem(key);
        if (typeof value === 'string') out.push({ area: 'local', key, value });
      }
    }
    const idb = resolveIdb(env);
    if (idb && spec.locations.some((l) => l.area === 'idb')) {
      for (const name of await idbNames(idb)) {
        if (locFor('idb', name)) await dumpIdb(idb, name, out);
      }
    }
    if (spec.locations.some((l) => l.area === 'opfs')) {
      const root = await resolveOpfsRoot(env);
      if (root) {
        for (const [name, handle] of await opfsEntries(root)) {
          if (locFor('opfs', name)) await dumpOpfs(handle, name, 0, out);
        }
      }
    }
    out.sort((a, b) => (recordId(a) < recordId(b) ? -1 : 1));
    return out;
  };

  const restore = async (
    records: readonly SaveRecord[],
    mode: RestoreMode,
  ): Promise<RestoreReport> => {
    if (mode !== 'replace' && mode !== 'merge') throw new TypeError('restore: unknown mode');
    if (mode === 'merge' && !canMerge) throw new Error(`"${spec.name}" cannot be merged`);
    const checked = validate(records);
    if (!checked.ok) {
      throw new Error(
        `"${spec.name}" was not restored: ${checked.problems.slice(0, 3).join('; ')}`,
      );
    }
    const existing = await dump();
    const have = new Set(existing.map(recordId));
    const incoming = new Set(records.map(recordId));
    const toWrite = mode === 'merge' ? records.filter((r) => !have.has(recordId(r))) : records;
    const toRemove = mode === 'replace' ? existing.filter((r) => !incoming.has(recordId(r))) : [];

    const local = resolveLocal(env);
    const idb = resolveIdb(env);
    const needsLocal = toWrite.some((r) => r.area === 'local');
    const needsIdb = toWrite.some((r) => r.area === 'idb');
    const needsOpfs = toWrite.some((r) => r.area === 'opfs');
    const root =
      needsOpfs || toRemove.some((r) => r.area === 'opfs') ? await resolveOpfsRoot(env) : null;
    if (needsLocal && !local)
      throw new Error(`"${spec.name}" needs local storage, which is blocked`);
    if (needsIdb && !idb) throw new Error(`"${spec.name}" needs IndexedDB, which is blocked`);
    if (needsOpfs && !root) throw new Error(`"${spec.name}" needs private file storage`);

    // IndexedDB first: one transaction per database, so each database is all or nothing.
    const dbNames = new Set<string>();
    for (const r of [...toWrite, ...toRemove]) if (r.area === 'idb') dbNames.add(r.db);
    for (const name of dbNames) {
      const schema = locFor('idb', name)?.idb;
      if (!idb || !schema) continue;
      const db = await openForRestore(idb, name, schema);
      try {
        const stores = schema.stores
          .map((s) => s.name)
          .filter((s) => db.objectStoreNames.contains(s));
        const tx = db.transaction(stores, 'readwrite');
        const done = txDone(tx);
        for (const r of toRemove) {
          if (r.area === 'idb' && r.db === name && stores.includes(r.store)) {
            tx.objectStore(r.store).delete(r.key);
          }
        }
        for (const r of toWrite) {
          if (r.area !== 'idb' || r.db !== name) continue;
          const keyPath = schema.stores.find((s) => s.name === r.store)?.keyPath;
          if (keyPath === null) tx.objectStore(r.store).put(r.value, r.key);
          else tx.objectStore(r.store).put(r.value);
        }
        await done;
      } finally {
        db.close();
      }
    }
    for (const r of toRemove) {
      if (r.area === 'local') local?.removeItem(r.key);
      if (r.area === 'opfs' && root) {
        const parts = r.path.split('/');
        const fileName = parts.pop() as string;
        try {
          let dir = root;
          for (const part of parts) dir = await dir.getDirectoryHandle(part);
          await dir.removeEntry(fileName);
        } catch {
          // Already gone.
        }
      }
    }
    for (const r of toWrite) {
      if (r.area === 'local') local?.setItem(r.key, r.value);
      if (r.area === 'opfs' && root) await writeOpfsFile(root, r.path, r.bytes);
    }
    return {
      written: toWrite.length,
      kept: mode === 'merge' ? records.length - toWrite.length : 0,
      removed: toRemove.length,
    };
  };

  return {
    name: spec.name,
    version: spec.version,
    kind: spec.kind,
    owner: spec.owner,
    holds: spec.holds,
    locations: spec.locations,
    holdsText: spec.holdsText ?? false,
    perRing,
    canMerge,
    dump,
    validate,
    restore,
  };
}
