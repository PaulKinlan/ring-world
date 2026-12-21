// Phase-3 shared-world digging & building HTTP routes (`docs/design/37-mcp-webmcp-and-shared-worlds.md`):
//   - `POST /_/w/:ringKey/edits`
//   - `GET  /_/w/:ringKey/edits/:chunkX/:chunkY/:chunkZ?since=<seq>&limit=<n>&hideAgents=1`
//   - `GET  /_/w/:ringKey/edits/region/:rs/:ru?since=<seq>&limit=<n>&hideAgents=1`
//   - `POST /_/w/:ringKey/edits/rollback` -> `403 forbidden` (rollback is strictly gated behind `/admin/api/world/rollback-edits`)
//   - `POST /admin/api/world/rollback-edits` (behind Cloudflare Access `/admin`)
//
// Matches the exact URL paths, status codes (`201`/`200`, `400`, `403` `protected_zone` /
// `forbidden_owner` / `forbidden`, `409` `conflict`, `413`, `415`, `429` `rate_limited`), and JSON payloads
// consumed by `apps/web/src/shared-edits/client.ts` (`?flags=shared-edits`).

import { IDENTITY_COOKIE_NAME, resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { attributed, viewer, type WorldActor, withWorldActor } from '../identity/world.ts';
import { json, methodNotAllowed, parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import { clientIpRateKey, type RateLimiter } from '../lib/rate-limit.ts';
import { notifyRegionChanged } from '../lib/region-notify.ts';
import { resolveRingCircumference } from '../lib/ring-circumference.ts';
import {
  compactChunkSnapshot,
  HourlyEditRateLimiter,
  queryChunkEdits,
  rollbackSharedEditsByAuthor,
  type SharedEditOpRecord,
  submitSharedEditOp,
} from '../shared-edits/store.ts';
import {
  type ProtectedZoneAnchor,
  SHARED_EDIT_CHUNK_EDGE_M,
  SHARED_EDIT_MAX_OP_BYTES,
  SHARED_EDIT_PROTECTED_ZONE_M,
  type SharedEditAction,
  type SharedEditChunkCoord,
  type SharedEditKind,
} from '../shared-edits/validate.ts';
import { WORLD_ENDPOINT_PREFIX } from './world.ts';
import {
  parseAuthorId,
  parseRegionCoord,
  parseRingKey,
  WORLD_REGION_EDGE_M,
  type WorldAuthorKind,
} from './world-validate.ts';

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;
const IDENTITY_COOKIE_PRESENT_RE = new RegExp(`(?:^|;\\s*)${IDENTITY_COOKIE_NAME}=`);

/** Isolate-scoped hourly edit quota bucket (`256 ops/hr` human, `128 ops/hr` agent) + IP cap (`1024/hr`). */
const defaultHourlyLimiter = new HourlyEditRateLimiter();
const defaultIpHourlyLimiter = new HourlyEditRateLimiter(1024, 1024);

/** Default 35 m protected spawn anchor at ring origin `(ts0: 0, s: 0, u: 0)`. */
export const DEFAULT_SPAWN_PROTECTED_ZONE: ProtectedZoneAnchor = Object.freeze({
  id: 'spawn-origin',
  kind: 'spawn',
  pos: Object.freeze({ ts0: 0, s: 0, u: 0, h: 0 }),
  radiusM: SHARED_EDIT_PROTECTED_ZONE_M,
});

const DEFAULT_PROTECTED_ZONES: readonly ProtectedZoneAnchor[] = Object.freeze([
  DEFAULT_SPAWN_PROTECTED_ZONE,
]);

export interface SharedEditsHandlerOptions {
  readonly circumferenceM?: number;
  readonly protectedZones?: readonly ProtectedZoneAnchor[];
  readonly limiter?: HourlyEditRateLimiter;
  readonly ipLimiter?: HourlyEditRateLimiter;
  readonly rollbackLimiter?: RateLimiter;
  readonly compactionThreshold?: number;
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
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/** True when `pathname` targets `/_/w/:ringKey/edits` or a subpath beneath it. */
export function isSharedEditsPath(pathname: string): boolean {
  if (typeof pathname !== 'string' || !pathname.startsWith(WORLD_ENDPOINT_PREFIX)) {
    return false;
  }
  const rest = pathname.slice(WORLD_ENDPOINT_PREFIX.length);
  const segs = rest.split('/');
  return segs.length >= 2 && segs[0] !== '' && segs[1] === 'edits';
}

function isUniqueConstraintError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /UNIQUE constraint failed/i.test(msg);
}

async function handleEditsPost(
  request: Request,
  ringKey: string,
  env: Env,
  opts: SharedEditsHandlerOptions,
  actor: WorldActor,
): Promise<Response> {
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return noStoreJson(
      { ok: false, code: 'unsupported_media_type', error: 'unsupported content type' },
      415,
    );
  }

  let text: string;
  try {
    text = await readLimited(request, SHARED_EDIT_MAX_OP_BYTES);
  } catch (e) {
    if (e instanceof TooLarge) {
      return noStoreJson(
        { ok: false, code: 'payload_too_large', error: 'edit op body over 16 KB' },
        413,
      );
    }
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid body' }, 400);
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'body is not JSON' }, 400);
  }

  let circumferenceM: number;
  if (opts.circumferenceM !== undefined) {
    circumferenceM = opts.circumferenceM;
  } else {
    const ring = resolveRingCircumference(ringKey, request);
    if (!ring.ok) {
      return noStoreJson(
        {
          ok: false,
          code: ring.code,
          error:
            ring.code === 'ring_spec_required'
              ? 'writes to a canonical ring key need the x-arcward-ring-spec header'
              : 'x-arcward-ring-spec does not hash to this ring key',
        },
        400,
      );
    }
    circumferenceM = ring.circumferenceM;
  }
  const protectedZones = opts.protectedZones ?? DEFAULT_PROTECTED_ZONES;
  const limiter = opts.limiter ?? defaultHourlyLimiter;
  const ipLimiter = opts.ipLimiter ?? defaultIpHourlyLimiter;
  const db = worldDb(env);

  let result: Awaited<ReturnType<typeof submitSharedEditOp>>;
  try {
    result = await submitSharedEditOp(db, ringKey, attributed(raw, actor), {
      circumferenceM,
      protectedZones,
      limiter,
      ipLimiter,
      identityBinding: env.RL_WORLD_WRITE_ID,
      ipBinding: env.RL_WORLD_WRITE_IP,
      ipKey: clientIpRateKey(request),
      ...(opts.compactionThreshold !== undefined
        ? { compactionThreshold: opts.compactionThreshold }
        : {}),
      ...(opts.now ? { now: opts.now } : {}),
    });
  } catch (err) {
    if (isUniqueConstraintError(err)) {
      return noStoreJson(
        { ok: false, code: 'conflict', error: 'concurrent clientOpId conflict' },
        409,
      );
    }
    throw err;
  }

  if (!result.ok) {
    return noStoreJson({ ok: false, code: result.code, error: result.error }, result.status);
  }

  if (!result.duplicate) {
    const { rs, ru, authorKind, chunk } = result.op;
    await notifyRegionChanged(env, ringKey, rs, ru, 'edits', result.seq, authorKind, chunk);
  }
  let snapshotHash: string | undefined;
  if (result.needsCompaction && !result.duplicate) {
    const snap = await compactChunkSnapshot(
      db,
      ringKey,
      result.op.chunk,
      opts.now ? { now: opts.now } : {},
    );
    if (snap) snapshotHash = snap.snapshotHash;
  }

  return noStoreJson(
    {
      ok: true,
      duplicate: result.duplicate,
      seq: result.seq,
      chunkOpCount: result.chunkOpCount,
      needsCompaction: result.needsCompaction,
      ...(snapshotHash !== undefined ? { compacted: true, snapshotHash } : {}),
      op: result.op,
    },
    result.duplicate ? 200 : 201,
  );
}

/**
 * Resolves the verified same-origin viewer `playerId` from an existing signed `arcward_id`
 * cookie on chunk reads. Never mints a cookie on GET, never accepts query parameters, and
 * never exposes cookie signatures.
 */
async function resolveChunkViewerAuthorId(request: Request, env: Env): Promise<string | null> {
  const cookie = request.headers.get('Cookie');
  if (!cookie || !IDENTITY_COOKIE_PRESENT_RE.test(cookie)) return null;
  const owner = await resolveServerIdentity(request, env);
  return owner.ok && !owner.setCookie ? owner.playerId : null;
}

interface RegionEditDbRow {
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

function decodePayloadObj(raw: string): Record<string, unknown> {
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

function rowToRegionEditRecord(row: RegionEditDbRow): SharedEditOpRecord {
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
    payload: decodePayloadObj(row.payload_json),
  };
}

function parseEditsReadQuery(
  url: URL,
):
  | { ok: true; since: number; limit: number; hideAgents: boolean }
  | { ok: false; error: Response } {
  const since = parseNonNegSafeInt(url.searchParams.get('since'), 0);
  if (since === null) {
    return {
      ok: false,
      error: noStoreJson(
        { ok: false, code: 'invalid_input', error: 'invalid since parameter' },
        400,
      ),
    };
  }
  const rawLimit = parseNonNegSafeInt(url.searchParams.get('limit'), DEFAULT_LIMIT);
  if (rawLimit === null) {
    return {
      ok: false,
      error: noStoreJson(
        { ok: false, code: 'invalid_input', error: 'invalid limit parameter' },
        400,
      ),
    };
  }
  const limit = Math.max(1, Math.min(MAX_LIMIT, rawLimit));
  const hideAgentsParam = (url.searchParams.get('hideAgents') ?? '').trim().toLowerCase();
  const hideAgents = hideAgentsParam === '1' || hideAgentsParam === 'true';
  return { ok: true, since, limit, hideAgents };
}

async function queryRegionEditDeltas(
  db: D1Database,
  ringKey: string,
  rs: number,
  ru: number,
  since: number,
  limit: number,
  hideAgents: boolean,
): Promise<{
  readonly ops: readonly SharedEditOpRecord[];
  readonly chunks: readonly SharedEditChunkCoord[];
  readonly nextSeq: number;
  readonly hasMore: boolean;
}> {
  const sql = hideAgents
    ? `SELECT seq, ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
              entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, payload_json
       FROM shared_edit_ops
       WHERE ring_key = ?1 AND rs = ?2 AND ru = ?3
         AND hidden = 0 AND author_kind != 'agent' AND seq > ?4
       ORDER BY seq ASC LIMIT ?5`
    : `SELECT seq, ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action,
              entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, payload_json
       FROM shared_edit_ops
       WHERE ring_key = ?1 AND rs = ?2 AND ru = ?3
         AND hidden = 0 AND seq > ?4
       ORDER BY seq ASC LIMIT ?5`;
  // Fetch limit + 1 rows to compute `hasMore` accurately in one query.
  const res = await db
    .prepare(sql)
    .bind(ringKey, rs, ru, since, limit + 1)
    .all<RegionEditDbRow>();
  const rawRows = Array.isArray(res.results) ? res.results : [];
  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const ops = pageRows.map(rowToRegionEditRecord);
  const chunkMap = new Map<string, SharedEditChunkCoord>();
  for (const op of ops) {
    const key = `${op.chunk.chunkX},${op.chunk.chunkY},${op.chunk.chunkZ}`;
    if (!chunkMap.has(key)) chunkMap.set(key, op.chunk);
  }
  const nextSeq = ops.length > 0 ? (ops[ops.length - 1]?.seq ?? since) : since;
  return { ops, chunks: [...chunkMap.values()], nextSeq, hasMore };
}

async function handleChunkEditsGet(
  request: Request,
  url: URL,
  ringKey: string,
  chunkX: number,
  chunkY: number,
  chunkZ: number,
  env: Env,
): Promise<Response> {
  const query = parseEditsReadQuery(url);
  if (!query.ok) return query.error;
  const { since, limit, hideAgents } = query;

  const chunk = { chunkX, chunkY, chunkZ };
  const [result, viewerAuthorId] = await Promise.all([
    queryChunkEdits(worldDb(env), ringKey, chunk, {
      since,
      limit,
      hideAgents,
    }),
    resolveChunkViewerAuthorId(request, env),
  ]);

  const res = noStoreJson({
    ringKey,
    chunk,
    since,
    nextSeq: result.nextSeq,
    snapshot: result.snapshot,
    ops: result.ops,
    viewerAuthorId,
  });
  res.headers.set('Vary', 'Cookie');
  return res;
}

async function handleRegionEditsGet(
  request: Request,
  url: URL,
  ringKey: string,
  rs: number,
  ru: number,
  env: Env,
): Promise<Response> {
  const query = parseEditsReadQuery(url);
  if (!query.ok) return query.error;
  const { since, limit, hideAgents } = query;

  const [result, viewerAuthorId] = await Promise.all([
    queryRegionEditDeltas(worldDb(env), ringKey, rs, ru, since, limit, hideAgents),
    resolveChunkViewerAuthorId(request, env),
  ]);

  const res = noStoreJson({
    ringKey,
    region: { rs, ru, edgeM: WORLD_REGION_EDGE_M, chunkEdgeM: SHARED_EDIT_CHUNK_EDGE_M },
    since,
    nextSeq: result.nextSeq,
    hasMore: result.hasMore,
    chunks: result.chunks,
    ops: result.ops,
    viewerAuthorId,
  });
  res.headers.set('Vary', 'Cookie');
  return res;
}

/**
 * Routes Phase-3 shared-edit HTTP endpoints under `/_/w/:ringKey/edits`:
 * - `POST /_/w/:ringKey/edits`
 * - `POST /_/w/:ringKey/edits/rollback` (blocked with `403 forbidden`; requires `/admin`)
 * - `GET  /_/w/:ringKey/edits/region/:rs/:ru`
 * - `GET  /_/w/:ringKey/edits/:chunkX/:chunkY/:chunkZ`
 */
export async function handleSharedEdits(
  request: Request,
  env: Env,
  opts: SharedEditsHandlerOptions = {},
): Promise<Response> {
  if (!request || !env) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid request' }, 400);
  }
  const url = parseRequestUrl(request);
  if (!url) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid url' }, 400);
  }
  if (!url.pathname.startsWith(WORLD_ENDPOINT_PREFIX)) {
    return noStoreJson({ ok: false, error: 'not found' }, 404);
  }
  const rest = url.pathname.slice(WORLD_ENDPOINT_PREFIX.length);
  const segs = rest.split('/');
  if (segs.some((s) => s.length === 0)) {
    return noStoreJson({ ok: false, error: 'not found' }, 404);
  }
  const ringKey = parseRingKey(segs[0]);
  if (!ringKey) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid ringKey' }, 400);
  }

  if (segs.length === 2 && segs[1] === 'edits') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    return withWorldActor(request, env, (actor) =>
      handleEditsPost(request, ringKey, env, opts, actor),
    );
  }

  if (segs.length === 3 && segs[1] === 'edits' && segs[2] === 'claims') {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    const actor = await viewer(request, env);
    if (!actor) return noStoreJson({ ok: false, code: 'identity_required' }, 401);
    const owner = actor.startsWith('agent:') ? actor.split(':')[1] : actor;
    // Never disclose other players' ids or ACLs. Do not return a partial allow map.
    const { results: denied } = await worldDb(env)
      .prepare(`SELECT ts0, s, u, half_m AS halfM FROM land_claims
        WHERE ring_key = ?1 AND expires_ms > ?2 AND owner_id != ?3
          AND NOT EXISTS (SELECT 1 FROM json_each(editors) WHERE value = ?3)
        LIMIT 1025`)
      .bind(ringKey, (opts.now ?? Date.now)(), owner)
      .all();
    if (denied.length > 1024) return noStoreJson({ ok: false, code: 'too_many_claims' }, 503);
    return noStoreJson({ ringKey, owner, denied });
  }

  if (segs.length === 3 && segs[1] === 'edits' && segs[2] === 'rollback') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    // Unauthenticated callers have no identity/ownership credential (#2584): never allow
    // anonymous mass-rollback on public routes; rollback is strictly admin-only.
    return noStoreJson(
      {
        ok: false,
        code: 'forbidden',
        error: 'public rollback disabled; use Cloudflare Access /admin/api/world/rollback-edits',
      },
      403,
    );
  }

  if (segs.length === 5 && segs[1] === 'edits' && segs[2] === 'region') {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    const rs = parseRegionCoord(segs[3]);
    const ru = parseRegionCoord(segs[4]);
    if (rs === null || ru === null) {
      return noStoreJson(
        { ok: false, code: 'invalid_input', error: 'invalid region coordinates' },
        400,
      );
    }
    return handleRegionEditsGet(request, url, ringKey, rs, ru, env);
  }

  if (segs.length === 5 && segs[1] === 'edits') {
    if (request.method !== 'GET') return methodNotAllowed('GET');
    const chunkX = parseRegionCoord(segs[2]);
    const chunkY = parseRegionCoord(segs[3]);
    const chunkZ = parseRegionCoord(segs[4]);
    if (chunkX === null || chunkY === null || chunkZ === null) {
      return noStoreJson(
        { ok: false, code: 'invalid_input', error: 'invalid chunk coordinates' },
        400,
      );
    }
    return handleChunkEditsGet(request, url, ringKey, chunkX, chunkY, chunkZ, env);
  }

  return noStoreJson({ ok: false, error: 'not found' }, 404);
}

/**
 * Admin API handler (`POST /admin/api/world/rollback-edits`, behind Cloudflare Access `/admin`).
 * Soft-hides all Phase-3 shared edits authored by `authorId` (optionally scoped to `ringKey`)
 * and invalidates every affected compacted chunk snapshot.
 */
export async function handleAdminSharedEditsRollback(
  request: Request,
  env: Env,
): Promise<Response> {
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
  const result = await rollbackSharedEditsByAuthor(worldDb(env), authorId, ringKey);
  return noStoreJson({
    ok: true,
    authorId,
    ...(ringKey ? { ringKey } : {}),
    hiddenCount: result.hiddenCount,
    invalidatedChunks: result.invalidatedChunks,
  });
}
