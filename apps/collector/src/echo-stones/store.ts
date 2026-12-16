// M4 shared-world Echo-Stones D1 persistence, optional R2 audio storage with D1 blob fallback,
// per-author hourly rate limits (`12/hr` human, `4/hr` agent), per-viewer report hiding, and
// automatic global hiding at >= 3 distinct reporter networks (`apps/collector/src/echo-stones/store.ts`, Refs #193).
import type { RingPos } from '@arcward/core';
import type { R2Bucket } from '../env.ts';
import { checkDualRateLimit, HourlyQuotaLimiter, hourlyQuota } from '../lib/rate-limit.ts';
import type { WorldAuthorKind } from '../routes/world-validate.ts';
import {
  checkEchoProtectedZones,
  checkEchoStonePlaceInput,
  checkEchoStoneReportInput,
  ECHO_STONE_GLOBAL_HIDE_REPORTS,
  ECHO_STONE_HOURLY_LIMIT_AGENT,
  ECHO_STONE_HOURLY_LIMIT_HUMAN,
  type EchoStoneAudioContentType,
  type EchoStoneCadence,
  type EchoStoneTimbre,
  type ProtectedZoneAnchor,
  parseEchoAudioKey,
  parseEchoObjectId,
  parseRingKey,
  type UnitNormal3,
  validateEchoAudioPayload,
} from './validate.ts';

/** Per-author sliding 1-hour Echo-Stone quota limiter (`12/hr` human, `4/hr` agent) with LRU eviction. */
export class HourlyEchoRateLimiter extends HourlyQuotaLimiter {
  constructor(
    humanLimit = ECHO_STONE_HOURLY_LIMIT_HUMAN,
    agentLimit = ECHO_STONE_HOURLY_LIMIT_AGENT,
    maxKeys = 10_000,
  ) {
    super(
      typeof humanLimit === 'number' && Number.isFinite(humanLimit)
        ? Math.max(1, Math.floor(humanLimit))
        : ECHO_STONE_HOURLY_LIMIT_HUMAN,
      typeof agentLimit === 'number' && Number.isFinite(agentLimit)
        ? Math.max(1, Math.floor(agentLimit))
        : ECHO_STONE_HOURLY_LIMIT_AGENT,
      maxKeys,
    );
  }
}

export type EchoAudioStorageKind = 'r2' | 'd1';

export interface StoredEchoAudioMeta {
  readonly audioKey: string;
  readonly byteLength: number;
  readonly contentType: EchoStoneAudioContentType;
  readonly storage: EchoAudioStorageKind;
  readonly duplicate: boolean;
}

export type StoreEchoAudioResult =
  | ({ readonly ok: true } & StoredEchoAudioMeta)
  | {
      readonly ok: false;
      readonly status: 400 | 413 | 415 | 429;
      readonly code:
        | 'invalid_input'
        | 'payload_too_large'
        | 'unsupported_media_type'
        | 'rate_limited';
      readonly error: string;
    };

export interface EchoAudioPayload {
  readonly audioKey: string;
  readonly contentType: EchoStoneAudioContentType;
  readonly byteLength: number;
  readonly bytes: Uint8Array;
  readonly storage: EchoAudioStorageKind;
}

export interface EchoStoneRecord {
  readonly seq: number;
  readonly ringKey: string;
  readonly objectId: string;
  readonly rs: number;
  readonly ru: number;
  readonly authorId: string;
  readonly authorKind: WorldAuthorKind;
  readonly timbre: EchoStoneTimbre;
  readonly cadence: EchoStoneCadence;
  readonly pos: RingPos;
  readonly normal: UnitNormal3;
  readonly audioKey: string | null;
  readonly transcript: string;
  readonly createdSimS: number;
  readonly createdAt: number;
}

export interface PlaceEchoStoneOptions {
  readonly circumferenceM?: number;
  readonly protectedZones?: readonly ProtectedZoneAnchor[];
  readonly limiter?: HourlyEchoRateLimiter;
  readonly ipLimiter?: HourlyEchoRateLimiter;
  readonly identityBinding?: RateLimit;
  readonly ipBinding?: RateLimit;
  readonly ipKey?: string;
  readonly now?: () => number;
}

export type PlaceEchoStoneResult =
  | {
      readonly ok: true;
      readonly duplicate: boolean;
      readonly seq: number;
      readonly stone: EchoStoneRecord;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 409 | 429;
      readonly code: 'invalid_input' | 'protected_zone' | 'conflict' | 'rate_limited';
      readonly error: string;
    };

export interface QueryRegionEchoStonesOptions {
  readonly since?: number;
  readonly limit?: number;
  readonly viewerId?: string | null;
  readonly hideAgents?: boolean;
}

export interface QueryRegionEchoStonesResult {
  readonly nextSeq: number;
  readonly stones: readonly EchoStoneRecord[];
}

export interface ReportEchoStoneOptions {
  readonly networkHash?: string | null;
  readonly limiter?: HourlyEchoRateLimiter;
  readonly ipLimiter?: HourlyEchoRateLimiter;
  readonly identityBinding?: RateLimit;
  readonly ipBinding?: RateLimit;
  readonly ipKey?: string;
  readonly now?: () => number;
}

export type ReportEchoStoneResult =
  | {
      readonly ok: true;
      readonly reported: true;
      readonly duplicate: boolean;
      readonly reportCount: number;
      readonly hiddenForReporter: true;
      readonly hiddenGlobally: boolean;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 404 | 429;
      readonly code: 'invalid_input' | 'not_found' | 'rate_limited';
      readonly error: string;
    };

interface EchoAudioDbRow {
  audio_key: string;
  content_type: string;
  byte_length: number;
  r2_key: string | null;
  blob: unknown;
}

interface EchoStoneDbRow {
  seq: number;
  ring_key: string;
  object_id: string;
  rs: number;
  ru: number;
  author_id: string;
  author_kind: string;
  timbre: string;
  cadence: string;
  pos_json: string;
  normal_json: string;
  audio_key: string | null;
  transcript: string;
  created_sim_s: number;
  created_at: number;
  hidden: number;
  report_count: number;
}

function toHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

/** Computes a lowercase 64-char SHA-256 hex digest for an audio byte buffer. */
export async function computeEchoAudioSha256(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return toHex(digest);
}

/** Normalizes D1 (`number[]` / `ArrayBuffer` / `Uint8Array`) or `node:sqlite` BLOB values. */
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

function rowToEchoStone(row: EchoStoneDbRow): EchoStoneRecord | null {
  try {
    const pos = JSON.parse(row.pos_json) as RingPos;
    const normal = JSON.parse(row.normal_json) as UnitNormal3;
    return {
      seq: Number(row.seq),
      ringKey: row.ring_key,
      objectId: row.object_id,
      rs: Number(row.rs),
      ru: Number(row.ru),
      authorId: row.author_id,
      authorKind: row.author_kind === 'agent' ? 'agent' : 'human',
      timbre: row.timbre as EchoStoneTimbre,
      cadence: row.cadence as EchoStoneCadence,
      pos,
      normal,
      audioKey: row.audio_key ?? null,
      transcript: row.transcript,
      createdSimS: Number(row.created_sim_s),
      createdAt: Number(row.created_at),
    };
  } catch {
    return null;
  }
}

/**
 * Validates and persists a content-addressed Echo-Stone Opus audio clip.
 * Uses `bucket` (`env.ECHO_AUDIO_BUCKET`) under `echo-stones/<audioKey>` when bound,
 * otherwise stores the raw BLOB in D1 `echo_stone_audio` (`INSERT OR IGNORE`, idempotent).
 */
export async function storeEchoAudio(
  db: D1Database,
  bucket: R2Bucket | undefined,
  contentTypeHeader: string | null | undefined,
  bytes: Uint8Array,
  opts: { readonly now?: () => number } = {},
): Promise<StoreEchoAudioResult> {
  const checked = validateEchoAudioPayload(contentTypeHeader, bytes);
  if (!checked.ok) return checked;

  const audioKey = await computeEchoAudioSha256(bytes);
  const existing = await db
    .prepare(
      'SELECT audio_key, content_type, byte_length, r2_key, blob FROM echo_stone_audio WHERE audio_key = ?',
    )
    .bind(audioKey)
    .first<EchoAudioDbRow>();

  if (existing) {
    const ct: EchoStoneAudioContentType =
      existing.content_type === 'audio/webm' ? 'audio/webm' : 'audio/ogg';
    return {
      ok: true,
      audioKey,
      byteLength: Number(existing.byte_length),
      contentType: ct,
      storage: existing.r2_key ? 'r2' : 'd1',
      duplicate: true,
    };
  }

  const nowMs = Math.floor((opts.now ?? Date.now)());
  if (bucket) {
    const r2Key = `echo-stones/${audioKey}`;
    await bucket.put(r2Key, bytes, { httpMetadata: { contentType: checked.contentType } });
    await db
      .prepare(
        `INSERT OR IGNORE INTO echo_stone_audio
           (audio_key, content_type, byte_length, r2_key, blob, created_at)
         VALUES (?, ?, ?, ?, NULL, ?)`,
      )
      .bind(audioKey, checked.contentType, checked.byteLength, r2Key, nowMs)
      .run();
    return {
      ok: true,
      audioKey,
      byteLength: checked.byteLength,
      contentType: checked.contentType,
      storage: 'r2',
      duplicate: false,
    };
  }

  await db
    .prepare(
      `INSERT OR IGNORE INTO echo_stone_audio
         (audio_key, content_type, byte_length, r2_key, blob, created_at)
       VALUES (?, ?, ?, NULL, ?, ?)`,
    )
    .bind(audioKey, checked.contentType, checked.byteLength, bytes, nowMs)
    .run();

  return {
    ok: true,
    audioKey,
    byteLength: checked.byteLength,
    contentType: checked.contentType,
    storage: 'd1',
    duplicate: false,
  };
}

/**
 * Reads an Echo-Stone audio clip by content-addressed SHA-256 `audioKey`.
 * Checks R2 (`r2_key` + `env.ECHO_AUDIO_BUCKET`) first, then falls back to D1 `blob`.
 */
export async function readEchoAudio(
  db: D1Database,
  bucket: R2Bucket | undefined,
  rawAudioKey: string,
): Promise<EchoAudioPayload | null> {
  const audioKey = parseEchoAudioKey(rawAudioKey);
  if (!audioKey) return null;

  const row = await db
    .prepare(
      'SELECT audio_key, content_type, byte_length, r2_key, blob FROM echo_stone_audio WHERE audio_key = ?',
    )
    .bind(audioKey)
    .first<EchoAudioDbRow>();
  if (!row) return null;

  const contentType: EchoStoneAudioContentType =
    row.content_type === 'audio/webm' ? 'audio/webm' : 'audio/ogg';

  if (row.r2_key && bucket) {
    const obj = await bucket.get(row.r2_key);
    if (obj) {
      const bytes = new Uint8Array(await obj.arrayBuffer());
      return {
        audioKey,
        contentType,
        byteLength: bytes.byteLength,
        bytes,
        storage: 'r2',
      };
    }
  }

  const d1Bytes = toUint8Array(row.blob);
  if (d1Bytes && d1Bytes.byteLength > 0) {
    return {
      audioKey,
      contentType,
      byteLength: d1Bytes.byteLength,
      bytes: d1Bytes,
      storage: 'd1',
    };
  }

  return null;
}

/**
 * Validates and persists a shared-world Echo-Stone placement.
 * Enforces 35 m wrap-safe protected zones, idempotent same-author replay (`200`),
 * cross-author or conflicting-payload `objectId` rejection (`409`), existing `audioKey` check (`400`),
 * and per-author hourly rate limits (`12/hr` human, `4/hr` agent -> `429`).
 */
export async function placeEchoStone(
  db: D1Database,
  rawRingKey: string,
  rawInput: unknown,
  opts: PlaceEchoStoneOptions = {},
): Promise<PlaceEchoStoneResult> {
  const ringKey = parseRingKey(rawRingKey);
  if (!ringKey) {
    return { ok: false, status: 400, code: 'invalid_input', error: 'invalid ringKey' };
  }

  const circumferenceM =
    typeof opts.circumferenceM === 'number' &&
    Number.isFinite(opts.circumferenceM) &&
    opts.circumferenceM > 0
      ? opts.circumferenceM
      : 262_144;

  const checked = checkEchoStonePlaceInput(rawInput, circumferenceM);
  if (!checked.ok) {
    return { ok: false, status: 400, code: 'invalid_input', error: checked.error };
  }
  const input = checked.value;

  if (opts.protectedZones && opts.protectedZones.length > 0) {
    const violated = checkEchoProtectedZones(input.pos, circumferenceM, opts.protectedZones);
    if (violated) {
      return {
        ok: false,
        status: 403,
        code: 'protected_zone',
        error: `echo-stone placement falls inside 35 m protected ${violated.kind} zone (${violated.id})`,
      };
    }
  }

  const posJson = JSON.stringify(input.pos);
  const normalJson = JSON.stringify(input.normal);

  // Check existing (ring_key, object_id) before charging rate limits so idempotent retries succeed cleanly.
  const existing = await db
    .prepare(
      `SELECT seq, ring_key, object_id, rs, ru, author_id, author_kind, timbre, cadence,
              pos_json, normal_json, audio_key, transcript, created_sim_s, created_at, hidden, report_count
         FROM echo_stones
        WHERE ring_key = ? AND object_id = ?`,
    )
    .bind(ringKey, input.objectId)
    .first<EchoStoneDbRow>();

  if (existing) {
    if (existing.author_id !== input.authorId) {
      return {
        ok: false,
        status: 409,
        code: 'conflict',
        error: 'objectId is already owned by another author',
      };
    }
    const same =
      existing.author_kind === input.authorKind &&
      existing.timbre === input.timbre &&
      existing.cadence === input.cadence &&
      existing.pos_json === posJson &&
      existing.normal_json === normalJson &&
      (existing.audio_key ?? null) === input.audioKey &&
      existing.transcript === input.transcript;
    if (!same) {
      return {
        ok: false,
        status: 409,
        code: 'conflict',
        error: 'objectId already exists with different Echo-Stone payload',
      };
    }
    const stone = rowToEchoStone(existing);
    if (!stone) {
      return { ok: false, status: 409, code: 'conflict', error: 'existing record unreadable' };
    }
    return { ok: true, duplicate: true, seq: stone.seq, stone };
  }

  // Verify referenced audioKey exists before persisting stone.
  if (input.audioKey !== null) {
    const audioRow = await db
      .prepare('SELECT audio_key FROM echo_stone_audio WHERE audio_key = ?')
      .bind(input.audioKey)
      .first<{ audio_key: string }>();
    if (!audioRow) {
      return {
        ok: false,
        status: 400,
        code: 'invalid_input',
        error: 'referenced audioKey does not exist; upload audio first',
      };
    }
  }

  const nowMs = Math.floor((opts.now ?? Date.now)());
  const rl = await checkDualRateLimit({
    ...(opts.limiter
      ? { identityMemory: hourlyQuota(opts.limiter, input.authorId, input.authorKind, nowMs) }
      : {}),
    ...(opts.ipLimiter && opts.ipKey
      ? { ipMemory: hourlyQuota(opts.ipLimiter, opts.ipKey, input.authorKind, nowMs) }
      : {}),
    ...(opts.identityBinding
      ? {
          identityBinding: {
            binding: opts.identityBinding,
            key: `echo:id:${input.authorKind}:${input.authorId}`,
          },
        }
      : {}),
    ...(opts.ipBinding
      ? {
          ipBinding: {
            binding: opts.ipBinding,
            key: `echo:ip:${opts.ipKey ?? 'ip:anonymous'}`,
          },
        }
      : {}),
  });
  if (!rl.allowed) {
    if (rl.scope === 'ip') {
      const limitLabel = opts.ipLimiter ? ` (${opts.ipLimiter.limitFor(input.authorKind)}/hr)` : '';
      return {
        ok: false,
        status: 429,
        code: 'rate_limited',
        error: `hourly IP echo-stone limit${limitLabel} exceeded`,
      };
    }
    const limitLabel = opts.limiter ? ` (${opts.limiter.limitFor(input.authorKind)}/hr)` : '';
    return {
      ok: false,
      status: 429,
      code: 'rate_limited',
      error: `hourly echo-stone limit${limitLabel} exceeded`,
    };
  }

  const res = await db
    .prepare(
      `INSERT INTO echo_stones
         (ring_key, object_id, rs, ru, author_id, author_kind, timbre, cadence,
          pos_json, normal_json, audio_key, transcript, created_sim_s, created_at, hidden, report_count)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0)`,
    )
    .bind(
      ringKey,
      input.objectId,
      input.rs,
      input.ru,
      input.authorId,
      input.authorKind,
      input.timbre,
      input.cadence,
      posJson,
      normalJson,
      input.audioKey,
      input.transcript,
      input.createdSimS,
      nowMs,
    )
    .run();

  const seq = Number(res.meta?.last_row_id ?? 0);
  const stone: EchoStoneRecord = {
    seq,
    ringKey,
    objectId: input.objectId,
    rs: input.rs,
    ru: input.ru,
    authorId: input.authorId,
    authorKind: input.authorKind,
    timbre: input.timbre,
    cadence: input.cadence,
    pos: input.pos,
    normal: input.normal,
    audioKey: input.audioKey,
    transcript: input.transcript,
    createdSimS: input.createdSimS,
    createdAt: nowMs,
  };
  return { ok: true, duplicate: false, seq, stone };
}

/**
 * Queries visible Echo-Stones in a Level-5 2,048 m region `(rs, ru)` with delta `since` sync,
 * optional `hideAgents`, and automatic exclusion of stones reported by `viewerId`.
 */
export async function queryRegionEchoStones(
  db: D1Database,
  ringKey: string,
  rs: number,
  ru: number,
  opts: QueryRegionEchoStonesOptions = {},
): Promise<QueryRegionEchoStonesResult> {
  const since =
    typeof opts.since === 'number' && Number.isSafeInteger(opts.since) && opts.since >= 0
      ? opts.since
      : 0;
  const limit =
    typeof opts.limit === 'number' && Number.isSafeInteger(opts.limit) && opts.limit > 0
      ? Math.min(500, opts.limit)
      : 200;
  const hideAgents = Boolean(opts.hideAgents);
  const viewerId =
    typeof opts.viewerId === 'string' && opts.viewerId.length > 0 ? opts.viewerId : null;

  const clauses = ['ring_key = ?', 'rs = ?', 'ru = ?', 'hidden = 0', 'seq > ?'];
  const binds: unknown[] = [ringKey, rs, ru, since];

  if (hideAgents) {
    clauses.push(`author_kind != 'agent'`);
  }
  if (viewerId) {
    clauses.push(
      `NOT EXISTS (
         SELECT 1 FROM echo_stone_reports r
          WHERE r.ring_key = echo_stones.ring_key
            AND r.object_id = echo_stones.object_id
            AND r.reporter_id = ?
       )`,
    );
    binds.push(viewerId);
  }
  binds.push(limit);

  const sql = `SELECT seq, ring_key, object_id, rs, ru, author_id, author_kind, timbre, cadence,
                      pos_json, normal_json, audio_key, transcript, created_sim_s, created_at, hidden, report_count
                 FROM echo_stones
                WHERE ${clauses.join(' AND ')}
                ORDER BY seq ASC
                LIMIT ?`;

  const res = await db
    .prepare(sql)
    .bind(...binds)
    .all<EchoStoneDbRow>();

  const stones: EchoStoneRecord[] = [];
  let nextSeq = since;
  for (const row of res.results ?? []) {
    const stone = rowToEchoStone(row);
    if (!stone) continue;
    stones.push(stone);
    if (stone.seq > nextSeq) nextSeq = stone.seq;
  }
  return { nextSeq, stones };
}

/**
 * Records an idempotent moderation report for `(ringKey, objectId, reporterId)`.
 * Immediately hides the stone for the reporter in region queries, increments distinct
 * `report_count`, and auto-hides globally at three distinct networks. The primary key
 * allows only one network per reporter; unknown networks (NULL) never count.
 */
export async function reportEchoStone(
  db: D1Database,
  rawRingKey: string,
  rawObjectId: string,
  rawBody: unknown,
  opts: ReportEchoStoneOptions = {},
): Promise<ReportEchoStoneResult> {
  const ringKey = parseRingKey(rawRingKey);
  if (!ringKey) {
    return { ok: false, status: 400, code: 'invalid_input', error: 'invalid ringKey' };
  }
  const objectId = parseEchoObjectId(rawObjectId);
  if (!objectId) {
    return { ok: false, status: 400, code: 'invalid_input', error: 'invalid objectId' };
  }
  const checked = checkEchoStoneReportInput(rawBody);
  if (!checked.ok) {
    return { ok: false, status: 400, code: 'invalid_input', error: checked.error };
  }

  const existing = await db
    .prepare('SELECT hidden, report_count FROM echo_stones WHERE ring_key = ? AND object_id = ?')
    .bind(ringKey, objectId)
    .first<{ hidden: number; report_count: number }>();
  if (!existing) {
    return { ok: false, status: 404, code: 'not_found', error: 'echo-stone not found' };
  }

  const nowMs = Math.floor((opts.now ?? Date.now)());
  const reporterKind: WorldAuthorKind = checked.value.reporterId
    .trim()
    .toLowerCase()
    .startsWith('agent:')
    ? 'agent'
    : 'human';
  const rl = await checkDualRateLimit({
    ...(opts.limiter
      ? {
          identityMemory: hourlyQuota(opts.limiter, checked.value.reporterId, reporterKind, nowMs),
        }
      : {}),
    ...(opts.ipLimiter && opts.ipKey
      ? { ipMemory: hourlyQuota(opts.ipLimiter, opts.ipKey, reporterKind, nowMs) }
      : {}),
    ...(opts.identityBinding
      ? {
          identityBinding: {
            binding: opts.identityBinding,
            key: `echo-report:id:${checked.value.reporterId}`,
          },
        }
      : {}),
    ...(opts.ipBinding
      ? {
          ipBinding: {
            binding: opts.ipBinding,
            key: `echo-report:ip:${opts.ipKey ?? 'ip:anonymous'}`,
          },
        }
      : {}),
  });
  if (!rl.allowed) {
    return {
      ok: false,
      status: 429,
      code: 'rate_limited',
      error:
        rl.scope === 'ip'
          ? 'hourly IP echo-stone report limit exceeded'
          : 'hourly echo-stone report limit exceeded',
    };
  }
  const insertRes = await db
    .prepare(
      `INSERT OR IGNORE INTO echo_stone_reports
         (ring_key, object_id, reporter_id, reason, created_at, network_hash)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      ringKey,
      objectId,
      checked.value.reporterId,
      checked.value.reason,
      nowMs,
      opts.networkHash ?? null,
    )
    .run();

  const duplicate = Number(insertRes.meta?.changes ?? 0) === 0;

  // Atomically recompute report_count & auto-hide threshold in a single SQL statement
  // so concurrent reports can never overwrite report_count downward with a stale read.
  const updated = await db
    .prepare(
      `UPDATE echo_stones
          SET report_count = (
                SELECT COUNT(*)
                  FROM echo_stone_reports
                 WHERE ring_key = ?1 AND object_id = ?2
              ),
              hidden = CASE
                WHEN (
                  SELECT COUNT(DISTINCT network_hash)
                    FROM echo_stone_reports
                   WHERE ring_key = ?1 AND object_id = ?2
                ) >= ?3 THEN 1
                ELSE hidden
              END
        WHERE ring_key = ?1 AND object_id = ?2
       RETURNING hidden, report_count`,
    )
    .bind(ringKey, objectId, ECHO_STONE_GLOBAL_HIDE_REPORTS)
    .first<{ hidden: number; report_count: number }>();

  return {
    ok: true,
    reported: true,
    duplicate,
    reportCount: Number(updated?.report_count ?? existing.report_count),
    hiddenForReporter: true,
    hiddenGlobally: Number(updated?.hidden ?? existing.hidden) === 1,
  };
}
