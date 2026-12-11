// Bounded browser-local persistence for postcards captured on daily rings (#4978).
// Stores downscaled plain `{ bytes: Uint8Array, mime, ... }` records keyed by UTC date in
// IndexedDB (`arcward-day-postcards`) so records also serialize cleanly through save-registry
// and `.arcward` world files.

import { dayNumber, dayOf, ringOfTheDay } from '@arcward/address';
import { markedDay } from './route.ts';

export const DAY_POSTCARDS_DB_NAME = 'arcward-day-postcards';
export const DAY_POSTCARDS_DB_VERSION = 1;
export const DAY_POSTCARDS_STORE_NAME = 'days';

/** Maximum thumbnails stored per UTC date (keeps the newest captures). */
export const MAX_POSTCARDS_PER_DAY = 4;
/** Target thumbnail bounding box (16:10 fits 16:9 cleanly at ~240x135). */
export const MAX_THUMB_WIDTH = 240;
export const MAX_THUMB_HEIGHT = 150;
/** Byte cap on one thumbnail (`Uint8Array`). */
export const MAX_THUMB_BYTES = 96 * 1024;
/** Byte cap across all thumbnails kept for a single day. */
export const MAX_DAY_POSTCARDS_BYTES = 256 * 1024;

const MAX_URL_CHARS = 512;
const MAX_SOURCE_DIM = 8192;

export type ThumbnailMime = 'image/webp' | 'image/jpeg' | 'image/png';

const ALLOWED_THUMB_MIMES: ReadonlySet<ThumbnailMime> = new Set([
  'image/webp',
  'image/jpeg',
  'image/png',
]);

export interface DayPostcardThumbnail {
  readonly mime: ThumbnailMime;
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly url: string;
  readonly savedAtMs: number;
}

export interface DayPostcardsRecord {
  readonly date: string;
  readonly thumbnails: readonly DayPostcardThumbnail[];
}

export interface PostcardThumbnailSource {
  readonly blob: Blob;
  readonly width: number;
  readonly height: number;
  readonly url: string;
}

export interface EncodedThumbnail {
  readonly mime: ThumbnailMime;
  readonly bytes: Uint8Array;
  readonly width: number;
  readonly height: number;
}

export interface DayPostcardsSource {
  loadAll(): Promise<Map<string, DayPostcardThumbnail[]>>;
}

export interface DayPostcardsStore extends DayPostcardsSource {
  save(date: string, source: PostcardThumbnailSource): Promise<DayPostcardThumbnail | null>;
  loadDay(date: string): Promise<DayPostcardThumbnail[]>;
  /** Waits for any queued thumbnail encoding/writes to settle. */
  flush(): Promise<void>;
  dispose(): void;
}

export interface DayPostcardsStoreOptions {
  readonly dbName?: string;
  readonly indexedDB?: IDBFactory | null;
  readonly now?: () => number;
  readonly makeThumbnail?: (source: PostcardThumbnailSource) => Promise<EncodedThumbnail | null>;
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f || (code >= 0x80 && code <= 0x9f)) return true;
  }
  return false;
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/** Validates an allowed raster image MIME type (never SVG/HTML). */
export function sanitizeThumbMime(raw: unknown): ThumbnailMime | null {
  if (typeof raw !== 'string') return null;
  const clean = raw.split(';')[0]?.trim().toLowerCase() ?? '';
  return ALLOWED_THUMB_MIMES.has(clean as ThumbnailMime) ? (clean as ThumbnailMime) : null;
}

/** Normalizes a capture URL to a bounded safe path or HTTP(S) URL, rejecting scripts/data URIs. */
export function sanitizePostcardUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_URL_CHARS || hasControlChar(trimmed)) return '';
  if (trimmed.startsWith('//')) return '';
  try {
    const parsed = new URL(trimmed, 'https://arcward.invalid');
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (parsed.origin === 'https://arcward.invalid' || parsed.origin === 'https://arcward.app') {
      return `${parsed.pathname}${parsed.search}${parsed.hash}`.slice(0, MAX_URL_CHARS);
    }
    return parsed.href.slice(0, MAX_URL_CHARS);
  } catch {
    return '';
  }
}

/** Extracts the ring slug from a postcard path/URL (`/r/<ring>/...`), if present. */
export function extractRingFromPostcardUrl(raw: unknown): string | undefined {
  const safe = sanitizePostcardUrl(raw);
  if (!safe) return undefined;
  try {
    const pathname = new URL(safe, 'https://arcward.invalid').pathname;
    const match = /^\/r\/([a-z0-9-]+)(?:\/|$)/i.exec(pathname);
    return match?.[1]?.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * Resolves which UTC calendar day a captured postcard belongs to while on a daily ring.
 * Returns `undefined` when the player is on another ring or a capture URL race does not match.
 */
export function resolvePostcardCaptureDay(input: {
  readonly nowMs: number;
  readonly hash: string;
  readonly ringName: string;
  readonly captureUrl?: string;
}): string | undefined {
  if (typeof input.ringName !== 'string' || !input.ringName) return undefined;
  const today = dayOf(input.nowMs);
  const todays = ringOfTheDay(today);
  const activeDate = input.ringName === todays.ring ? today : markedDay(input.hash, input.ringName);
  if (!activeDate) return undefined;
  if (input.captureUrl) {
    const urlRing = extractRingFromPostcardUrl(input.captureUrl);
    if (urlRing && urlRing !== ringOfTheDay(activeDate).ring) return undefined;
  }
  return activeDate;
}

/** Computes target dimensions fitting inside `maxWidth x maxHeight` while keeping aspect ratio. */
export function fitThumbSize(
  width: number,
  height: number,
  maxWidth = MAX_THUMB_WIDTH,
  maxHeight = MAX_THUMB_HEIGHT,
): { width: number; height: number } {
  const w = Number.isFinite(width) && width > 0 ? Math.min(MAX_SOURCE_DIM, Math.round(width)) : 1;
  const h =
    Number.isFinite(height) && height > 0 ? Math.min(MAX_SOURCE_DIM, Math.round(height)) : 1;
  const scale = Math.min(1, maxWidth / w, maxHeight / h);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

function toThumbBytes(raw: unknown): Uint8Array | null {
  if (raw instanceof Uint8Array) {
    if (raw.byteLength === 0 || raw.byteLength > MAX_THUMB_BYTES) return null;
    return new Uint8Array(raw);
  }
  if (raw instanceof ArrayBuffer) {
    if (raw.byteLength === 0 || raw.byteLength > MAX_THUMB_BYTES) return null;
    return new Uint8Array(raw.slice(0));
  }
  if (ArrayBuffer.isView(raw)) {
    if (raw.byteLength === 0 || raw.byteLength > MAX_THUMB_BYTES) return null;
    return new Uint8Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  }
  return null;
}

/** Validates and normalizes one stored thumbnail record from IndexedDB or restore input. */
export function sanitizeThumbnail(raw: unknown): DayPostcardThumbnail | null {
  if (!isPlainRecord(raw)) return null;
  const mime = sanitizeThumbMime(raw.mime);
  const bytes = toThumbBytes(raw.bytes);
  const width =
    typeof raw.width === 'number' && Number.isFinite(raw.width) && raw.width >= 1
      ? Math.min(MAX_SOURCE_DIM, Math.round(raw.width))
      : 0;
  const height =
    typeof raw.height === 'number' && Number.isFinite(raw.height) && raw.height >= 1
      ? Math.min(MAX_SOURCE_DIM, Math.round(raw.height))
      : 0;
  const savedAtMs =
    typeof raw.savedAtMs === 'number' && Number.isFinite(raw.savedAtMs) && raw.savedAtMs >= 0
      ? Math.floor(raw.savedAtMs)
      : 0;
  if (!mime || !bytes || width === 0 || height === 0) return null;
  return {
    mime,
    bytes,
    width,
    height,
    url: sanitizePostcardUrl(raw.url),
    savedAtMs,
  };
}

function enforceDayBudget(list: DayPostcardThumbnail[]): DayPostcardThumbnail[] {
  const bounded = list.slice(-MAX_POSTCARDS_PER_DAY);
  let total = bounded.reduce((sum, item) => sum + item.bytes.byteLength, 0);
  while (bounded.length > 1 && total > MAX_DAY_POSTCARDS_BYTES) {
    const dropped = bounded.shift();
    if (dropped) total -= dropped.bytes.byteLength;
  }
  return total <= MAX_DAY_POSTCARDS_BYTES ? bounded : bounded.slice(-1);
}

/** Sanitizes a per-day IndexedDB record; returns `null` if corrupt or empty. */
export function sanitizeDayRecord(raw: unknown): DayPostcardsRecord | null {
  if (!isPlainRecord(raw)) return null;
  if (typeof raw.date !== 'string' || dayNumber(raw.date) === undefined) return null;
  if (!Array.isArray(raw.thumbnails)) return null;
  const clean: DayPostcardThumbnail[] = [];
  for (const item of raw.thumbnails) {
    const thumb = sanitizeThumbnail(item);
    if (thumb) clean.push(thumb);
  }
  const thumbnails = enforceDayBudget(clean);
  if (thumbnails.length === 0) return null;
  return { date: raw.date, thumbnails };
}

/** Appends a thumbnail to a day's list while enforcing per-day count and byte caps. */
export function appendDayThumbnail(
  existing: readonly DayPostcardThumbnail[],
  incoming: DayPostcardThumbnail,
): DayPostcardThumbnail[] {
  return enforceDayBudget([...existing, incoming]);
}

function canvasToBlob(
  canvas: HTMLCanvasElement,
  mime: ThumbnailMime,
  quality: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

async function encodeScaledSurface(
  bitmap: ImageBitmap,
  width: number,
  height: number,
): Promise<EncodedThumbnail | null> {
  const attempts: ReadonlyArray<{ mime: ThumbnailMime; quality: number }> = [
    { mime: 'image/webp', quality: 0.8 },
    { mime: 'image/jpeg', quality: 0.78 },
    { mime: 'image/jpeg', quality: 0.55 },
    { mime: 'image/png', quality: 1 },
  ];

  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(bitmap, 0, 0, width, height);
      for (const attempt of attempts) {
        try {
          const blob = await canvas.convertToBlob({ type: attempt.mime, quality: attempt.quality });
          const mime = sanitizeThumbMime(blob.type);
          if (!mime || blob.size === 0 || blob.size > MAX_THUMB_BYTES) continue;
          return { mime, bytes: new Uint8Array(await blob.arrayBuffer()), width, height };
        } catch {
          // Try next MIME format.
        }
      }
      return null;
    }
  }

  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    try {
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(bitmap, 0, 0, width, height);
      for (const attempt of attempts) {
        const blob = await canvasToBlob(canvas, attempt.mime, attempt.quality);
        const mime = blob ? sanitizeThumbMime(blob.type) : null;
        if (!blob || !mime || blob.size === 0 || blob.size > MAX_THUMB_BYTES) continue;
        return { mime, bytes: new Uint8Array(await blob.arrayBuffer()), width, height };
      }
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }
  return null;
}

/** Downscales and compresses a captured postcard Blob into a small raster thumbnail. */
export async function defaultMakeThumbnail(
  source: PostcardThumbnailSource,
): Promise<EncodedThumbnail | null> {
  if (!source?.blob || typeof source.blob.arrayBuffer !== 'function') return null;
  if (source.blob.size <= 0) return null;
  if (typeof createImageBitmap === 'function') {
    let bitmap: ImageBitmap | null = null;
    try {
      bitmap = await createImageBitmap(source.blob);
      const target = fitThumbSize(bitmap.width || source.width, bitmap.height || source.height);
      const encoded = await encodeScaledSurface(bitmap, target.width, target.height);
      if (encoded) return encoded;
    } catch {
      // Fall through to bounded direct raster storage only when already small.
    } finally {
      bitmap?.close();
    }
  }
  const mime = sanitizeThumbMime(source.blob.type);
  if (!mime || source.blob.size > MAX_THUMB_BYTES) return null;
  const target = fitThumbSize(source.width, source.height);
  const bytes = new Uint8Array(await source.blob.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_THUMB_BYTES) return null;
  return { mime, bytes, width: target.width, height: target.height };
}

function defaultIndexedDb(): IDBFactory | null {
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

/** Opens and manages the bounded IndexedDB store for daily ring postcard thumbnails. */
export function createDayPostcardsStore(opts: DayPostcardsStoreOptions = {}): DayPostcardsStore {
  const rawDb = typeof opts.dbName === 'string' ? opts.dbName.trim() : '';
  const dbName =
    rawDb.length > 0 && rawDb.length <= 128 && !hasControlChar(rawDb)
      ? rawDb
      : DAY_POSTCARDS_DB_NAME;
  const rawIdb = opts.indexedDB === undefined ? defaultIndexedDb() : opts.indexedDB;
  const idb =
    rawIdb && typeof rawIdb === 'object' && typeof rawIdb.open === 'function' ? rawIdb : null;
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const makeThumbnail =
    typeof opts.makeThumbnail === 'function' ? opts.makeThumbnail : defaultMakeThumbnail;

  let openDb: IDBDatabase | null = null;
  let openPromise: Promise<IDBDatabase | null> | null = null;
  let unavailable = idb === null;
  let disposed = false;
  let writeChain: Promise<unknown> = Promise.resolve();

  const ensureOpen = (): Promise<IDBDatabase | null> => {
    if (unavailable || disposed || idb === null) return Promise.resolve(null);
    if (openDb !== null) return Promise.resolve(openDb);
    if (openPromise !== null) return openPromise;
    openPromise = new Promise<IDBDatabase | null>((resolve) => {
      let req: IDBOpenDBRequest;
      try {
        req = idb.open(dbName, DAY_POSTCARDS_DB_VERSION);
      } catch {
        unavailable = true;
        openPromise = null;
        resolve(null);
        return;
      }
      req.onupgradeneeded = () => {
        try {
          const db = req.result;
          if (!db.objectStoreNames.contains(DAY_POSTCARDS_STORE_NAME)) {
            db.createObjectStore(DAY_POSTCARDS_STORE_NAME, { keyPath: 'date' });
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
            // Ignore teardown close errors.
          }
          openPromise = null;
          resolve(null);
          return;
        }
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            // Ignore close errors.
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
        unavailable = true;
        openPromise = null;
        resolve(null);
      };
      req.onblocked = () => {
        openPromise = null;
        resolve(null);
      };
    });
    return openPromise;
  };

  const writeDayRecord = (
    db: IDBDatabase,
    date: string,
    thumb: DayPostcardThumbnail,
  ): Promise<DayPostcardThumbnail | null> =>
    new Promise((resolve) => {
      let settled = false;
      const done = (saved: DayPostcardThumbnail | null): void => {
        if (settled) return;
        settled = true;
        resolve(saved);
      };
      try {
        const tx = db.transaction(DAY_POSTCARDS_STORE_NAME, 'readwrite');
        const store = tx.objectStore(DAY_POSTCARDS_STORE_NAME);
        const getReq = store.get(date);
        getReq.onsuccess = () => {
          const existing = sanitizeDayRecord(getReq.result)?.thumbnails ?? [];
          const next = appendDayThumbnail(existing, thumb);
          const record: DayPostcardsRecord = { date, thumbnails: next };
          try {
            store.put(record);
          } catch {
            done(null);
          }
        };
        getReq.onerror = () => {
          const record: DayPostcardsRecord = { date, thumbnails: [thumb] };
          try {
            store.put(record);
          } catch {
            done(null);
          }
        };
        tx.oncomplete = () => done(thumb);
        tx.onerror = () => done(null);
        tx.onabort = () => done(null);
      } catch {
        done(null);
      }
    });

  const enqueueSave = async (
    date: string,
    source: PostcardThumbnailSource,
  ): Promise<DayPostcardThumbnail | null> => {
    if (disposed || unavailable || dayNumber(date) === undefined) return null;
    const encoded = await makeThumbnail(source);
    if (!encoded || disposed) return null;
    const rawSavedAt = now();
    const savedAtMs =
      typeof rawSavedAt === 'number' && Number.isFinite(rawSavedAt) && rawSavedAt >= 0
        ? Math.floor(rawSavedAt)
        : 0;
    const thumb = sanitizeThumbnail({
      mime: encoded.mime,
      bytes: encoded.bytes,
      width: encoded.width,
      height: encoded.height,
      url: source.url,
      savedAtMs,
    });
    if (!thumb) return null;
    const db = await ensureOpen();
    if (!db || disposed) return null;
    return writeDayRecord(db, date, thumb);
  };

  return {
    save(date, source) {
      const next = writeChain.then(
        () => enqueueSave(date, source),
        () => enqueueSave(date, source),
      );
      writeChain = next;
      return next;
    },
    async loadAll() {
      await writeChain.catch(() => undefined);
      const out = new Map<string, DayPostcardThumbnail[]>();
      if (disposed || unavailable) return out;
      const db = await ensureOpen();
      if (!db || disposed) return out;
      return new Promise((resolve) => {
        let settled = false;
        const done = (): void => {
          if (settled) return;
          settled = true;
          resolve(out);
        };
        try {
          const tx = db.transaction(DAY_POSTCARDS_STORE_NAME, 'readonly');
          const store = tx.objectStore(DAY_POSTCARDS_STORE_NAME);
          const req = store.getAll();
          req.onsuccess = () => {
            const rows = Array.isArray(req.result) ? req.result : [];
            for (const row of rows) {
              const rec = sanitizeDayRecord(row);
              if (rec) out.set(rec.date, [...rec.thumbnails]);
            }
          };
          tx.oncomplete = done;
          tx.onerror = done;
          tx.onabort = done;
        } catch {
          done();
        }
      });
    },
    async loadDay(date) {
      if (dayNumber(date) === undefined) return [];
      const all = await this.loadAll();
      return all.get(date) ?? [];
    },
    async flush() {
      await writeChain.catch(() => undefined);
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      openPromise = null;
      const db = openDb;
      openDb = null;
      if (db) {
        try {
          db.close();
        } catch {
          // Ignore close failures during teardown.
        }
      }
    },
  };
}
