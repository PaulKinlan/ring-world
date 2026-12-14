// Bounded read-only IndexedDB section extractors for Exploration History (#5983).
import type { RingPos } from '@arcward/core';
import { normalizeCanonicalPath, sanitizeHistoryText } from './links.ts';
import type {
  HistorySectionError,
  RawAtlasRingInfo,
  RawDayPostcardMeta,
  RawFieldJournalInfo,
} from './types.ts';

const MAX_JSON_BYTES = 262_144;
const MAX_ARRAY_ITEMS = 512;

export interface IndexedDbLoadResult {
  readonly atlasRings: RawAtlasRingInfo[];
  readonly fieldJournals: RawFieldJournalInfo[];
  readonly dayPostcards: RawDayPostcardMeta[];
  readonly errors: HistorySectionError[];
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function finiteNumberOrNull(raw: unknown): number | null {
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : null;
}

function validTimestampOrNull(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return null;
  return raw;
}

function readRingPos(raw: unknown): RingPos | null {
  if (!isPlainRecord(raw)) return null;
  const ts0 = finiteNumberOrNull(own(raw, 'ts0'));
  const s = finiteNumberOrNull(own(raw, 's'));
  const u = finiteNumberOrNull(own(raw, 'u'));
  const h = finiteNumberOrNull(own(raw, 'h'));
  if (ts0 === null || s === null || u === null || h === null) return null;
  return { ts0, s, u, h };
}

function parseJsonBounded(raw: string | null): unknown {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_JSON_BYTES) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

function openIdbReadonly(
  idb: IDBFactory,
  name: string,
  expectedStore: string,
): Promise<{ readonly db: IDBDatabase | null; readonly error?: string }> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (res: { readonly db: IDBDatabase | null; readonly error?: string }) => {
      if (settled) return;
      settled = true;
      resolve(res);
    };
    try {
      let abortedUpgrade = false;
      const req = idb.open(name);
      req.onupgradeneeded = () => {
        // Read-only probe: back out before IndexedDB commits an empty v1 schema that blocks the owner store.
        abortedUpgrade = true;
        try {
          req.transaction?.abort();
        } catch {
          // Already aborted.
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(expectedStore)) {
          db.close();
          finish({ db: null });
          return;
        }
        finish({ db });
      };
      req.onerror = (ev) => {
        if (abortedUpgrade) {
          ev?.preventDefault?.();
          finish({ db: null });
          return;
        }
        finish({ db: null, error: `${name} IndexedDB unavailable` });
      };
      req.onblocked = () => finish({ db: null, error: `${name} IndexedDB blocked` });
    } catch {
      finish({ db: null, error: `${name} IndexedDB blocked by storage policy` });
    }
  });
}

function readAllIdbEntries(
  db: IDBDatabase,
  storeName: string,
): Promise<Array<{ readonly key: unknown; readonly value: unknown }>> {
  return new Promise((resolve) => {
    const out: Array<{ readonly key: unknown; readonly value: unknown }> = [];
    try {
      const tx = db.transaction(storeName, 'readonly');
      const store = tx.objectStore(storeName);
      const req = store.openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor || out.length >= MAX_ARRAY_ITEMS) {
          resolve(out);
          return;
        }
        out.push({ key: cursor.key, value: cursor.value });
        cursor.continue();
      };
      req.onerror = () => resolve(out);
      tx.onabort = () => resolve(out);
    } catch {
      resolve(out);
    }
  });
}

/** Reads `arcward-atlas`, `arcward-field-journal-v1`, and `arcward-day-postcards` metadata. */
export async function readIdbSections(idb: IDBFactory | null): Promise<IndexedDbLoadResult> {
  const atlasRings: RawAtlasRingInfo[] = [];
  const fieldJournals: RawFieldJournalInfo[] = [];
  const dayPostcards: RawDayPostcardMeta[] = [];
  const errors: HistorySectionError[] = [];

  if (!idb || typeof idb.open !== 'function') {
    return {
      atlasRings,
      fieldJournals,
      dayPostcards,
      errors: [
        { source: 'atlas-store', message: 'IndexedDB unavailable; survey counts omitted' },
        { source: 'field-journal', message: 'IndexedDB unavailable; journal entries omitted' },
        { source: 'day-postcards', message: 'IndexedDB unavailable; saved postcard bytes omitted' },
      ],
    };
  }

  const atlasConn = await openIdbReadonly(idb, 'arcward-atlas', 'rings');
  if (atlasConn.error) {
    errors.push({ source: 'atlas-store', message: atlasConn.error });
  } else if (atlasConn.db) {
    try {
      const rows = await readAllIdbEntries(atlasConn.db, 'rings');
      for (const row of rows) {
        if (!isPlainRecord(row.value)) continue;
        const rk = sanitizeHistoryText(own(row.value, 'ringKey') ?? row.key, 160);
        if (!rk) continue;
        const snap = own(row.value, 'snapshot');
        const entries =
          isPlainRecord(snap) && Array.isArray(own(snap, 'entries'))
            ? (own(snap, 'entries') as unknown[]).length
            : 0;
        atlasRings.push({
          ringKey: rk,
          entries,
          savedAtMs: validTimestampOrNull(own(row.value, 'savedAtMs')),
        });
      }
    } finally {
      atlasConn.db.close();
    }
  }

  const fjConn = await openIdbReadonly(idb, 'arcward-field-journal-v1', 'journals');
  if (fjConn.error) {
    errors.push({ source: 'field-journal', message: fjConn.error });
  } else if (fjConn.db) {
    try {
      const rows = await readAllIdbEntries(fjConn.db, 'journals');
      for (const row of rows) {
        const parsed =
          typeof row.value === 'string'
            ? parseJsonBounded(row.value)
            : isPlainRecord(row.value)
              ? row.value
              : null;
        if (!isPlainRecord(parsed)) continue;
        const rk = sanitizeHistoryText(own(parsed, 'ringKey') ?? row.key, 160);
        if (!rk) continue;
        const rawEntries = Array.isArray(own(parsed, 'entries'))
          ? (own(parsed, 'entries') as unknown[])
          : [];
        const entries: RawFieldJournalInfo['entries'][number][] = [];
        for (let i = 0; i < rawEntries.length && entries.length < MAX_ARRAY_ITEMS; i++) {
          const e = rawEntries[i];
          if (!isPlainRecord(e)) continue;
          const id = sanitizeHistoryText(own(e, 'id'), 96);
          const pos = readRingPos(own(e, 'pos'));
          if (!id || !pos) continue;
          const rawTags = Array.isArray(own(e, 'tags')) ? (own(e, 'tags') as unknown[]) : [];
          entries.push({
            id,
            seq: finiteNumberOrNull(own(e, 'seq')) ?? i,
            kind: sanitizeHistoryText(own(e, 'kind'), 32) || 'survey',
            pos,
            yawRad: finiteNumberOrNull(own(e, 'yawRad')) ?? undefined,
            pitchRad: finiteNumberOrNull(own(e, 'pitchRad')) ?? undefined,
            sectorCode: sanitizeHistoryText(own(e, 'sectorCode'), 48),
            elevationM: finiteNumberOrNull(own(e, 'elevationM')) ?? 0,
            distanceM: finiteNumberOrNull(own(e, 'distanceM')) ?? undefined,
            tags: rawTags.map((t) => sanitizeHistoryText(t, 32)).filter(Boolean),
            glyph: sanitizeHistoryText(own(e, 'glyph'), 32) || null,
            simTimeS: finiteNumberOrNull(own(e, 'simTimeS')) ?? 0,
            recordedAtMs: validTimestampOrNull(own(e, 'recordedAtMs')),
            pinned: own(e, 'pinned') === true,
            author: sanitizeHistoryText(own(e, 'author'), 48) || 'local',
            note: sanitizeHistoryText(own(e, 'note'), 240) || undefined,
          });
        }
        const rawProvs = Array.isArray(own(parsed, 'visitedProvinces'))
          ? (own(parsed, 'visitedProvinces') as unknown[])
          : [];
        fieldJournals.push({
          ringKey: rk,
          visitedProvinces: rawProvs.filter(
            (n): n is number => typeof n === 'number' && Number.isSafeInteger(n),
          ),
          entries,
        });
      }
    } finally {
      fjConn.db.close();
    }
  }

  const dpConn = await openIdbReadonly(idb, 'arcward-day-postcards', 'days');
  if (dpConn.error) {
    errors.push({ source: 'day-postcards', message: dpConn.error });
  } else if (dpConn.db) {
    try {
      const rows = await readAllIdbEntries(dpConn.db, 'days');
      for (const row of rows) {
        if (!isPlainRecord(row.value)) continue;
        const date = sanitizeHistoryText(own(row.value, 'date') ?? row.key, 32);
        const thumbs = own(row.value, 'thumbnails');
        if (!Array.isArray(thumbs)) continue;
        for (let idx = 0; idx < thumbs.length; idx++) {
          const t = thumbs[idx];
          if (!isPlainRecord(t)) continue;
          const bytes = own(t, 'bytes');
          const hasBytes = bytes instanceof Uint8Array && bytes.byteLength > 0;
          const url = normalizeCanonicalPath(own(t, 'url')).path ?? '';
          dayPostcards.push({
            key: `day-postcard:${date}:${idx}`,
            date,
            index: idx,
            url,
            mime: sanitizeHistoryText(own(t, 'mime'), 32) || 'image/png',
            width: finiteNumberOrNull(own(t, 'width')) ?? 0,
            height: finiteNumberOrNull(own(t, 'height')) ?? 0,
            savedAtMs: validTimestampOrNull(own(t, 'savedAtMs')),
            imageAvailable: hasBytes,
          });
        }
      }
    } finally {
      dpConn.db.close();
    }
  }

  return { atlasRings, fieldJournals, dayPostcards, errors };
}

/** Lazily loads raw photo bytes for a `day-postcard:<date>:<idx>` entry only when opened (#6111). */
export async function loadDayPostcardObjectUrl(
  photoKey: string,
  idb?: IDBFactory | null,
): Promise<{
  readonly available: boolean;
  readonly objectUrl?: string;
  readonly reason?: string;
}> {
  if (!photoKey.startsWith('day-postcard:')) return { available: false };
  const parts = photoKey.split(':');
  const idxRaw = parts.length >= 3 ? parts[parts.length - 1] : undefined;
  const date = parts.length >= 3 ? parts.slice(1, -1).join(':') : '';
  const idx = idxRaw ? Number.parseInt(idxRaw, 10) : -1;
  if (!date || !Number.isInteger(idx) || idx < 0) return { available: false };

  let factory: IDBFactory | null = idb ?? null;
  if (idb === undefined) {
    try {
      factory = typeof globalThis.indexedDB !== 'undefined' ? globalThis.indexedDB : null;
    } catch {
      factory = null;
    }
  }
  if (!factory) return { available: false };

  const conn = await openIdbReadonly(factory, 'arcward-day-postcards', 'days');
  if (!conn.db) return { available: false, ...(conn.error ? { reason: conn.error } : {}) };
  try {
    const row = await new Promise<unknown>((resolve) => {
      try {
        const tx = conn.db?.transaction('days', 'readonly');
        const store = tx?.objectStore('days');
        const req = store?.get(date);
        if (!req) {
          resolve(null);
          return;
        }
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    if (!isPlainRecord(row)) return { available: false };
    const thumbs = own(row, 'thumbnails');
    if (!Array.isArray(thumbs) || idx >= thumbs.length) return { available: false };
    const item = thumbs[idx];
    if (!isPlainRecord(item)) return { available: false };
    const bytes = own(item, 'bytes');
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) return { available: false };
    if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return { available: false };
    }
    const mime = sanitizeHistoryText(own(item, 'mime'), 32) || 'image/png';
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return {
      available: true,
      objectUrl: URL.createObjectURL(new Blob([copy], { type: mime })),
    };
  } finally {
    conn.db.close();
  }
}
