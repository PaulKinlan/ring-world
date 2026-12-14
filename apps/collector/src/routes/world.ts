// Phase-1 shared-world async persistence API (`docs/design/22-multiplayer.md`):
//   - `GET  /_/w/:ringKey/region/:rs/:ru?since=<seq>&limit=<n>&kind=<kind>&hideAgents=1`
//   - `POST /_/w/:ringKey/ops`
//   - `POST /admin/api/world/rollback` (behind Cloudflare Access `/admin`)
//
// Stores validated zero-free-text (MP2) ops for Signal Cairns, Resonance Echo-Stones,
// World Markings, and Craft Ghosts in D1 (`env.WORLD_DB ?? env.OBS_DB`) with idempotent
// `clientOpId` deduplication, per-author rate limits, per-region density caps, and
// 1-action moderator rollback-by-author.
import type { Env } from '../env.ts';
import { attributed, type WorldActor, withWorldActor } from '../identity/world.ts';
import { json, methodNotAllowed, parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { notifyRegionChanged } from '../lib/region-notify.ts';
import {
  checkWorldOpInput,
  isWorldOpKind,
  parseAuthorId,
  parseRegionCoord,
  parseRingKey,
  WORLD_MAX_OP_BYTES,
  WORLD_REGION_EDGE_M,
  type WorldAuthorKind,
  type WorldOpKind,
} from './world-validate.ts';

export const WORLD_ENDPOINT_PREFIX = '/_/w/';
export { WORLD_REGION_EDGE_M };

/** Default and upper-bound page sizes for region op-log queries. */
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;

/** Isolate-scoped rate limiters: humans get 12 burst + 0.5/s; agents get 4 burst + 0.1/s; IP bucket caps rotated authorIds. */
const humanLimiter = new RateLimiter(12, 0.5);
const agentLimiter = new RateLimiter(4, 0.1);
const opsIpLimiter = new RateLimiter(60, 2);

/** Per-region active create-op density caps by kind and actor kind (MP2/anti-griefing). */
const REGION_CAPS: Readonly<Record<WorldOpKind, Readonly<Record<WorldAuthorKind, number>>>> = {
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

interface WorldOpDbRow {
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

export interface WorldHandlerOptions {
  readonly humanLimiter?: RateLimiter;
  readonly agentLimiter?: RateLimiter;
  readonly ipLimiter?: RateLimiter;
  readonly now?: () => number;
}

function worldDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

function noStoreJson(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

function parseNonNegSafeInt(raw: string | null, fallback: number): number | null {
  if (raw === null || raw.trim() === '') return fallback;
  if (!/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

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

function rowToOp(row: WorldOpDbRow): WorldOpRecord {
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

/**
 * Counts currently active (created, not later removed, not hidden) entities of `kind`
 * inside `(ringKey, rs, ru)` (optionally filtered to `authorKind === 'agent'`).
 */
async function countActiveEntitiesInRegion(
  db: D1Database,
  ringKey: string,
  rs: number,
  ru: number,
  kind: WorldOpKind,
  agentOnly: boolean,
): Promise<number> {
  const createAction = CREATE_ACTIONS[kind];
  const removeAction = REMOVE_ACTIONS[kind];
  const agentClause = agentOnly ? " AND w.author_kind = 'agent'" : '';
  const sql =
    'SELECT COUNT(DISTINCT w.entity_id) AS cnt FROM world_ops w ' +
    'WHERE w.ring_key = ? AND w.rs = ? AND w.ru = ? AND w.kind = ? AND w.hidden = 0 ' +
    `AND w.action = ?${agentClause} ` +
    'AND NOT EXISTS (' +
    '  SELECT 1 FROM world_ops r ' +
    '  WHERE r.ring_key = w.ring_key AND r.kind = w.kind AND r.entity_id = w.entity_id ' +
    '    AND r.hidden = 0 AND r.action = ? AND r.seq > w.seq' +
    ')';
  const res = await db
    .prepare(sql)
    .bind(ringKey, rs, ru, kind, createAction, removeAction)
    .all<{ cnt: number }>();
  const raw = res.results?.[0]?.cnt;
  return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
}

async function handleRegionGet(
  url: URL,
  ringKey: string,
  rs: number,
  ru: number,
  env: Env,
): Promise<Response> {
  const since = parseNonNegSafeInt(url.searchParams.get('since'), 0);
  if (since === null) return noStoreJson({ error: 'invalid since parameter' }, 400);
  const rawLimit = parseNonNegSafeInt(url.searchParams.get('limit'), DEFAULT_LIMIT);
  if (rawLimit === null) return noStoreJson({ error: 'invalid limit parameter' }, 400);
  const limit = Math.max(1, Math.min(MAX_LIMIT, rawLimit));

  const kindParam = url.searchParams.get('kind');
  let kindFilter: WorldOpKind | null = null;
  if (kindParam !== null && kindParam.trim() !== '') {
    if (!isWorldOpKind(kindParam.trim())) {
      return noStoreJson({ error: 'invalid kind parameter' }, 400);
    }
    kindFilter = kindParam.trim() as WorldOpKind;
  }

  const hideAgentsParam = (url.searchParams.get('hideAgents') ?? '').trim().toLowerCase();
  const hideAgents = hideAgentsParam === '1' || hideAgentsParam === 'true';

  const clauses = ['ring_key = ?', 'rs = ?', 'ru = ?', 'seq > ?', 'hidden = 0'];
  const binds: (string | number)[] = [ringKey, rs, ru, since];
  if (kindFilter !== null) {
    clauses.push('kind = ?');
    binds.push(kindFilter);
  }
  if (hideAgents) {
    clauses.push("author_kind != 'agent'");
  }
  // Fetch limit + 1 rows to compute `hasMore` accurately in one query.
  binds.push(limit + 1);

  const sql =
    'SELECT seq, ring_key, rs, ru, kind, action, entity_id, client_op_id, ' +
    'author_id, author_kind, sim_time_s, created_at, payload_json ' +
    `FROM world_ops WHERE ${clauses.join(' AND ')} ORDER BY seq ASC LIMIT ?`;

  const db = worldDb(env);
  const result = await db
    .prepare(sql)
    .bind(...binds)
    .all<WorldOpDbRow>();
  const rawRows = Array.isArray(result.results) ? result.results : [];
  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const ops = pageRows.map(rowToOp);
  const nextSeq = ops.length > 0 ? (ops[ops.length - 1]?.seq ?? since) : since;

  return noStoreJson({
    ringKey,
    region: { rs, ru, edgeM: WORLD_REGION_EDGE_M },
    since,
    nextSeq,
    hasMore,
    ops,
  });
}

async function handleOpsPost(
  request: Request,
  ringKey: string,
  env: Env,
  opts: WorldHandlerOptions,
  actor: WorldActor,
): Promise<Response> {
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return noStoreJson({ error: 'unsupported content type' }, 415);
  }
  let text: string;
  try {
    text = await readLimited(request, WORLD_MAX_OP_BYTES);
  } catch (e) {
    if (e instanceof TooLarge) return noStoreJson({ error: 'op body over 64 KB' }, 413);
    return noStoreJson({ error: 'invalid body' }, 400);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return noStoreJson({ error: 'body is not JSON' }, 400);
  }
  const checked = checkWorldOpInput(attributed(raw, actor));
  if (!checked.ok) return noStoreJson({ error: checked.error }, 400);
  const op = checked.value;

  const db = worldDb(env);
  // Check idempotent retry first so safe retries never burn rate-limit tokens or fail density caps.
  const existingRes = await db
    .prepare(
      'SELECT seq, ring_key, rs, ru, kind, action, entity_id, client_op_id, ' +
        'author_id, author_kind, sim_time_s, created_at, payload_json ' +
        'FROM world_ops WHERE ring_key = ? AND client_op_id = ?',
    )
    .bind(ringKey, op.clientOpId)
    .all<WorldOpDbRow>();
  const existing = existingRes.results?.[0];
  if (existing) {
    if (
      existing.kind !== op.kind ||
      existing.action !== op.action ||
      existing.entity_id !== op.entityId ||
      existing.author_id !== op.authorId
    ) {
      return noStoreJson({ error: 'clientOpId already used by a different op' }, 409);
    }
    return noStoreJson({ ok: true, duplicate: true, op: rowToOp(existing) }, 200);
  }

  const now = (opts.now ?? Date.now)();
  const ipKey = clientIpRateKey(request);
  const ipLim = opts.ipLimiter ?? opsIpLimiter;
  const limiter =
    op.authorKind === 'agent'
      ? (opts.agentLimiter ?? agentLimiter)
      : (opts.humanLimiter ?? humanLimiter);
  const rl = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(limiter, `${op.authorKind}:${op.authorId}`, now),
    ipMemory: tokenBucketQuota(ipLim, ipKey, now),
    identityBinding: {
      binding: env.RL_WORLD_WRITE_ID,
      key: `wops:id:${op.authorKind}:${op.authorId}`,
    },
    ipBinding: {
      binding: env.RL_WORLD_WRITE_IP,
      key: `wops:ip:${ipKey}`,
    },
  });
  if (!rl.allowed) {
    return noStoreJson({ error: 'rate limited' }, 429);
  }

  if (op.isCreateAction) {
    const totalCap = REGION_CAPS[op.kind].human;
    const totalActive = await countActiveEntitiesInRegion(
      db,
      ringKey,
      op.rs,
      op.ru,
      op.kind,
      false,
    );
    if (totalActive >= totalCap) {
      return noStoreJson({ error: `region ${op.kind} capacity reached (${totalCap})` }, 409);
    }
    if (op.authorKind === 'agent') {
      const agentCap = REGION_CAPS[op.kind].agent;
      const agentActive = await countActiveEntitiesInRegion(
        db,
        ringKey,
        op.rs,
        op.ru,
        op.kind,
        true,
      );
      if (agentActive >= agentCap) {
        return noStoreJson(
          { error: `region agent ${op.kind} capacity reached (${agentCap})` },
          409,
        );
      }
    }
  }

  // A new placement cannot steal an existing id. Check in the same statement as the write.
  const payloadJson = JSON.stringify(op.payload);
  const insertRes = await db
    .prepare(
      'INSERT OR IGNORE INTO world_ops ' +
        '(ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, payload_json) ' +
        `SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
         WHERE ? = COALESCE((SELECT author_id FROM world_ops
           WHERE ring_key = ? AND kind = ? AND entity_id = ? AND action = ? AND hidden = 0
           ORDER BY seq DESC LIMIT 1), ?)`,
    )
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
      op.authorId,
      ringKey,
      op.kind,
      op.entityId,
      CREATE_ACTIONS[op.kind],
      op.action === CREATE_ACTIONS[op.kind] ? op.authorId : null,
    )
    .run();

  const storedRes = await db
    .prepare(
      'SELECT seq, ring_key, rs, ru, kind, action, entity_id, client_op_id, ' +
        'author_id, author_kind, sim_time_s, created_at, payload_json ' +
        'FROM world_ops WHERE ring_key = ? AND client_op_id = ?',
    )
    .bind(ringKey, op.clientOpId)
    .all<WorldOpDbRow>();
  const stored = storedRes.results?.[0];
  if (!stored) {
    return noStoreJson({ error: 'cannot modify entity without ownership' }, 403);
  }
  const inserted = Number(insertRes.meta?.changes ?? 0) > 0;
  if (
    !inserted &&
    (stored.kind !== op.kind ||
      stored.action !== op.action ||
      stored.entity_id !== op.entityId ||
      stored.author_id !== op.authorId)
  ) {
    return noStoreJson({ error: 'clientOpId already used by a different op' }, 409);
  }
  if (inserted) {
    await notifyRegionChanged(
      env,
      ringKey,
      stored.rs,
      stored.ru,
      'ops',
      stored.seq,
      stored.author_kind,
    );
  }
  return noStoreJson({ ok: true, duplicate: !inserted, op: rowToOp(stored) }, inserted ? 201 : 200);
}

/** Routes `/_/w/:ringKey/region/:rs/:ru` (`GET`) and `/_/w/:ringKey/ops` (`POST`). */
export async function handleWorld(
  request: Request,
  env: Env,
  opts: WorldHandlerOptions = {},
): Promise<Response> {
  if (!request || !env) return noStoreJson({ error: 'invalid request' }, 400);
  const url = parseRequestUrl(request);
  if (!url) return noStoreJson({ error: 'invalid url' }, 400);
  if (!url.pathname.startsWith(WORLD_ENDPOINT_PREFIX)) {
    return noStoreJson({ error: 'not found' }, 404);
  }
  const rest = url.pathname.slice(WORLD_ENDPOINT_PREFIX.length);
  const segs = rest.split('/');
  if (segs.some((s) => s.length === 0)) {
    return noStoreJson({ error: 'not found' }, 404);
  }
  const ringKey = parseRingKey(segs[0]);
  if (!ringKey) return noStoreJson({ error: 'invalid ringKey' }, 400);

  if (segs.length === 2 && segs[1] === 'ops') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    return withWorldActor(request, env, (actor) =>
      handleOpsPost(request, ringKey, env, opts, actor),
    );
  }

  if (segs.length === 4 && segs[1] === 'region') {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    const rs = parseRegionCoord(segs[2]);
    const ru = parseRegionCoord(segs[3]);
    if (rs === null || ru === null) {
      return noStoreJson({ error: 'invalid region coordinates' }, 400);
    }
    return handleRegionGet(url, ringKey, rs, ru, env);
  }

  return noStoreJson({ error: 'not found' }, 404);
}

/**
 * 1-action moderator rollback-by-author (`docs/design/22-multiplayer.md`): soft-hides all
 * visible ops from `authorId` (globally or scoped to one `ringKey`) without destroying the
 * audit trail. Returns the count of ops hidden.
 */
export async function rollbackAuthorOps(
  db: D1Database,
  authorId: string,
  ringKey?: string,
): Promise<number> {
  const safeAuthor = parseAuthorId(authorId);
  if (!safeAuthor) throw new RangeError('rollbackAuthorOps: invalid authorId');
  const agent = /^p_[0-9a-f]{32}$/.test(safeAuthor) ? `agent:${safeAuthor}:1` : safeAuthor;
  if (ringKey !== undefined) {
    const safeRing = parseRingKey(ringKey);
    if (!safeRing) throw new RangeError('rollbackAuthorOps: invalid ringKey');
    const res = await db
      .prepare(
        'UPDATE world_ops SET hidden = 1 WHERE author_id IN (?,?) AND ring_key = ? AND hidden = 0',
      )
      .bind(safeAuthor, agent, safeRing)
      .run();
    return Number(res.meta?.changes ?? 0);
  }
  const res = await db
    .prepare('UPDATE world_ops SET hidden = 1 WHERE author_id IN (?,?) AND hidden = 0')
    .bind(safeAuthor, agent)
    .run();
  return Number(res.meta?.changes ?? 0);
}

/** Admin API handler (`POST /admin/api/world/rollback`, behind Cloudflare Access). */
export async function handleAdminWorldRollback(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return methodNotAllowed('POST');
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return noStoreJson({ error: 'unsupported content type' }, 415);
  }
  let text: string;
  try {
    text = await readLimited(request, 4096);
  } catch (e) {
    if (e instanceof TooLarge) return noStoreJson({ error: 'body too large' }, 413);
    return noStoreJson({ error: 'invalid body' }, 400);
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return noStoreJson({ error: 'body is not JSON' }, 400);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return noStoreJson({ error: 'body must be an object' }, 400);
  }
  const rec = body as Record<string, unknown>;
  const authorId = parseAuthorId(rec.authorId);
  if (!authorId) return noStoreJson({ error: 'authorId invalid' }, 400);
  let ringKey: string | undefined;
  if (rec.ringKey !== undefined) {
    const parsed = parseRingKey(rec.ringKey);
    if (!parsed) return noStoreJson({ error: 'ringKey invalid' }, 400);
    ringKey = parsed;
  }
  const hiddenCount = await rollbackAuthorOps(worldDb(env), authorId, ringKey);
  return noStoreJson({ ok: true, authorId, ...(ringKey ? { ringKey } : {}), hiddenCount });
}
