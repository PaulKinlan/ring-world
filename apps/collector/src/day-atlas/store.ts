// D1 & optional R2 persistence and midnight-UTC freeze for the Ring of the Day shared atlas (#4922).
import { dateOfDay, dayNumber, dayOf, encodeSector } from '@arcward/address';
import { featureRefKey, parseSectorKey } from '@arcward/core';
import type { R2Bucket } from '../env.ts';
import { isHiddenRingName } from '../lib/hidden-names.ts';
import {
  classifyDayDate,
  DAY_ATLAS_EPOCH,
  type DailyRingMeta,
  isBeforeEpoch,
  resolveDailyRingMeta,
} from './ring.ts';
import {
  DAY_POSTCARD_MAX_PER_DAY,
  DAY_POSTCARD_MAX_PER_IDENTITY,
  type DayPostcardContentType,
  parsePostcardId,
  validatePostcardImage,
} from './validate.ts';

const MAX_ATLAS_SECTORS = 512;
const MAX_ATLAS_FEATURES = 2_048;
const DAY_ATLAS_EPOCH_NUM = dayNumber(DAY_ATLAS_EPOCH) as number;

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
  readonly contentType: DayPostcardContentType;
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

export type DayPostcardStorageKind = 'r2' | 'd1';

export type OfferDayPostcardResult =
  | {
      readonly ok: true;
      readonly duplicate: boolean;
      readonly storage: DayPostcardStorageKind;
      readonly postcard: DayAtlasPostcardSummary;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 409 | 413 | 415 | 429;
      readonly code:
        | 'invalid_input'
        | 'gallery_full'
        | 'payload_too_large'
        | 'unsupported_media_type'
        | 'postcard_limit';
      readonly error: string;
    };

export interface DayPostcardPayload {
  readonly postcardId: string;
  readonly contentType: DayPostcardContentType;
  readonly byteLength: number;
  readonly bytes: Uint8Array;
  readonly storage: DayPostcardStorageKind;
}

export type ReadDayAtlasResult =
  | {
      readonly ok: true;
      readonly frozen: boolean;
      readonly masked?: boolean;
      readonly document: DayAtlasDocument;
    }
  | {
      readonly ok: false;
      readonly status: 404;
      readonly code: 'future_day';
      readonly error: string;
    };

interface TotalsRow {
  surveyors: number;
  sectors_found: number;
  features_found: number;
}

interface SectorAggRow {
  sector_id: string;
  surveyors: number;
  features_found: number;
}

interface FeatureAggRow {
  sector_id: string;
  feature_id: number;
  surveyors: number;
}

interface PostcardMetaRow {
  postcard_id: string;
  content_type: string;
  byte_length: number;
  width: number;
  height: number;
  sector_id: string | null;
  r2_key: string | null;
  created_at: number;
}

interface PostcardBlobRow {
  postcard_id: string;
  content_type: string;
  byte_length: number;
  r2_key: string | null;
  blob: unknown;
}

interface FrozenRow {
  snapshot_json: string;
}

interface CountRow {
  n: number;
}

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

/** Computes a lowercase 64-char SHA-256 hex digest for an uploaded postcard buffer. */
export async function computePostcardSha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return toHex(digest);
}

function toUint8Array(raw: unknown): Uint8Array | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw)) {
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
      const v = raw[i];
      if (typeof v !== 'number' || !Number.isFinite(v)) return null;
      out[i] = v & 0xff;
    }
    return out;
  }
  return null;
}

function asPostcardMime(raw: string): DayPostcardContentType {
  if (raw === 'image/webp' || raw === 'image/jpeg') return raw;
  return 'image/png';
}

function rowToPostcardSummary(date: string, row: PostcardMetaRow): DayAtlasPostcardSummary {
  return {
    id: row.postcard_id,
    url: `/day/${date}/postcard/${row.postcard_id}`,
    contentType: asPostcardMime(row.content_type),
    byteLength: Number(row.byte_length),
    width: Number(row.width),
    height: Number(row.height),
    sectorId: row.sector_id ?? null,
    offeredAt: Number(row.created_at),
  };
}

function sectorWordForKey(sectorId: string): string {
  const parsed = parseSectorKey(sectorId);
  return parsed ? encodeSector(parsed.i, parsed.j) : sectorId;
}

function emptyFrozenDocument(meta: DailyRingMeta): DayAtlasDocument {
  return {
    version: 1,
    date: meta.date,
    ring: {
      name: meta.name,
      kind: meta.kind,
      ringKey: meta.ringKey,
      address: meta.address,
    },
    frozen: true,
    frozenAt: null,
    surveyors: 0,
    sectorsFound: 0,
    featuresFound: 0,
    sectors: [],
    features: [],
    postcards: [],
  };
}

/**
 * Records one server-verified survey (`featureId === 0` for sector-only, `>= 1` for feature).
 * Deduplicates strictly per `(day_date, identity_hash, sector_id, feature_id)`.
 */
export async function recordDaySurvey(
  db: D1Database,
  date: string,
  identityHash: string,
  sectorId: string,
  featureId: number,
  nowMs: number,
): Promise<{ readonly duplicate: boolean }> {
  const info = await db
    .prepare(
      `INSERT OR IGNORE INTO day_atlas_surveys
         (day_date, identity_hash, sector_id, feature_id, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .bind(date, identityHash, sectorId, featureId, Math.floor(nowMs))
    .run();
  const changes = Number(info.meta?.changes ?? 0);
  return { duplicate: changes === 0 };
}

/** Aggregates live or pre-freeze survey counts and offered postcards into one compact document. */
export async function buildDayAtlasDocument(
  db: D1Database,
  meta: DailyRingMeta,
  frozen: boolean,
  frozenAt: number | null,
): Promise<DayAtlasDocument> {
  const [totalsRow, sectorRows, featureRows, postcardRows] = await Promise.all([
    db
      .prepare(
        `SELECT
           COUNT(DISTINCT identity_hash) AS surveyors,
           COUNT(DISTINCT sector_id) AS sectors_found,
           COUNT(DISTINCT CASE WHEN feature_id > 0 THEN sector_id || '/' || feature_id END) AS features_found
         FROM day_atlas_surveys
         WHERE day_date = ?`,
      )
      .bind(meta.date)
      .first<TotalsRow>(),
    db
      .prepare(
        `SELECT
           sector_id,
           COUNT(DISTINCT identity_hash) AS surveyors,
           COUNT(DISTINCT CASE WHEN feature_id > 0 THEN feature_id END) AS features_found
         FROM day_atlas_surveys
         WHERE day_date = ?
         GROUP BY sector_id
         ORDER BY surveyors DESC, sector_id ASC
         LIMIT ?`,
      )
      .bind(meta.date, MAX_ATLAS_SECTORS)
      .all<SectorAggRow>(),
    db
      .prepare(
        `SELECT
           sector_id,
           feature_id,
           COUNT(DISTINCT identity_hash) AS surveyors
         FROM day_atlas_surveys
         WHERE day_date = ? AND feature_id > 0
         GROUP BY sector_id, feature_id
         ORDER BY surveyors DESC, sector_id ASC, feature_id ASC
         LIMIT ?`,
      )
      .bind(meta.date, MAX_ATLAS_FEATURES)
      .all<FeatureAggRow>(),
    db
      .prepare(
        `SELECT postcard_id, content_type, byte_length, width, height, sector_id, r2_key, created_at
         FROM day_atlas_postcards
         WHERE day_date = ?
         ORDER BY created_at ASC, postcard_id ASC
         LIMIT ?`,
      )
      .bind(meta.date, DAY_POSTCARD_MAX_PER_DAY)
      .all<PostcardMetaRow>(),
  ]);

  const sectors: DayAtlasSectorSummary[] = (sectorRows.results ?? []).map((row) => ({
    sectorId: row.sector_id,
    sectorWord: sectorWordForKey(row.sector_id),
    surveyors: Number(row.surveyors),
    featuresFound: Number(row.features_found),
  }));

  const features: DayAtlasFeatureSummary[] = [];
  for (const row of featureRows.results ?? []) {
    const parsed = parseSectorKey(row.sector_id);
    const fid = Number(row.feature_id);
    if (!parsed || !Number.isSafeInteger(fid) || fid < 1) continue;
    features.push({
      featureKey: featureRefKey({ i: parsed.i, j: parsed.j, id: fid }),
      sectorId: row.sector_id,
      featureId: fid,
      surveyors: Number(row.surveyors),
    });
  }

  const postcards: DayAtlasPostcardSummary[] = (postcardRows.results ?? []).map((row) =>
    rowToPostcardSummary(meta.date, row),
  );

  return {
    version: 1,
    date: meta.date,
    ring: {
      name: meta.name,
      kind: meta.kind,
      ringKey: meta.ringKey,
      address: meta.address,
    },
    frozen,
    frozenAt,
    surveyors: Number(totalsRow?.surveyors ?? 0),
    sectorsFound: Number(totalsRow?.sectors_found ?? 0),
    featuresFound: Number(totalsRow?.features_found ?? 0),
    sectors,
    features,
    postcards,
  };
}

/**
 * Materializes and persists the immutable frozen snapshot for a past UTC date (`date < todayUTC`).
 * Idempotent under concurrent reads/freezes: an existing frozen snapshot is never overwritten.
 */
export async function freezeDayAtlas(
  db: D1Database,
  date: string,
  nowMs: number,
): Promise<{ readonly alreadyFrozen: boolean; readonly document: DayAtlasDocument }> {
  const existing = await db
    .prepare('SELECT snapshot_json FROM day_atlas_frozen WHERE day_date = ?')
    .bind(date)
    .first<FrozenRow>();
  if (existing?.snapshot_json) {
    return {
      alreadyFrozen: true,
      document: JSON.parse(existing.snapshot_json) as DayAtlasDocument,
    };
  }

  const meta = resolveDailyRingMeta(date);
  const frozenAt = Math.floor(nowMs);
  const doc = await buildDayAtlasDocument(db, meta, true, frozenAt);
  const jsonText = JSON.stringify(doc);

  const info = await db
    .prepare(
      `INSERT OR IGNORE INTO day_atlas_frozen
         (day_date, ring_key, ring_name, ring_kind, ring_address, frozen_at, snapshot_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(date, meta.ringKey, meta.name, meta.kind, meta.address, frozenAt, jsonText)
    .run();

  if (Number(info.meta?.changes ?? 0) === 0) {
    // Another isolate won the freeze race; return its canonical stored snapshot.
    const winner = await db
      .prepare('SELECT snapshot_json FROM day_atlas_frozen WHERE day_date = ?')
      .bind(date)
      .first<FrozenRow>();
    if (winner?.snapshot_json) {
      return {
        alreadyFrozen: true,
        document: JSON.parse(winner.snapshot_json) as DayAtlasDocument,
      };
    }
  }

  return { alreadyFrozen: false, document: doc };
}

/**
 * Freezes any past UTC dates in `[DAY_ATLAS_EPOCH, yesterdayUTC]` that do not yet have a
 * persisted snapshot in `day_atlas_frozen`. Suitable for midnight-UTC scheduled triggers.
 */
export async function freezePendingPastDays(
  db: D1Database,
  nowMs: number,
  maxDaysPerRun = 32,
): Promise<{ readonly frozenDates: readonly string[] }> {
  const todayNum = dayNumber(dayOf(nowMs)) as number;
  const yesterdayNum = todayNum - 1;
  if (yesterdayNum < DAY_ATLAS_EPOCH_NUM) {
    return { frozenDates: [] };
  }

  const existing = await db
    .prepare('SELECT day_date FROM day_atlas_frozen WHERE day_date >= ?')
    .bind(DAY_ATLAS_EPOCH)
    .all<{ day_date: string }>();
  const already = new Set((existing.results ?? []).map((r) => r.day_date));

  const frozenDates: string[] = [];
  for (let d = DAY_ATLAS_EPOCH_NUM; d <= yesterdayNum && frozenDates.length < maxDaysPerRun; d++) {
    const date = dateOfDay(d);
    if (already.has(date)) continue;
    const res = await freezeDayAtlas(db, date, nowMs);
    if (!res.alreadyFrozen) frozenDates.push(date);
  }
  return { frozenDates };
}

async function maskDayAtlasIfHidden(
  db: D1Database,
  date: string,
  frozen: boolean,
  document: DayAtlasDocument,
): Promise<ReadDayAtlasResult> {
  if (!(await isHiddenRingName(db, document.ring.ringKey, document.ring.name))) {
    return { ok: true, frozen, document };
  }
  return {
    ok: true,
    frozen,
    masked: true,
    document: {
      ...document,
      ring: {
        ...document.ring,
        name: `Ring of ${date}`,
        address: `/day/${date}`,
      },
    },
  };
}

/**
 * Reads the shared atlas document for `date`:
 * - Future dates (`date > todayUTC`): refused (`404 future_day`, never names tomorrow's ring).
 * - Past dates before `DAY_ATLAS_EPOCH`: returns pure empty frozen document with zero D1 writes.
 * - Past dates `>= DAY_ATLAS_EPOCH`: freezes idempotently and returns the immutable snapshot.
 * - Today (`date === todayUTC`): returns live aggregated counts and offered postcards.
 */
export async function readDayAtlas(
  db: D1Database,
  date: string,
  dayNum: number,
  nowMs: number,
): Promise<ReadDayAtlasResult> {
  const rel = classifyDayDate(dayNum, nowMs);
  if (rel === 'future') {
    return { ok: false, status: 404, code: 'future_day', error: 'day is not here yet' };
  }
  if (rel === 'past') {
    if (isBeforeEpoch(dayNum)) {
      return maskDayAtlasIfHidden(db, date, true, emptyFrozenDocument(resolveDailyRingMeta(date)));
    }
    const frozen = await freezeDayAtlas(db, date, nowMs);
    return maskDayAtlasIfHidden(db, date, true, frozen.document);
  }
  const meta = resolveDailyRingMeta(date);
  const doc = await buildDayAtlasDocument(db, meta, false, null);
  return maskDayAtlasIfHidden(db, date, false, doc);
}

/**
 * Validates and stores an offered postcard image for today's ring.
 * Uses R2 (`env.DAY_POSTCARDS_BUCKET`) when bound, falling back to D1 `day_atlas_postcard_blobs`.
 */
export async function offerDayPostcard(
  db: D1Database,
  bucket: R2Bucket | undefined,
  date: string,
  identityHash: string,
  contentTypeHeader: string | null | undefined,
  bytes: Uint8Array,
  sectorId: string | null,
  nowMs: number,
): Promise<OfferDayPostcardResult> {
  const checked = validatePostcardImage(contentTypeHeader, bytes);
  if (!checked.ok) return checked;

  const postcardId = await computePostcardSha256(bytes);

  const existing = await db
    .prepare(
      `SELECT postcard_id, content_type, byte_length, width, height, sector_id, r2_key, created_at
       FROM day_atlas_postcards
       WHERE day_date = ? AND postcard_id = ?`,
    )
    .bind(date, postcardId)
    .first<PostcardMetaRow>();

  if (existing) {
    return {
      ok: true,
      duplicate: true,
      storage: existing.r2_key ? 'r2' : 'd1',
      postcard: rowToPostcardSummary(date, existing),
    };
  }

  // Claim the postcard slot atomically in SQLite before touching R2/blobs so concurrent uploads
  // cannot bypass per-identity/per-day caps or leave orphan R2/D1 blobs (#5277).
  const ts = Math.floor(nowMs);
  const r2Key: string | null = bucket ? `day-postcards/${date}/${postcardId}` : null;
  const storage: DayPostcardStorageKind = bucket ? 'r2' : 'd1';

  const info = await db
    .prepare(
      `INSERT OR IGNORE INTO day_atlas_postcards
         (day_date, postcard_id, identity_hash, content_type, byte_length, width, height, sector_id, r2_key, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10
       WHERE (SELECT COUNT(*) FROM day_atlas_postcards WHERE day_date = ?1 AND identity_hash = ?3) < ?11
         AND (SELECT COUNT(*) FROM day_atlas_postcards WHERE day_date = ?1) < ?12`,
    )
    .bind(
      date,
      postcardId,
      identityHash,
      checked.contentType,
      checked.byteLength,
      checked.width,
      checked.height,
      sectorId,
      r2Key,
      ts,
      DAY_POSTCARD_MAX_PER_IDENTITY,
      DAY_POSTCARD_MAX_PER_DAY,
    )
    .run();

  if (Number(info.meta?.changes ?? 0) === 0) {
    const racedExisting = await db
      .prepare(
        `SELECT postcard_id, content_type, byte_length, width, height, sector_id, r2_key, created_at
         FROM day_atlas_postcards
         WHERE day_date = ? AND postcard_id = ?`,
      )
      .bind(date, postcardId)
      .first<PostcardMetaRow>();
    if (racedExisting) {
      return {
        ok: true,
        duplicate: true,
        storage: racedExisting.r2_key ? 'r2' : 'd1',
        postcard: rowToPostcardSummary(date, racedExisting),
      };
    }

    const identityCountRow = await db
      .prepare(
        'SELECT COUNT(*) AS n FROM day_atlas_postcards WHERE day_date = ? AND identity_hash = ?',
      )
      .bind(date, identityHash)
      .first<CountRow>();
    if (Number(identityCountRow?.n ?? 0) >= DAY_POSTCARD_MAX_PER_IDENTITY) {
      return {
        ok: false,
        status: 429,
        code: 'postcard_limit',
        error: `each explorer may offer at most ${DAY_POSTCARD_MAX_PER_IDENTITY} postcards per day`,
      };
    }

    return {
      ok: false,
      status: 409,
      code: 'gallery_full',
      error: `today's postcard gallery is full (${DAY_POSTCARD_MAX_PER_DAY} postcards)`,
    };
  }

  try {
    if (bucket && r2Key) {
      await bucket.put(r2Key, bytes, { httpMetadata: { contentType: checked.contentType } });
      await db
        .prepare(
          `INSERT OR IGNORE INTO day_atlas_postcard_blobs
             (postcard_id, content_type, byte_length, r2_key, blob, created_at)
           VALUES (?, ?, ?, ?, NULL, ?)`,
        )
        .bind(postcardId, checked.contentType, checked.byteLength, r2Key, ts)
        .run();
    } else {
      await db
        .prepare(
          `INSERT OR IGNORE INTO day_atlas_postcard_blobs
             (postcard_id, content_type, byte_length, r2_key, blob, created_at)
           VALUES (?, ?, ?, NULL, ?, ?)`,
        )
        .bind(postcardId, checked.contentType, checked.byteLength, bytes, ts)
        .run();
    }
  } catch (err) {
    await db
      .prepare('DELETE FROM day_atlas_postcards WHERE day_date = ? AND postcard_id = ?')
      .bind(date, postcardId)
      .run()
      .catch(() => {});
    throw err;
  }

  const summary: DayAtlasPostcardSummary = {
    id: postcardId,
    url: `/day/${date}/postcard/${postcardId}`,
    contentType: checked.contentType,
    byteLength: checked.byteLength,
    width: checked.width,
    height: checked.height,
    sectorId,
    offeredAt: ts,
  };

  return {
    ok: true,
    duplicate: false,
    storage,
    postcard: summary,
  };
}

/**
 * Reads an offered postcard's image bytes scoped strictly to `(date, postcardId)`.
 * Checks R2 first when `r2_key` and `bucket` are present, then falls back to D1 `blob`.
 */
export async function readDayPostcard(
  db: D1Database,
  bucket: R2Bucket | undefined,
  date: string,
  rawPostcardId: string,
): Promise<DayPostcardPayload | null> {
  const postcardId = parsePostcardId(rawPostcardId);
  if (!postcardId) return null;

  const meta = await db
    .prepare(
      `SELECT postcard_id, content_type, byte_length, r2_key
       FROM day_atlas_postcards
       WHERE day_date = ? AND postcard_id = ?`,
    )
    .bind(date, postcardId)
    .first<{
      postcard_id: string;
      content_type: string;
      byte_length: number;
      r2_key: string | null;
    }>();
  if (!meta) return null;

  const contentType = asPostcardMime(meta.content_type);
  if (meta.r2_key && bucket) {
    const obj = await bucket.get(meta.r2_key);
    if (obj) {
      const ab = await obj.arrayBuffer();
      const bytes = new Uint8Array(ab);
      return {
        postcardId,
        contentType,
        byteLength: bytes.byteLength,
        bytes,
        storage: 'r2',
      };
    }
  }

  const blobRow = await db
    .prepare(
      `SELECT postcard_id, content_type, byte_length, r2_key, blob
       FROM day_atlas_postcard_blobs
       WHERE postcard_id = ?`,
    )
    .bind(postcardId)
    .first<PostcardBlobRow>();
  if (!blobRow) return null;

  if (blobRow.r2_key && bucket) {
    const obj = await bucket.get(blobRow.r2_key);
    if (obj) {
      const ab = await obj.arrayBuffer();
      const bytes = new Uint8Array(ab);
      return {
        postcardId,
        contentType,
        byteLength: bytes.byteLength,
        bytes,
        storage: 'r2',
      };
    }
  }

  const bytes = toUint8Array(blobRow.blob);
  if (!bytes) return null;
  return {
    postcardId,
    contentType,
    byteLength: bytes.byteLength,
    bytes,
    storage: 'd1',
  };
}
