// Privacy-safe HTTP client for the Ring of the Day shared atlas (`collector-day-atlas`, #4922 -> #4923).
// Strictly allowlists numeric counts, ring/sector/feature IDs, and same-origin postcard image paths;
// never reads, stores, or forwards any player names, author handles, or voting metadata.
import { dayNumber, encodeSector } from '@arcward/address';
import { parseFeatureRefKey, parseSectorKey } from '@arcward/core';

/** Server maximum byte length for `POST /day/:date/postcard` (matches collector `DAY_POSTCARD_MAX_BYTES`). */
export const DAY_GALLERY_MAX_POSTCARD_BYTES = 262_144;
/** Target bounding box when downscaling a large full-res postcard before offering to today's gallery. */
export const DAY_GALLERY_OFFER_MAX_WIDTH = 1280;
export const DAY_GALLERY_OFFER_MAX_HEIGHT = 720;

const POSTCARD_ID_RE = /^[0-9a-f]{64}$/;
const ALLOWED_IMAGE_TYPES = new Set(['image/webp', 'image/jpeg', 'image/png']);
const MAX_SECTORS = 512;
const MAX_FEATURES = 2_048;
const MAX_POSTCARDS = 64;

export type DayGalleryImageType = 'image/webp' | 'image/jpeg' | 'image/png';

export interface DayAtlasSectorSummary {
  readonly sectorId: string;
  readonly sectorWord: string;
  readonly surveyors: number;
  readonly featuresFound: number;
}

export interface DayAtlasFeatureSummary {
  readonly featureKey: string;
  readonly sectorId: string;
  readonly featureId: number;
  readonly surveyors: number;
}

export interface DayAtlasPostcardSummary {
  readonly id: string;
  readonly url: string;
  readonly contentType: DayGalleryImageType;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
  readonly sectorId: string | null;
  readonly offeredAt: number;
}

export interface DayAtlasDocument {
  readonly version: 1;
  readonly date: string;
  readonly ring: {
    readonly name: string;
    readonly kind: string;
    readonly ringKey: string;
    readonly address: string;
  };
  readonly frozen: boolean;
  readonly frozenAt: number | null;
  readonly surveyors: number;
  readonly sectorsFound: number;
  readonly featuresFound: number;
  readonly sectors: readonly DayAtlasSectorSummary[];
  readonly features: readonly DayAtlasFeatureSummary[];
  readonly postcards: readonly DayAtlasPostcardSummary[];
}

export type FetchDayAtlasResult =
  | { readonly ok: true; readonly document: DayAtlasDocument }
  | { readonly ok: false; readonly unreachable: true };

export type OfferPostcardReason =
  | 'day_frozen'
  | 'postcard_limit'
  | 'gallery_full'
  | 'too_large'
  | 'unsupported_media_type'
  | 'rate_limited'
  | 'unreachable';

export type OfferDayPostcardResult =
  | {
      readonly ok: true;
      readonly duplicate: boolean;
      readonly postcard: DayAtlasPostcardSummary;
    }
  | {
      readonly ok: false;
      readonly reason: OfferPostcardReason;
    };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function nonNegInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

function posInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 1 ? v : null;
}

function cleanString(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') return null;
  const trimmed = v.trim();
  if (trimmed.length === 0 || trimmed.length > maxLen) return null;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed.charCodeAt(i);
    if (c < 0x20 || (c >= 0x7f && c <= 0x9f)) return null;
  }
  return trimmed;
}

function parseSafePostcard(raw: unknown, expectedDate: string): DayAtlasPostcardSummary | null {
  if (!isObj(raw)) return null;
  const id = cleanString(own(raw, 'id'), 64);
  if (!id || !POSTCARD_ID_RE.test(id)) return null;
  const url = cleanString(own(raw, 'url'), 160);
  const expectedUrl = `/day/${expectedDate}/postcard/${id}`;
  if (url !== expectedUrl) return null;
  const rawCt = cleanString(own(raw, 'contentType'), 32)?.toLowerCase() ?? '';
  if (!ALLOWED_IMAGE_TYPES.has(rawCt)) return null;
  const byteLength = posInt(own(raw, 'byteLength'));
  const width = posInt(own(raw, 'width'));
  const height = posInt(own(raw, 'height'));
  const offeredAt = nonNegInt(own(raw, 'offeredAt'));
  if (byteLength === null || width === null || height === null || offeredAt === null) return null;
  const rawSector = own(raw, 'sectorId');
  let sectorId: string | null = null;
  if (typeof rawSector === 'string' && parseSectorKey(rawSector) !== null) {
    sectorId = rawSector;
  }
  return {
    id,
    url: expectedUrl,
    contentType: rawCt as DayGalleryImageType,
    byteLength,
    width,
    height,
    sectorId,
    offeredAt,
  };
}

/**
 * Runtime-validates and sanitizes an untrusted `/day/:date/atlas` JSON document.
 * Strictly drops any extra properties (including any player names, author IDs, or votes)
 * and rejects malformed or cross-origin postcard URLs.
 */
export function parseDayAtlasDocument(raw: unknown): DayAtlasDocument | null {
  if (!isObj(raw)) return null;
  if (own(raw, 'version') !== 1) return null;
  const date = cleanString(own(raw, 'date'), 16);
  if (!date || dayNumber(date) === undefined) return null;

  const rawRing = own(raw, 'ring');
  if (!isObj(rawRing)) return null;
  const ringName = cleanString(own(rawRing, 'name'), 64);
  const ringKind = cleanString(own(rawRing, 'kind'), 32);
  const ringKey = cleanString(own(rawRing, 'ringKey'), 128);
  const ringAddress = cleanString(own(rawRing, 'address'), 256);
  if (!ringName || !ringKind || !ringKey || !ringAddress?.startsWith('/r/')) {
    return null;
  }

  const frozen = own(raw, 'frozen');
  if (typeof frozen !== 'boolean') return null;
  const rawFrozenAt = own(raw, 'frozenAt');
  const frozenAt = rawFrozenAt === null ? null : nonNegInt(rawFrozenAt);
  if (rawFrozenAt !== null && frozenAt === null) return null;

  const surveyors = nonNegInt(own(raw, 'surveyors'));
  const sectorsFound = nonNegInt(own(raw, 'sectorsFound'));
  const featuresFound = nonNegInt(own(raw, 'featuresFound'));
  if (surveyors === null || sectorsFound === null || featuresFound === null) return null;

  const rawSectors = own(raw, 'sectors');
  const rawFeatures = own(raw, 'features');
  const rawPostcards = own(raw, 'postcards');
  if (!Array.isArray(rawSectors) || !Array.isArray(rawFeatures) || !Array.isArray(rawPostcards)) {
    return null;
  }

  const sectors: DayAtlasSectorSummary[] = [];
  for (let i = 0; i < rawSectors.length && sectors.length < MAX_SECTORS; i++) {
    const entry = rawSectors[i];
    if (!isObj(entry)) continue;
    const rawSectorId = cleanString(own(entry, 'sectorId'), 32);
    const parsedSector = rawSectorId ? parseSectorKey(rawSectorId) : null;
    const count = posInt(own(entry, 'surveyors'));
    const feats = nonNegInt(own(entry, 'featuresFound'));
    if (!parsedSector || !rawSectorId || count === null || feats === null) continue;
    sectors.push({
      sectorId: rawSectorId,
      sectorWord: encodeSector(parsedSector.i, parsedSector.j),
      surveyors: count,
      featuresFound: feats,
    });
  }

  const features: DayAtlasFeatureSummary[] = [];
  for (let i = 0; i < rawFeatures.length && features.length < MAX_FEATURES; i++) {
    const entry = rawFeatures[i];
    if (!isObj(entry)) continue;
    const rawKey = cleanString(own(entry, 'featureKey'), 48);
    const parsedRef = rawKey ? parseFeatureRefKey(rawKey) : null;
    const count = posInt(own(entry, 'surveyors'));
    if (!parsedRef || !rawKey || parsedRef.id < 1 || count === null) continue;
    features.push({
      featureKey: rawKey,
      sectorId: `${parsedRef.i}/${parsedRef.j}`,
      featureId: parsedRef.id,
      surveyors: count,
    });
  }

  const postcards: DayAtlasPostcardSummary[] = [];
  for (let i = 0; i < rawPostcards.length && postcards.length < MAX_POSTCARDS; i++) {
    const card = parseSafePostcard(rawPostcards[i], date);
    if (card) postcards.push(card);
  }

  return {
    version: 1,
    date,
    ring: {
      name: ringName,
      kind: ringKind,
      ringKey,
      address: ringAddress,
    },
    frozen,
    frozenAt,
    surveyors,
    sectorsFound,
    featuresFound,
    sectors,
    features,
    postcards,
  };
}

/** Fetches `GET /day/:date/atlas`, returning `{ ok: false, unreachable: true }` on any transport/server error. */
export async function fetchDayAtlas(
  date: string,
  opts: { readonly fetchFn?: typeof fetch; readonly signal?: AbortSignal } = {},
): Promise<FetchDayAtlasResult> {
  if (dayNumber(date) === undefined) return { ok: false, unreachable: true };
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') return { ok: false, unreachable: true };
  try {
    const res = await fetchFn(`/day/${encodeURIComponent(date)}/atlas`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { Accept: 'application/json' },
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    if (!res.ok) return { ok: false, unreachable: true };
    const raw: unknown = await res.json();
    const doc = parseDayAtlasDocument(raw);
    if (!doc || doc.date !== date) return { ok: false, unreachable: true };
    return { ok: true, document: doc };
  } catch {
    return { ok: false, unreachable: true };
  }
}

/**
 * Submits one surveyed sector or feature to `POST /day/:date/survey` (strictly `{ sectorId, featureId? }`,
 * zero free text, server-issued cookie). Swallows offline/network errors cleanly and returns `false`.
 */
export async function submitDaySurvey(
  date: string,
  sectorId: string,
  featureId?: number | null,
  opts: { readonly fetchFn?: typeof fetch } = {},
): Promise<boolean> {
  if (dayNumber(date) === undefined || parseSectorKey(sectorId) === null) return false;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') return false;
  const body: { sectorId: string; featureId?: number } = { sectorId };
  if (typeof featureId === 'number' && Number.isSafeInteger(featureId) && featureId >= 1) {
    body.featureId = featureId;
  }
  try {
    const res = await fetchFn(`/day/${encodeURIComponent(date)}/survey`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function encodeCanvasBlob(
  canvas: HTMLCanvasElement,
  mime: DayGalleryImageType,
  quality?: number,
): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), mime, quality);
    } catch {
      resolve(null);
    }
  });
}

/**
 * Ensures a captured postcard Blob fits within the collector's `256 KiB` & `image/webp|jpeg|png`
 * upload limits by downscaling & re-encoding via Canvas 2D only when needed.
 */
export async function preparePostcardUploadBlob(blob: Blob): Promise<Blob | null> {
  const baseType = (blob.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (
    ALLOWED_IMAGE_TYPES.has(baseType) &&
    blob.size > 0 &&
    blob.size <= DAY_GALLERY_MAX_POSTCARD_BYTES
  ) {
    return blob;
  }
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return blob.size > 0 && blob.size <= DAY_GALLERY_MAX_POSTCARD_BYTES ? blob : null;
  }
  let bmp: ImageBitmap | null = null;
  try {
    bmp = await createImageBitmap(blob);
    const scale = Math.min(
      1,
      DAY_GALLERY_OFFER_MAX_WIDTH / Math.max(1, bmp.width),
      DAY_GALLERY_OFFER_MAX_HEIGHT / Math.max(1, bmp.height),
    );
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bmp.width * scale));
    canvas.height = Math.max(1, Math.round(bmp.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);

    for (const [mime, quality] of [
      ['image/webp', 0.84],
      ['image/jpeg', 0.82],
      ['image/jpeg', 0.65],
      ['image/png', undefined],
    ] as const) {
      const encoded = await encodeCanvasBlob(canvas, mime, quality);
      if (encoded && encoded.size > 0 && encoded.size <= DAY_GALLERY_MAX_POSTCARD_BYTES) {
        return encoded;
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    try {
      bmp?.close();
    } catch {
      // Ignore already-closed bitmap.
    }
  }
}

/** Offers a captured postcard image to today's gallery (`POST /day/:date/postcard`). */
export async function offerDayPostcard(
  date: string,
  blob: Blob,
  opts: { readonly sectorId?: string | null; readonly fetchFn?: typeof fetch } = {},
): Promise<OfferDayPostcardResult> {
  if (dayNumber(date) === undefined) return { ok: false, reason: 'unreachable' };
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') return { ok: false, reason: 'unreachable' };

  const uploadBlob = await preparePostcardUploadBlob(blob);
  if (!uploadBlob) return { ok: false, reason: 'too_large' };
  const contentType = (uploadBlob.type || '').split(';')[0]?.trim().toLowerCase() ?? '';
  if (!ALLOWED_IMAGE_TYPES.has(contentType)) {
    return { ok: false, reason: 'unsupported_media_type' };
  }

  const sectorQuery =
    opts.sectorId && parseSectorKey(opts.sectorId) !== null
      ? `?sector=${encodeURIComponent(opts.sectorId)}`
      : '';

  try {
    const res = await fetchFn(`/day/${encodeURIComponent(date)}/postcard${sectorQuery}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': contentType },
      body: uploadBlob,
    });
    let payload: unknown = null;
    try {
      payload = await res.json();
    } catch {
      payload = null;
    }

    if (res.ok && isObj(payload)) {
      const card = parseSafePostcard(own(payload, 'postcard'), date);
      if (card) {
        return { ok: true, duplicate: own(payload, 'duplicate') === true, postcard: card };
      }
    }

    const code = isObj(payload) ? cleanString(own(payload, 'code'), 48) : null;
    if (code === 'day_frozen') return { ok: false, reason: 'day_frozen' };
    if (code === 'postcard_limit') return { ok: false, reason: 'postcard_limit' };
    if (code === 'gallery_full') return { ok: false, reason: 'gallery_full' };
    if (res.status === 413 || code === 'payload_too_large')
      return { ok: false, reason: 'too_large' };
    if (res.status === 415 || code === 'unsupported_media_type') {
      return { ok: false, reason: 'unsupported_media_type' };
    }
    if (res.status === 429 || code === 'rate_limited') return { ok: false, reason: 'rate_limited' };
    return { ok: false, reason: 'unreachable' };
  } catch {
    return { ok: false, reason: 'unreachable' };
  }
}
