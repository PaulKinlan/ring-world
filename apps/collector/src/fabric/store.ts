// Storage for Fabric suggestions and questions (migration 2026-12-26-fabric.sql).
import type { FabricChange } from './source.ts';

export type FabricKind = 'suggestion' | 'question';
export const FABRIC_STATUSES = ['open', 'accepted', 'declined', 'closed'] as const;
export type FabricStatus = (typeof FABRIC_STATUSES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
export const FABRIC_RETENTION_DAYS = 180;
const HOUR_MS = DAY_MS / 24;
export const FABRIC_PER_NETWORK_HOUR = 20;
export const FABRIC_UNANSWERED_DAYS = 30;
/** Split the site budget equally so neither kind can exhaust the other. */
const FABRIC_MAX_OPEN = 250;
const FABRIC_NEW_PER_HOUR = 100;
export const FABRIC_MAX_MESSAGES_PER_DAY = 250;
export const FABRIC_MAX_THREAD_MESSAGES = 50;

interface FabricThread {
  readonly id: number;
  readonly code: string;
  readonly kind: FabricKind;
  readonly status: FabricStatus;
  readonly isPublic: boolean;
  readonly version: string | null;
  readonly changes: readonly FabricChange[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface FabricMessage {
  readonly role: 'sender' | 'owner';
  readonly body: string;
  readonly createdAt: number;
}

export interface FabricThreadWithMessages extends FabricThread {
  readonly messages: readonly FabricMessage[];
}

interface ThreadRow {
  id: number;
  code: string;
  kind: FabricKind;
  status: FabricStatus;
  is_public: number;
  version: string | null;
  changes: string | null;
  created_at: number;
  updated_at: number;
}

interface MessageRow {
  thread_id: number;
  role: 'sender' | 'owner';
  body: string;
  created_at: number;
}

function toThread(row: ThreadRow): FabricThread {
  return {
    id: row.id,
    code: row.code,
    kind: row.kind,
    status: row.status,
    isPublic: row.is_public === 1,
    version: row.version,
    changes: row.changes ? (JSON.parse(row.changes) as FabricChange[]) : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const toMessage = (row: MessageRow): FabricMessage => ({
  role: row.role,
  body: row.body,
  createdAt: row.created_at,
});

/** Atomically reserve one attempt, including the preceding day when the hour spans midnight. */
export async function reserveFabricAttempt(
  db: D1Database,
  now: number,
  hash: string,
  previous: string,
) {
  const result = await db
    .prepare(`INSERT INTO fabric_quota(network_hash, attempted_at)
    SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM fabric_quota
      WHERE network_hash IN (?1, ?3) AND attempted_at > ?4) < ?5`)
    .bind(hash, now, previous, now - HOUR_MS, FABRIC_PER_NETWORK_HOUR)
    .run();
  return result.meta.changes === 1;
}

// The admission checks run inside the insert, so racing isolates cannot take the last slot twice.
// Start with the time index, not all retained threads of this kind.
const dailyCapacity = `(SELECT COUNT(*) FROM fabric_messages m
  CROSS JOIN fabric_threads t ON t.id = m.thread_id WHERE m.created_at >= ?6 AND t.kind = ?2)
  < ${FABRIC_MAX_MESSAGES_PER_DAY}`;

export async function createFabricThread(
  db: D1Database,
  input: {
    kind: FabricKind;
    body: string;
    version: string | null;
    changes?: readonly FabricChange[];
    now: number;
  },
): Promise<FabricThread | null> {
  const code = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        `INSERT INTO fabric_threads (code, kind, version, created_at, updated_at, changes)
         SELECT ?1, ?2, ?3, ?4, ?4, ?5 WHERE ${dailyCapacity}
         AND (SELECT COUNT(*) FROM fabric_threads WHERE kind = ?2 AND status = 'open') < ${FABRIC_MAX_OPEN}
         AND (SELECT COUNT(*) FROM fabric_threads WHERE kind = ?2 AND created_at > ?7) < ${FABRIC_NEW_PER_HOUR}`,
      )
      .bind(
        code,
        input.kind,
        input.version,
        input.now,
        input.changes?.length ? JSON.stringify(input.changes) : null,
        input.now - DAY_MS,
        input.now - HOUR_MS,
      ),
    db
      .prepare(
        `INSERT INTO fabric_messages (thread_id, role, body, created_at)
         SELECT id, 'sender', ?2, ?3 FROM fabric_threads WHERE code = ?1`,
      )
      .bind(code, input.body, input.now),
  ]);
  const row = await db
    .prepare('SELECT * FROM fabric_threads WHERE code = ?1')
    .bind(code)
    .first<ThreadRow>();
  return row ? toThread(row) : null;
}

export async function addFabricReply(db: D1Database, threadId: number, body: string, now: number) {
  const [insert] = await db.batch([
    db
      .prepare(`INSERT INTO fabric_messages(thread_id, role, body, created_at)
      SELECT id, 'sender', ?3, ?4 FROM fabric_threads WHERE id = ?1 AND kind = ?2 AND status = 'open'
      AND (SELECT COUNT(*) FROM fabric_messages WHERE thread_id = ?1) < ?5 AND ${dailyCapacity}`)
      .bind(threadId, 'question', body, now, FABRIC_MAX_THREAD_MESSAGES, now - DAY_MS),
    db
      .prepare(`UPDATE fabric_threads SET updated_at = ?2 WHERE id = ?1 AND changes() = 1`)
      .bind(threadId, now),
  ]);
  return insert?.meta.changes === 1;
}

export async function addFabricAnswer(
  db: D1Database,
  threadId: number,
  body: string,
  now: number,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO fabric_messages (thread_id, role, body, created_at) VALUES (?1, 'owner', ?2, ?3)`,
      )
      .bind(threadId, body, now),
    db.prepare('UPDATE fabric_threads SET updated_at = ?2 WHERE id = ?1').bind(threadId, now),
  ]);
}

async function withMessages(
  db: D1Database,
  row: ThreadRow | null,
): Promise<FabricThreadWithMessages | null> {
  if (!row) return null;
  const { results } = await db
    .prepare('SELECT * FROM fabric_messages WHERE thread_id = ?1 ORDER BY id')
    .bind(row.id)
    .all<MessageRow>();
  return { ...toThread(row), messages: results.map(toMessage) };
}

export async function fabricThreadByCode(db: D1Database, kind: FabricKind, code: string) {
  return withMessages(
    db,
    await db
      .prepare('SELECT * FROM fabric_threads WHERE code = ?1 AND kind = ?2')
      .bind(code, kind)
      .first<ThreadRow>(),
  );
}

export async function fabricThreadById(db: D1Database, id: number) {
  return withMessages(
    db,
    await db.prepare('SELECT * FROM fabric_threads WHERE id = ?1').bind(id).first<ThreadRow>(),
  );
}

/** Suggestions the owner chose to publish, newest first. */
export async function publicSuggestions(db: D1Database): Promise<FabricThreadWithMessages[]> {
  return listThreads(db, "WHERE kind = 'suggestion' AND is_public = 1", 100);
}

/** Everything, open first, for the admin page. */
export async function allFabricThreads(db: D1Database): Promise<FabricThreadWithMessages[]> {
  return listThreads(db, "ORDER BY status = 'open' DESC, updated_at DESC", 200);
}

async function listThreads(db: D1Database, clause: string, limit: number) {
  const order = clause.startsWith('ORDER') ? clause : `${clause} ORDER BY id DESC`;
  const ids = `SELECT id FROM fabric_threads ${order} LIMIT ${limit}`;
  const [threads, messages] = await Promise.all([
    db.prepare(`SELECT * FROM fabric_threads ${order} LIMIT ${limit}`).all<ThreadRow>(),
    db
      .prepare(`SELECT * FROM fabric_messages WHERE thread_id IN (${ids}) ORDER BY id`)
      .all<MessageRow>(),
  ]);
  const byThread = new Map<number, FabricMessage[]>();
  for (const m of messages.results) {
    byThread.set(m.thread_id, [...(byThread.get(m.thread_id) ?? []), toMessage(m)]);
  }
  return threads.results.map((row) => ({
    ...toThread(row),
    messages: byThread.get(row.id) ?? [],
  }));
}

export async function updateFabricThread(
  db: D1Database,
  id: number,
  change: { status?: FabricStatus; isPublic?: boolean },
  now: number,
): Promise<void> {
  await db
    .prepare(
      `UPDATE fabric_threads SET status = COALESCE(?2, status),
         is_public = COALESCE(?3, is_public), updated_at = ?4 WHERE id = ?1`,
    )
    .bind(
      id,
      change.status ?? null,
      change.isPublic === undefined ? null : Number(change.isPublic),
      now,
    )
    .run();
}

export async function closeFabricThreads(db: D1Database, ids: number[], now: number) {
  await db
    .prepare(`UPDATE fabric_threads SET status = 'closed', updated_at = ?1
    WHERE status = 'open' AND id IN (SELECT value FROM json_each(?2))`)
    .bind(now, JSON.stringify(ids))
    .run();
}

export async function purgeFabric(db: D1Database, now: number): Promise<void> {
  const cutoff = now - FABRIC_RETENTION_DAYS * DAY_MS;
  await db.batch([
    db.prepare('DELETE FROM fabric_quota WHERE attempted_at <= ?1').bind(now - HOUR_MS),
    // Automatic closure is not activity: preserve the deletion deadline.
    db
      .prepare(`UPDATE fabric_threads SET status = 'closed' WHERE status = 'open' AND updated_at <= ?1
      AND NOT EXISTS (SELECT 1 FROM fabric_messages WHERE thread_id = fabric_threads.id AND role = 'owner')`)
      .bind(now - FABRIC_UNANSWERED_DAYS * DAY_MS),
    db
      .prepare(
        `DELETE FROM fabric_messages WHERE thread_id IN
           (SELECT id FROM fabric_threads WHERE updated_at < ?1)`,
      )
      .bind(cutoff),
    db.prepare('DELETE FROM fabric_threads WHERE updated_at < ?1').bind(cutoff),
  ]);
}
