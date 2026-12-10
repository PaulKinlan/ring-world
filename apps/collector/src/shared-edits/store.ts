// Phase-3 D1 persistence, hourly rate buckets, >256 ops/chunk snapshot compaction,
// and 1-action moderator rollback-by-author (`apps/collector/src/shared-edits/store.ts`).
import { parseRingKey, type WorldAuthorKind } from '../routes/world-validate.ts';
import {
  checkProtectedZones,
  checkSharedEditOpInput,
  type ProtectedZoneAnchor,
  SHARED_EDIT_COMPACTION_THRESHOLD,
  SHARED_EDIT_HOURLY_LIMIT_AGENT,
  SHARED_EDIT_HOURLY_LIMIT_HUMAN,
  type SharedEditAction,
  type SharedEditChunkCoord,
  type SharedEditKind,
  type ValidatedBuildPlacePayload,
} from './validate.ts';

const ONE_HOUR_MS = 3_600_000;

/** Per-author sliding 1-hour op quota limiter (`256 ops/hr` human, `128 ops/hr` agent). */
export class HourlyEditRateLimiter {
  readonly #buckets = new Map<string, number[]>();
  readonly #humanLimit: number;
  readonly #agentLimit: number;
  readonly #maxKeys: number;

  constructor(
    humanLimit = SHARED_EDIT_HOURLY_LIMIT_HUMAN,
    agentLimit = SHARED_EDIT_HOURLY_LIMIT_AGENT,
    maxKeys = 10_000,
  ) {
    this.#humanLimit =
      typeof humanLimit === 'number' && Number.isFinite(humanLimit)
        ? Math.max(1, Math.floor(humanLimit))
        : SHARED_EDIT_HOURLY_LIMIT_HUMAN;
    this.#agentLimit =
      typeof agentLimit === 'number' && Number.isFinite(agentLimit)
        ? Math.max(1, Math.floor(agentLimit))
        : SHARED_EDIT_HOURLY_LIMIT_AGENT;
    this.#maxKeys =
      typeof maxKeys === 'number' && Number.isFinite(maxKeys)
        ? Math.max(1, Math.floor(maxKeys))
        : 10_000;
  }

  limitFor(kind: WorldAuthorKind): number {
    return kind === 'agent' ? this.#agentLimit : this.#humanLimit;
  }

  allow(authorId: string, authorKind: WorldAuthorKind, nowMs: number): boolean {
    const safeNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    const limit = this.limitFor(authorKind);
    const cutoff = safeNow - ONE_HOUR_MS;
    let list = this.#buckets.get(authorId);
    if (!list) {
      if (this.#buckets.size >= this.#maxKeys) this.#evict(cutoff);
      list = [];
      this.#buckets.set(authorId, list);
    }
    while (list.length > 0 && (list[0] ?? 0) <= cutoff) {
      list.shift();
    }
    if (list.length >= limit) return false;
    list.push(safeNow);
    return true;
  }

  remaining(authorId: string, authorKind: WorldAuthorKind, nowMs: number): number {
    const safeNow = typeof nowMs === 'number' && Number.isFinite(nowMs) ? nowMs : Date.now();
    const limit = this.limitFor(authorKind);
    const list = this.#buckets.get(authorId);
    if (!list) return limit;
    const cutoff = safeNow - ONE_HOUR_MS;
    let active = 0;
    for (const ts of list) {
      if (ts > cutoff) active += 1;
    }
    return Math.max(0, limit - active);
  }

  #evict(cutoff: number): void {
    for (const [k, list] of this.#buckets.entries()) {
      while (list.length > 0 && (list[0] ?? 0) <= cutoff) list.shift();
      if (list.length === 0) this.#buckets.delete(k);
    }
    if (this.#buckets.size >= this.#maxKeys) this.#buckets.clear();
  }
}

export interface SharedEditOpRecord {
  readonly seq: number;
  readonly ringKey: string;
  readonly chunk: SharedEditChunkCoord;
  readonly rs: number;
  readonly ru: number;
  readonly kind: SharedEditKind;
  readonly action: SharedEditAction;
  readonly entityId: string;
  readonly clientOpId: string;
  readonly authorId: string;
  readonly authorKind: WorldAuthorKind;
  readonly simTimeS: number;
  readonly createdAt: number;
  readonly payload: Record<string, unknown>;
}

export interface SharedChunkSnapshotRecord {
  readonly ringKey: string;
  readonly chunk: SharedEditChunkCoord;
  readonly upToSeq: number;
  readonly opCount: number;
  readonly snapshotHash: string;
  readonly r2Key: string | null;
  readonly updatedAt: number;
  readonly payload: {
    readonly digOpCount: number;
    readonly activeBuilds: readonly {
      readonly entityId: string;
      readonly authorId: string;
      readonly authorKind: WorldAuthorKind;
      readonly part: ValidatedBuildPlacePayload;
    }[];
  };
}

export interface SubmitSharedEditOptions {
  readonly circumferenceM?: number;
  readonly protectedZones?: readonly ProtectedZoneAnchor[];
  readonly limiter?: HourlyEditRateLimiter;
  readonly compactionThreshold?: number;
  readonly now?: () => number;
}

export type SubmitSharedEditResult =
  | {
      readonly ok: true;
      readonly duplicate: boolean;
      readonly seq: number;
      readonly chunkOpCount: number;
      readonly needsCompaction: boolean;
      readonly op: SharedEditOpRecord;
    }
  | {
      readonly ok: false;
      readonly status: 400 | 403 | 409 | 429;
      readonly code:
        | 'invalid_input'
        | 'protected_zone'
        | 'forbidden_owner'
        | 'conflict'
        | 'rate_limited';
      readonly error: string;
    };

interface OpDbRow {
  seq: number;
  ring_key: string;
  chunk_x: number;
  chunk_y: number;
  chunk_z: number;
  rs: number;
  ru: number;
  kind: string;
  action: string;
  entity_id: string;
  client_op_id: string;
  author_id: string;
  author_kind: string;
  sim_time_s: number;
  created_at: number;
  payload_json: string;
}

interface SnapshotDbRow {
  ring_key: string;
  chunk_x: number;
  chunk_y: number;
  chunk_z: number;
  up_to_seq: number;
  op_count: number;
  snapshot_hash: string;
  r2_key: string | null;
  payload_json: string;
  updated_at: number;
}

function fnv1aHex(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

function decodeJsonObj(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Ignore malformed legacy rows.
  }
  return {};
}

function rowToOpRecord(row: OpDbRow): SharedEditOpRecord {
  return {
    seq: row.seq,
    ringKey: row.ring_key,
    chunk: { chunkX: row.chunk_x, chunkY: row.chunk_y, chunkZ: row.chunk_z },
    rs: row.rs,
    ru: row.ru,
    kind: row.kind as SharedEditKind,
    action: row.action as SharedEditAction,
    entityId: row.entity_id,
    clientOpId: row.client_op_id,
    authorId: row.author_id,
    authorKind: row.author_kind as WorldAuthorKind,
    simTimeS: row.sim_time_s,
    createdAt: row.created_at,
    payload: decodeJsonObj(row.payload_json),
  };
}

function rowToSnapshotRecord(row: SnapshotDbRow): SharedChunkSnapshotRecord {
  return {
    ringKey: row.ring_key,
    chunk: { chunkX: row.chunk_x, chunkY: row.chunk_y, chunkZ: row.chunk_z },
    upToSeq: row.up_to_seq,
    opCount: row.op_count,
    snapshotHash: row.snapshot_hash,
    r2Key: row.r2_key,
    updatedAt: row.updated_at,
    payload: decodeJsonObj(row.payload_json) as SharedChunkSnapshotRecord['payload'],
  };
}

/**
 * Computes active chunk op count and whether uncompacted delta ops since the latest snapshot
 * cross `threshold` (avoids re-compacting on every single op past `#256`).
 */
async function readChunkCompactionState(
  db: D1Database,
  ringKey: string,
  chunk: SharedEditChunkCoord,
  threshold: number,
  fallbackCount: number,
): Promise<{ readonly chunkOpCount: number; readonly needsCompaction: boolean }> {
  const countRow = await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM shared_edit_ops
       WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4 AND hidden = 0`,
    )
    .bind(ringKey, chunk.chunkX, chunk.chunkY, chunk.chunkZ)
    .first<{ cnt: number }>();
  const chunkOpCount = countRow?.cnt ?? fallbackCount;

  const snapHeader = await db
    .prepare(
      `SELECT up_to_seq FROM shared_chunk_snapshots
       WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4`,
    )
    .bind(ringKey, chunk.chunkX, chunk.chunkY, chunk.chunkZ)
    .first<{ up_to_seq: number }>();

  if (!snapHeader) {
    return { chunkOpCount, needsCompaction: chunkOpCount > threshold };
  }

  const deltaRow = await db
    .prepare(
      `SELECT COUNT(*) AS cnt FROM shared_edit_ops
       WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4
         AND hidden = 0 AND seq > ?5`,
    )
    .bind(ringKey, chunk.chunkX, chunk.chunkY, chunk.chunkZ, snapHeader.up_to_seq)
    .first<{ cnt: number }>();
  const uncompactedCount = deltaRow?.cnt ?? 0;
  return { chunkOpCount, needsCompaction: uncompactedCount > threshold };
}

/**
 * Validates, rate-limits, checks 35 m protected zones, deduplicates by `clientOpId`,
 * and persists one authoritative digging or building op into D1 `shared_edit_ops`.
 */
export async function submitSharedEditOp(
  db: D1Database,
  rawRingKey: string,
  rawInput: unknown,
  opts: SubmitSharedEditOptions = {},
): Promise<SubmitSharedEditResult> {
  const ringKey = parseRingKey(rawRingKey);
  if (!ringKey) {
    return { ok: false, status: 400, code: 'invalid_input', error: 'invalid ringKey' };
  }

  const checked = checkSharedEditOpInput(rawInput, opts.circumferenceM);
  if (!checked.ok) {
    return { ok: false, status: 400, code: 'invalid_input', error: checked.error };
  }
  const op = checked.value;
  const nowMs = (opts.now ?? (() => Date.now()))();
  const payloadJson = JSON.stringify(op.payload);

  // 1. Protected 35 m landmark / spawn zone enforcement.
  if (op.posForProtection && opts.protectedZones && opts.protectedZones.length > 0) {
    const violated = checkProtectedZones(
      op.posForProtection,
      opts.circumferenceM ?? 262_144,
      opts.protectedZones,
    );
    if (violated) {
      return {
        ok: false,
        status: 403,
        code: 'protected_zone',
        error: `edit blocked inside 35 m protected ${violated.kind} zone (${violated.id})`,
      };
    }
  }

  // 2. Idempotent client_op_id check (before consuming rate limit on retry!).
  const existing = await db
    .prepare(
      `SELECT seq, ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
              entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, payload_json
       FROM shared_edit_ops
       WHERE ring_key = ?1 AND client_op_id = ?2`,
    )
    .bind(ringKey, op.clientOpId)
    .first<OpDbRow>();

  if (existing) {
    if (
      existing.kind !== op.kind ||
      existing.action !== op.action ||
      existing.entity_id !== op.entityId ||
      existing.author_id !== op.authorId ||
      existing.payload_json !== payloadJson
    ) {
      return {
        ok: false,
        status: 409,
        code: 'conflict',
        error: 'clientOpId already used with a different op payload',
      };
    }
    const threshold = opts.compactionThreshold ?? SHARED_EDIT_COMPACTION_THRESHOLD;
    const { chunkOpCount, needsCompaction } = await readChunkCompactionState(
      db,
      ringKey,
      { chunkX: existing.chunk_x, chunkY: existing.chunk_y, chunkZ: existing.chunk_z },
      threshold,
      0,
    );
    return {
      ok: true,
      duplicate: true,
      seq: existing.seq,
      chunkOpCount,
      needsCompaction,
      op: rowToOpRecord(existing),
    };
  }

  // 3. Per-author hourly quota check (`256 ops/hr` human, `128 ops/hr` agent).
  if (opts.limiter && !opts.limiter.allow(op.authorId, op.authorKind, nowMs)) {
    return {
      ok: false,
      status: 429,
      code: 'rate_limited',
      error: `hourly edit quota exceeded (${opts.limiter.limitFor(op.authorKind)} ops/hr)`,
    };
  }

  // 4. Author ownership enforcement on `build` `remove`.
  if (op.kind === 'build' && op.action === 'remove') {
    const ownerRow = await db
      .prepare(
        `SELECT author_id FROM shared_edit_ops
         WHERE ring_key = ?1 AND kind = 'build' AND action = 'place'
           AND entity_id = ?2 AND hidden = 0
         ORDER BY seq DESC LIMIT 1`,
      )
      .bind(ringKey, op.entityId)
      .first<{ author_id: string }>();
    if (ownerRow && ownerRow.author_id !== op.authorId) {
      return {
        ok: false,
        status: 403,
        code: 'forbidden_owner',
        error: 'cannot remove a build part placed by another author',
      };
    }
  }

  // 5. Persist authoritative op.
  const inserted = await db
    .prepare(
      `INSERT INTO shared_edit_ops (
         ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
         entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, 0, ?15)
       RETURNING seq`,
    )
    .bind(
      ringKey,
      op.chunk.chunkX,
      op.chunk.chunkY,
      op.chunk.chunkZ,
      op.rs,
      op.ru,
      op.kind,
      op.action,
      op.entityId,
      op.clientOpId,
      op.authorId,
      op.authorKind,
      op.simTimeS,
      nowMs,
      payloadJson,
    )
    .first<{ seq: number }>();

  const seq = inserted?.seq ?? 0;
  const threshold = opts.compactionThreshold ?? SHARED_EDIT_COMPACTION_THRESHOLD;
  const { chunkOpCount, needsCompaction } = await readChunkCompactionState(
    db,
    ringKey,
    op.chunk,
    threshold,
    1,
  );

  return {
    ok: true,
    duplicate: false,
    seq,
    chunkOpCount,
    needsCompaction,
    op: {
      seq,
      ringKey,
      chunk: op.chunk,
      rs: op.rs,
      ru: op.ru,
      kind: op.kind,
      action: op.action,
      entityId: op.entityId,
      clientOpId: op.clientOpId,
      authorId: op.authorId,
      authorKind: op.authorKind,
      simTimeS: op.simTimeS,
      createdAt: nowMs,
      payload: op.payload as Record<string, unknown>,
    },
  };
}

/**
 * Compacts all non-hidden ops in one 32 m chunk into `shared_chunk_snapshots` with a
 * deterministic hash and optional R2 key metadata (triggered once a chunk exceeds 256 ops).
 */
export async function compactChunkSnapshot(
  db: D1Database,
  rawRingKey: string,
  chunk: SharedEditChunkCoord,
  opts: { readonly r2Key?: string | null; readonly now?: () => number } = {},
): Promise<SharedChunkSnapshotRecord | null> {
  const ringKey = parseRingKey(rawRingKey);
  if (!ringKey) return null;
  const nowMs = (opts.now ?? (() => Date.now()))();

  const res = await db
    .prepare(
      `SELECT seq, ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
              entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, payload_json
       FROM shared_edit_ops
       WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4 AND hidden = 0
       ORDER BY seq ASC`,
    )
    .bind(ringKey, chunk.chunkX, chunk.chunkY, chunk.chunkZ)
    .all<OpDbRow>();

  const rows = res.results ?? [];
  if (rows.length === 0) return null;

  let upToSeq = 0;
  let digOpCount = 0;
  const builds = new Map<
    string,
    {
      entityId: string;
      authorId: string;
      authorKind: WorldAuthorKind;
      part: ValidatedBuildPlacePayload;
    }
  >();

  for (const row of rows) {
    if (row.seq > upToSeq) upToSeq = row.seq;
    if (row.kind === 'dig') {
      digOpCount += 1;
    } else if (row.kind === 'build') {
      if (row.action === 'place') {
        builds.set(row.entity_id, {
          entityId: row.entity_id,
          authorId: row.author_id,
          authorKind: row.author_kind as WorldAuthorKind,
          part: decodeJsonObj(row.payload_json) as unknown as ValidatedBuildPlacePayload,
        });
      } else if (row.action === 'remove') {
        builds.delete(row.entity_id);
      }
    }
  }

  const activeBuilds = [...builds.values()].sort((a, b) => a.entityId.localeCompare(b.entityId));
  const payload = { digOpCount, activeBuilds };
  const payloadJson = JSON.stringify(payload);
  const snapshotHash = fnv1aHex(`${ringKey}:${upToSeq}:${rows.length}:${payloadJson}`);
  const r2Key = opts.r2Key ?? null;

  const upsertRes = await db
    .prepare(
      `INSERT INTO shared_chunk_snapshots (
         ring_key, chunk_x, chunk_y, chunk_z, up_to_seq, op_count,
         snapshot_hash, r2_key, payload_json, updated_at
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
       ON CONFLICT (ring_key, chunk_x, chunk_y, chunk_z) DO UPDATE SET
         up_to_seq = excluded.up_to_seq,
         op_count = excluded.op_count,
         snapshot_hash = excluded.snapshot_hash,
         r2_key = excluded.r2_key,
         payload_json = excluded.payload_json,
         updated_at = excluded.updated_at
       WHERE excluded.up_to_seq >= shared_chunk_snapshots.up_to_seq`,
    )
    .bind(
      ringKey,
      chunk.chunkX,
      chunk.chunkY,
      chunk.chunkZ,
      upToSeq,
      rows.length,
      snapshotHash,
      r2Key,
      payloadJson,
      nowMs,
    )
    .run();

  if (Number(upsertRes.meta?.changes ?? 1) === 0) {
    const winningRow = await db
      .prepare(
        `SELECT ring_key, chunk_x, chunk_y, chunk_z, up_to_seq, op_count,
                snapshot_hash, r2_key, payload_json, updated_at
         FROM shared_chunk_snapshots
         WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4`,
      )
      .bind(ringKey, chunk.chunkX, chunk.chunkY, chunk.chunkZ)
      .first<SnapshotDbRow>();
    if (winningRow) return rowToSnapshotRecord(winningRow);
  }

  return {
    ringKey,
    chunk,
    upToSeq,
    opCount: rows.length,
    snapshotHash,
    r2Key,
    updatedAt: nowMs,
    payload,
  };
}

/**
 * Reads a chunk's latest compacted snapshot (when `since === 0`) plus incremental ops after `since`,
 * honoring `hideAgents` human sovereignty.
 */
export async function queryChunkEdits(
  db: D1Database,
  rawRingKey: string,
  chunk: SharedEditChunkCoord,
  opts: { readonly since?: number; readonly hideAgents?: boolean; readonly limit?: number } = {},
): Promise<{
  readonly snapshot: SharedChunkSnapshotRecord | null;
  readonly ops: readonly SharedEditOpRecord[];
  readonly nextSeq: number;
}> {
  const ringKey = parseRingKey(rawRingKey);
  if (!ringKey) return { snapshot: null, ops: [], nextSeq: 0 };
  const since =
    typeof opts.since === 'number' && Number.isSafeInteger(opts.since) && opts.since > 0
      ? opts.since
      : 0;
  const limit =
    typeof opts.limit === 'number' && Number.isSafeInteger(opts.limit)
      ? Math.max(1, Math.min(500, opts.limit))
      : 200;
  const hideAgents = Boolean(opts.hideAgents);

  let snapshot: SharedChunkSnapshotRecord | null = null;
  let effectiveSince = since;
  if (since === 0 && !hideAgents) {
    const snapRow = await db
      .prepare(
        `SELECT ring_key, chunk_x, chunk_y, chunk_z, up_to_seq, op_count,
                snapshot_hash, r2_key, payload_json, updated_at
         FROM shared_chunk_snapshots
         WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4`,
      )
      .bind(ringKey, chunk.chunkX, chunk.chunkY, chunk.chunkZ)
      .first<SnapshotDbRow>();
    if (snapRow) {
      snapshot = rowToSnapshotRecord(snapRow);
      effectiveSince = Math.max(effectiveSince, snapRow.up_to_seq);
    }
  }

  const sql = hideAgents
    ? `SELECT seq, ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
              entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, payload_json
       FROM shared_edit_ops
       WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4
         AND hidden = 0 AND author_kind != 'agent' AND seq > ?5
       ORDER BY seq ASC LIMIT ?6`
    : `SELECT seq, ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
              entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, payload_json
       FROM shared_edit_ops
       WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4
         AND hidden = 0 AND seq > ?5
       ORDER BY seq ASC LIMIT ?6`;

  const res = await db
    .prepare(sql)
    .bind(ringKey, chunk.chunkX, chunk.chunkY, chunk.chunkZ, effectiveSince, limit)
    .all<OpDbRow>();
  const ops = (res.results ?? []).map(rowToOpRecord);
  const nextSeq = ops.length > 0 ? (ops[ops.length - 1]?.seq ?? effectiveSince) : effectiveSince;
  return { snapshot, ops, nextSeq };
}

/**
 * 1-action moderator rollback for Phase-3 shared edits: hides every op authored by `authorId`
 * (optionally scoped to `ringKey`) AND invalidates all affected compacted chunk snapshots so
 * rolled-back chunks recompute cleanly from surviving non-hidden ops.
 */
export async function rollbackSharedEditsByAuthor(
  db: D1Database,
  authorId: string,
  rawRingKey?: string,
): Promise<{ readonly hiddenCount: number; readonly invalidatedChunks: number }> {
  const safeAuthor = authorId.trim();
  if (!safeAuthor) return { hiddenCount: 0, invalidatedChunks: 0 };
  const ringKey = rawRingKey !== undefined ? parseRingKey(rawRingKey) : null;
  if (rawRingKey !== undefined && !ringKey) return { hiddenCount: 0, invalidatedChunks: 0 };

  const affectedChunksRes = ringKey
    ? await db
        .prepare(
          `SELECT DISTINCT ring_key, chunk_x, chunk_y, chunk_z
           FROM shared_edit_ops
           WHERE author_id = ?1 AND ring_key = ?2 AND hidden = 0`,
        )
        .bind(safeAuthor, ringKey)
        .all<{ ring_key: string; chunk_x: number; chunk_y: number; chunk_z: number }>()
    : await db
        .prepare(
          `SELECT DISTINCT ring_key, chunk_x, chunk_y, chunk_z
           FROM shared_edit_ops
           WHERE author_id = ?1 AND hidden = 0`,
        )
        .bind(safeAuthor)
        .all<{ ring_key: string; chunk_x: number; chunk_y: number; chunk_z: number }>();

  const affectedChunks = affectedChunksRes.results ?? [];

  const updateRes = ringKey
    ? await db
        .prepare(
          `UPDATE shared_edit_ops SET hidden = 1
           WHERE author_id = ?1 AND ring_key = ?2 AND hidden = 0`,
        )
        .bind(safeAuthor, ringKey)
        .run()
    : await db
        .prepare(
          `UPDATE shared_edit_ops SET hidden = 1
           WHERE author_id = ?1 AND hidden = 0`,
        )
        .bind(safeAuthor)
        .run();

  let invalidatedChunks = 0;
  for (const ch of affectedChunks) {
    const del = await db
      .prepare(
        `DELETE FROM shared_chunk_snapshots
         WHERE ring_key = ?1 AND chunk_x = ?2 AND chunk_y = ?3 AND chunk_z = ?4`,
      )
      .bind(ch.ring_key, ch.chunk_x, ch.chunk_y, ch.chunk_z)
      .run();
    if ((del.meta?.changes ?? 0) > 0) invalidatedChunks += 1;
  }

  return {
    hiddenCount: updateRes.meta?.changes ?? 0,
    invalidatedChunks,
  };
}
