// Storage for Fabric suggestions and questions (migration 2026-12-26-fabric.sql).
import type { FabricChange } from './source.ts';

export type FabricKind = 'suggestion' | 'question';
export const FABRIC_STATUSES = ['open', 'accepted', 'declined', 'closed'] as const;
export type FabricStatus = (typeof FABRIC_STATUSES)[number];

const DAY_MS = 24 * 60 * 60 * 1000;
export const FABRIC_RETENTION_DAYS = 180;
/** Caps across every sender, so many addresses together cannot fill the database. */
const FABRIC_MAX_OPEN = 500;
export const FABRIC_MAX_MESSAGES_PER_DAY = 500;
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

async function count(db: D1Database, sql: string, ...params: unknown[]): Promise<number> {
  const row = await db
    .prepare(sql)
    .bind(...params)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

/** True when a site-wide cap is reached and new messages are refused. */
export async function fabricIsFull(db: D1Database, now: number, newThread: boolean) {
  const today = await count(
    db,
    'SELECT COUNT(*) AS n FROM fabric_messages WHERE created_at >= ?1',
    now - DAY_MS,
  );
  if (today >= FABRIC_MAX_MESSAGES_PER_DAY) return true;
  if (!newThread) return false;
  const open = await count(db, "SELECT COUNT(*) AS n FROM fabric_threads WHERE status = 'open'");
  return open >= FABRIC_MAX_OPEN;
}

export async function createFabricThread(
  db: D1Database,
  input: {
    kind: FabricKind;
    body: string;
    version: string | null;
    changes?: readonly FabricChange[];
    now: number;
  },
): Promise<FabricThread> {
  const code = crypto.randomUUID();
  await db.batch([
    db
      .prepare(
        `INSERT INTO fabric_threads (code, kind, version, created_at, updated_at, changes)
         VALUES (?1, ?2, ?3, ?4, ?4, ?5)`,
      )
      .bind(
        code,
        input.kind,
        input.version,
        input.now,
        input.changes?.length ? JSON.stringify(input.changes) : null,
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
  if (!row) throw new Error('fabric thread was not stored');
  return toThread(row);
}

export async function addFabricMessage(
  db: D1Database,
  threadId: number,
  role: 'sender' | 'owner',
  body: string,
  now: number,
): Promise<void> {
  await db.batch([
    db
      .prepare(
        'INSERT INTO fabric_messages (thread_id, role, body, created_at) VALUES (?1, ?2, ?3, ?4)',
      )
      .bind(threadId, role, body, now),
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

/** Deletes threads, and their messages, untouched for the retention period. */
export async function purgeFabric(db: D1Database, now: number): Promise<void> {
  const cutoff = now - FABRIC_RETENTION_DAYS * DAY_MS;
  await db.batch([
    db
      .prepare(
        `DELETE FROM fabric_messages WHERE thread_id IN
           (SELECT id FROM fabric_threads WHERE updated_at < ?1)`,
      )
      .bind(cutoff),
    db.prepare('DELETE FROM fabric_threads WHERE updated_at < ?1').bind(cutoff),
  ]);
}
