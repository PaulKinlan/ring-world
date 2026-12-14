import type { ValidatedWorldOpInput, WorldAuthorKind, WorldOpKind } from './world-validate.ts';

/** Per-region active create-op density caps by kind and actor kind (MP2/anti-griefing). */
export const REGION_CAPS: Readonly<Record<WorldOpKind, Readonly<Record<WorldAuthorKind, number>>>> =
  {
    cairn: { human: 8, agent: 4 },
    'echo-stone': { human: 8, agent: 4 },
    marking: { human: 32, agent: 16 },
    'craft-ghost': { human: 16, agent: 4 },
  };

const CREATE_ACTIONS: Readonly<Record<WorldOpKind, string>> = {
  cairn: 'place',
  'echo-stone': 'place',
  marking: 'stamp',
  'craft-ghost': 'publish',
};

const REMOVE_ACTIONS: Readonly<Record<WorldOpKind, string>> = {
  cairn: 'remove',
  'echo-stone': 'remove',
  marking: 'erase',
  'craft-ghost': 'remove',
};

export interface WorldOpRecord {
  readonly seq: number;
  readonly ringKey: string;
  readonly rs: number;
  readonly ru: number;
  readonly kind: WorldOpKind;
  readonly action: string;
  readonly entityId: string;
  readonly clientOpId: string;
  readonly authorId: string;
  readonly authorKind: WorldAuthorKind;
  readonly simTimeS: number;
  readonly createdAt: number;
  readonly payload: Record<string, unknown>;
}

export interface WorldOpDbRow {
  seq: number;
  ring_key: string;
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

export type WorldOpsOutcome =
  | 'created'
  | 'duplicate'
  | 'conflict'
  | 'capacity'
  | 'forbidden'
  | 'rate_limited'
  | 'invalid';

export interface WorldOpsTiming {
  readonly status: number;
  readonly outcome: WorldOpsOutcome;
  readonly dbRoundTrips: number;
  readonly authMs: number;
  readonly parseMs: number;
  readonly rateLimitMs: number;
  readonly dbMs: number;
  readonly notifyMs: number;
  readonly totalMs: number;
}

interface OpsDiagnosticRow extends Omit<WorldOpDbRow, 'seq'> {
  seq: number | null;
  total_active?: number;
  agent_active?: number;
}

export const WORLD_OP_SELECT_COLS =
  'seq, ring_key, rs, ru, kind, action, entity_id, client_op_id, ' +
  'author_id, author_kind, sim_time_s, created_at, payload_json';

const MAX_RECENT_COMMITTED_OPS = 512;

const ACTIVE_ENTITIES_FROM_SQL =
  'FROM world_ops w ' +
  'WHERE w.ring_key = ?1 AND w.rs = ?2 AND w.ru = ?3 AND w.kind = ?4 AND w.hidden = 0 ' +
  '  AND w.action = ?13 ' +
  '  AND NOT EXISTS (' +
  '    SELECT 1 FROM world_ops r ' +
  '    WHERE r.ring_key = w.ring_key AND r.kind = w.kind AND r.entity_id = w.entity_id ' +
  '      AND r.hidden = 0 AND r.action = ?15 AND r.seq > w.seq' +
  '  )';

const INSERT_BASE_SQL =
  'INSERT OR IGNORE INTO world_ops ' +
  '(ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, payload_json) ' +
  'SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12 ' +
  'WHERE CASE ' +
  '  WHEN EXISTS (SELECT 1 FROM world_ops e WHERE e.ring_key = ?1 AND e.client_op_id = ?7) THEN 0 ' +
  '  WHEN ?8 IS NOT COALESCE((' +
  '    SELECT o.author_id FROM world_ops o ' +
  '    WHERE o.ring_key = ?1 AND o.kind = ?4 AND o.entity_id = ?6 AND o.action = ?13 AND o.hidden = 0 ' +
  '    ORDER BY o.seq DESC LIMIT 1' +
  '  ), ?14) THEN 0 ';

const INSERT_NON_CREATE_SQL = `${INSERT_BASE_SQL} ELSE 1 END = 1 RETURNING ${WORLD_OP_SELECT_COLS}`;
const INSERT_HUMAN_CREATE_SQL =
  `${INSERT_BASE_SQL}` +
  ` WHEN (SELECT COUNT(DISTINCT w.entity_id) ${ACTIVE_ENTITIES_FROM_SQL}) >= ?16 THEN 0` +
  ` ELSE 1 END = 1 RETURNING ${WORLD_OP_SELECT_COLS}`;
const INSERT_AGENT_CREATE_SQL =
  `${INSERT_BASE_SQL}` +
  ` WHEN (SELECT CASE` +
  `   WHEN COUNT(DISTINCT w.entity_id) < ?16` +
  `     AND COUNT(DISTINCT CASE WHEN w.author_kind = 'agent' THEN w.entity_id END) < ?17` +
  `   THEN 1 ELSE 0 END ${ACTIVE_ENTITIES_FROM_SQL}) = 0 THEN 0` +
  ` ELSE 1 END = 1 RETURNING ${WORLD_OP_SELECT_COLS}`;

const DIAGNOSE_ACTIVE_FROM_SQL =
  'FROM world_ops w ' +
  'WHERE w.ring_key = ?1 AND w.rs = ?2 AND w.ru = ?3 AND w.kind = ?4 AND w.hidden = 0 ' +
  '  AND w.action = ?6 ' +
  '  AND NOT EXISTS (' +
  '    SELECT 1 FROM world_ops r ' +
  '    WHERE r.ring_key = w.ring_key AND r.kind = w.kind AND r.entity_id = w.entity_id ' +
  '      AND r.hidden = 0 AND r.action = ?7 AND r.seq > w.seq' +
  '  )';

const DIAGNOSE_CREATE_SQL =
  'SELECT ' +
  '  e.seq, e.ring_key, e.rs, e.ru, e.kind, e.action, e.entity_id, ' +
  '  e.client_op_id, e.author_id, e.author_kind, e.sim_time_s, e.created_at, e.payload_json, ' +
  `  (SELECT COUNT(DISTINCT w.entity_id) ${DIAGNOSE_ACTIVE_FROM_SQL}) AS total_active, ` +
  `  (SELECT COUNT(DISTINCT CASE WHEN w.author_kind = 'agent' THEN w.entity_id END) ${DIAGNOSE_ACTIVE_FROM_SQL}) AS agent_active ` +
  'FROM (SELECT 1 AS _probe) ' +
  'LEFT JOIN world_ops e ON e.ring_key = ?1 AND e.client_op_id = ?5';

const DIAGNOSE_NON_CREATE_SQL = `SELECT ${WORLD_OP_SELECT_COLS} FROM world_ops WHERE ring_key = ?1 AND client_op_id = ?2`;

// Per-DB bounded isolate LRU for committed `(ringKey, clientOpId)` rows: `world_ops`
// content columns are immutable once written (`rollbackAuthorOps` only flips `hidden = 1`),
// so same-isolate retries resolve in 0 D1 round trips without consuming rate-limit burst.
const recentCommittedByDb = new WeakMap<D1Database, Map<string, WorldOpDbRow>>();

function decodePayload(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Fall through to empty payload for corrupted legacy rows.
  }
  return {};
}

export function rowToOp(row: WorldOpDbRow): WorldOpRecord {
  return {
    seq: Number(row.seq),
    ringKey: String(row.ring_key),
    rs: Number(row.rs),
    ru: Number(row.ru),
    kind: row.kind as WorldOpKind,
    action: String(row.action),
    entityId: String(row.entity_id),
    clientOpId: String(row.client_op_id),
    authorId: String(row.author_id),
    authorKind: row.author_kind === 'agent' ? 'agent' : 'human',
    simTimeS: Number(row.sim_time_s),
    createdAt: Number(row.created_at),
    payload: decodePayload(String(row.payload_json)),
  };
}

export function formatServerTiming(t: WorldOpsTiming): string {
  const f = (ms: number) => Math.max(0, ms).toFixed(2);
  return [
    `auth;dur=${f(t.authMs)}`,
    `parse;dur=${f(t.parseMs)}`,
    `rl;dur=${f(t.rateLimitMs)}`,
    `db;dur=${f(t.dbMs)};desc="trips=${t.dbRoundTrips}"`,
    `notify;dur=${f(t.notifyMs)}`,
    `total;dur=${f(t.totalMs)}`,
  ].join(', ');
}

export function sameOpIdentity(row: WorldOpDbRow, op: ValidatedWorldOpInput): boolean {
  return (
    row.kind === op.kind &&
    row.action === op.action &&
    row.entity_id === op.entityId &&
    row.author_id === op.authorId
  );
}

export function getCommittedOp(
  db: D1Database,
  ringKey: string,
  clientOpId: string,
): WorldOpDbRow | null {
  const cache = recentCommittedByDb.get(db);
  if (!cache) return null;
  const key = `${ringKey}\0${clientOpId}`;
  const hit = cache.get(key);
  if (!hit) return null;
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

export function rememberCommittedOp(db: D1Database, row: WorldOpDbRow): void {
  let cache = recentCommittedByDb.get(db);
  if (!cache) {
    cache = new Map();
    recentCommittedByDb.set(db, cache);
  }
  const key = `${row.ring_key}\0${row.client_op_id}`;
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= MAX_RECENT_COMMITTED_OPS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, row);
}

/**
 * Executes an atomic single-round-trip conditional `INSERT ... RETURNING` verifying
 * idempotency (`clientOpId`), entity ownership, and per-region density caps in one statement.
 */
export async function insertWorldOpReturning(
  db: D1Database,
  ringKey: string,
  op: ValidatedWorldOpInput,
  now: number,
): Promise<WorldOpDbRow | null> {
  const createAction = CREATE_ACTIONS[op.kind];
  const removeAction = REMOVE_ACTIONS[op.kind];
  const totalCap = REGION_CAPS[op.kind].human;
  const agentCap = REGION_CAPS[op.kind].agent;
  const payloadJson = JSON.stringify(op.payload);
  const ownerFallback = op.action === createAction ? op.authorId : null;

  const stmt = !op.isCreateAction
    ? db
        .prepare(INSERT_NON_CREATE_SQL)
        .bind(
          ringKey,
          op.rs,
          op.ru,
          op.kind,
          op.action,
          op.entityId,
          op.clientOpId,
          op.authorId,
          op.authorKind,
          op.simTimeS,
          now,
          payloadJson,
          createAction,
          ownerFallback,
        )
    : op.authorKind === 'agent'
      ? db
          .prepare(INSERT_AGENT_CREATE_SQL)
          .bind(
            ringKey,
            op.rs,
            op.ru,
            op.kind,
            op.action,
            op.entityId,
            op.clientOpId,
            op.authorId,
            op.authorKind,
            op.simTimeS,
            now,
            payloadJson,
            createAction,
            ownerFallback,
            removeAction,
            totalCap,
            agentCap,
          )
      : db
          .prepare(INSERT_HUMAN_CREATE_SQL)
          .bind(
            ringKey,
            op.rs,
            op.ru,
            op.kind,
            op.action,
            op.entityId,
            op.clientOpId,
            op.authorId,
            op.authorKind,
            op.simTimeS,
            now,
            payloadJson,
            createAction,
            ownerFallback,
            removeAction,
            totalCap,
          );
  const res = await stmt.all<WorldOpDbRow>();
  return res.results?.[0] ?? null;
}

/**
 * Single-round-trip fallback diagnostic executed only when `insertWorldOpReturning` yields no row.
 */
export async function diagnoseUninsertedWorldOp(
  db: D1Database,
  ringKey: string,
  op: ValidatedWorldOpInput,
): Promise<OpsDiagnosticRow | null> {
  const res = op.isCreateAction
    ? await db
        .prepare(DIAGNOSE_CREATE_SQL)
        .bind(
          ringKey,
          op.rs,
          op.ru,
          op.kind,
          op.clientOpId,
          CREATE_ACTIONS[op.kind],
          REMOVE_ACTIONS[op.kind],
        )
        .all<OpsDiagnosticRow>()
    : await db
        .prepare(DIAGNOSE_NON_CREATE_SQL)
        .bind(ringKey, op.clientOpId)
        .all<OpsDiagnosticRow>();
  return res.results?.[0] ?? null;
}
