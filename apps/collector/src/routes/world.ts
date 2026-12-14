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
  diagnoseUninsertedWorldOp,
  formatServerTiming,
  getCommittedOp,
  insertWorldOpReturning,
  REGION_CAPS,
  rememberCommittedOp,
  rowToOp,
  sameOpIdentity,
  WORLD_OP_SELECT_COLS,
  type WorldOpDbRow,
  type WorldOpRecord,
  type WorldOpsOutcome,
  type WorldOpsTiming,
} from './world-ops-db.ts';
import {
  checkWorldOpInput,
  isWorldOpKind,
  parseAuthorId,
  parseRegionCoord,
  parseRingKey,
  WORLD_MAX_OP_BYTES,
  WORLD_REGION_EDGE_M,
  type WorldOpKind,
} from './world-validate.ts';

export const WORLD_ENDPOINT_PREFIX = '/_/w/';
export type { WorldOpRecord, WorldOpsOutcome, WorldOpsTiming };
export { WORLD_REGION_EDGE_M };

/** Default and upper-bound page sizes for region op-log queries. */
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
const SLOW_OPS_LOG_MS = 250;

/** Isolate-scoped rate limiters: humans get 12 burst + 0.5/s; agents get 4 burst + 0.1/s; IP bucket caps rotated authorIds. */
const humanLimiter = new RateLimiter(12, 0.5);
const agentLimiter = new RateLimiter(4, 0.1);
const opsIpLimiter = new RateLimiter(60, 2);

export interface WorldHandlerOptions {
  readonly humanLimiter?: RateLimiter;
  readonly agentLimiter?: RateLimiter;
  readonly ipLimiter?: RateLimiter;
  readonly now?: () => number;
  readonly onTiming?: (timing: WorldOpsTiming) => void;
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
    `SELECT ${WORLD_OP_SELECT_COLS} ` +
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
  authMs = 0,
): Promise<Response> {
  const reqStart = performance.now();
  let parseMs = 0;
  let rateLimitMs = 0;
  let dbMs = 0;
  let notifyMs = 0;
  let dbRoundTrips = 0;

  const finish = (status: number, outcome: WorldOpsOutcome, body: unknown): Response => {
    const totalMs = authMs + (performance.now() - reqStart);
    const timing: WorldOpsTiming = {
      status,
      outcome,
      dbRoundTrips,
      authMs,
      parseMs,
      rateLimitMs,
      dbMs,
      notifyMs,
      totalMs,
    };
    opts.onTiming?.(timing);
    if (env.ENV !== 'dev' && totalMs >= SLOW_OPS_LOG_MS) {
      console.log(
        JSON.stringify({
          arcward: 'world-ops-slow',
          status,
          outcome,
          dbRoundTrips,
          authMs: Math.round(authMs * 100) / 100,
          parseMs: Math.round(parseMs * 100) / 100,
          rateLimitMs: Math.round(rateLimitMs * 100) / 100,
          dbMs: Math.round(dbMs * 100) / 100,
          notifyMs: Math.round(notifyMs * 100) / 100,
          totalMs: Math.round(totalMs * 100) / 100,
        }),
      );
    }
    const res = noStoreJson(body, status);
    res.headers.set('Server-Timing', formatServerTiming(timing));
    return res;
  };

  const parseStart = performance.now();
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    parseMs = performance.now() - parseStart;
    return finish(415, 'invalid', { error: 'unsupported content type' });
  }
  let text: string;
  try {
    text = await readLimited(request, WORLD_MAX_OP_BYTES);
  } catch (e) {
    parseMs = performance.now() - parseStart;
    if (e instanceof TooLarge) return finish(413, 'invalid', { error: 'op body over 64 KB' });
    return finish(400, 'invalid', { error: 'invalid body' });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    parseMs = performance.now() - parseStart;
    return finish(400, 'invalid', { error: 'body is not JSON' });
  }
  const checked = checkWorldOpInput(attributed(raw, actor));
  parseMs = performance.now() - parseStart;
  if (!checked.ok) return finish(400, 'invalid', { error: checked.error });
  const op = checked.value;

  const db = worldDb(env);
  // Check isolate-local committed LRU first so safe retries skip D1 + RL tokens cleanly.
  const cached = getCommittedOp(db, ringKey, op.clientOpId);
  if (cached) {
    if (!sameOpIdentity(cached, op)) {
      return finish(409, 'conflict', { error: 'clientOpId already used by a different op' });
    }
    return finish(200, 'duplicate', { ok: true, duplicate: true, op: rowToOp(cached) });
  }

  const now = (opts.now ?? Date.now)();
  const ipKey = clientIpRateKey(request);
  const ipLim = opts.ipLimiter ?? opsIpLimiter;
  const limiter =
    op.authorKind === 'agent'
      ? (opts.agentLimiter ?? agentLimiter)
      : (opts.humanLimiter ?? humanLimiter);
  const rlStart = performance.now();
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
  rateLimitMs = performance.now() - rlStart;
  if (!rl.allowed) {
    return finish(429, 'rate_limited', { error: 'rate limited' });
  }

  // Single-statement atomic write: validates idempotency, ownership, and density caps
  // in one D1 round trip and returns the inserted row (including assigned `seq`).
  const dbStart = performance.now();
  dbRoundTrips += 1;
  const insertedRow = await insertWorldOpReturning(db, ringKey, op, now);
  if (insertedRow) {
    dbMs = performance.now() - dbStart;
    rememberCommittedOp(db, insertedRow);
    const notifyStart = performance.now();
    await notifyRegionChanged(
      env,
      ringKey,
      insertedRow.rs,
      insertedRow.ru,
      'ops',
      insertedRow.seq,
      insertedRow.author_kind,
    );
    notifyMs = performance.now() - notifyStart;
    return finish(201, 'created', { ok: true, duplicate: false, op: rowToOp(insertedRow) });
  }

  // Uncommon fallback (cross-isolate duplicate, conflict, cap reached, or ownership denied):
  // diagnose exact cause in one combined read round trip.
  dbRoundTrips += 1;
  const diag = await diagnoseUninsertedWorldOp(db, ringKey, op);
  dbMs = performance.now() - dbStart;

  if (diag && typeof diag.seq === 'number') {
    const existingRow: WorldOpDbRow = { ...diag, seq: diag.seq };
    rememberCommittedOp(db, existingRow);
    if (!sameOpIdentity(existingRow, op)) {
      return finish(409, 'conflict', { error: 'clientOpId already used by a different op' });
    }
    return finish(200, 'duplicate', { ok: true, duplicate: true, op: rowToOp(existingRow) });
  }
  const totalCap = REGION_CAPS[op.kind].human;
  const agentCap = REGION_CAPS[op.kind].agent;
  if (op.isCreateAction && diag) {
    const totalActive =
      typeof diag.total_active === 'number' && Number.isFinite(diag.total_active)
        ? diag.total_active
        : 0;
    if (totalActive >= totalCap) {
      return finish(409, 'capacity', { error: `region ${op.kind} capacity reached (${totalCap})` });
    }
    if (op.authorKind === 'agent') {
      const agentActive =
        typeof diag.agent_active === 'number' && Number.isFinite(diag.agent_active)
          ? diag.agent_active
          : 0;
      if (agentActive >= agentCap) {
        return finish(409, 'capacity', {
          error: `region agent ${op.kind} capacity reached (${agentCap})`,
        });
      }
    }
  }
  return finish(403, 'forbidden', { error: 'cannot modify entity without ownership' });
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
    const authStart = performance.now();
    return withWorldActor(request, env, (actor) =>
      handleOpsPost(request, ringKey, env, opts, actor, performance.now() - authStart),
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
