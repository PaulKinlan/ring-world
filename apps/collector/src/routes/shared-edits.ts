// Phase-3 shared-world digging & building HTTP routes (`docs/design/37-mcp-webmcp-and-shared-worlds.md`):
//   - `POST /_/w/:ringKey/edits`
//   - `GET  /_/w/:ringKey/edits/:chunkX/:chunkY/:chunkZ?since=<seq>&limit=<n>&hideAgents=1`
//   - `POST /_/w/:ringKey/edits/rollback` (ring-scoped author self-rollback)
//   - `POST /admin/api/world/rollback-edits` (behind Cloudflare Access `/admin`)
//
// Matches the exact URL paths, status codes (`201`/`200`, `400`, `403` `protected_zone` /
// `forbidden_owner`, `409` `conflict`, `413`, `415`, `429` `rate_limited`), and JSON payloads
// consumed by `apps/web/src/shared-edits/client.ts` (`?flags=shared-edits`).
import { presets, ringSpecFromName } from '@arcward/ringspec';
import type { Env } from '../env.ts';
import { json, methodNotAllowed, readLimited, TooLarge } from '../lib/body.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import {
  compactChunkSnapshot,
  HourlyEditRateLimiter,
  queryChunkEdits,
  rollbackSharedEditsByAuthor,
  submitSharedEditOp,
} from '../shared-edits/store.ts';
import {
  type ProtectedZoneAnchor,
  SHARED_EDIT_MAX_OP_BYTES,
  SHARED_EDIT_PROTECTED_ZONE_M,
} from '../shared-edits/validate.ts';
import { WORLD_ENDPOINT_PREFIX } from './world.ts';
import { parseAuthorId, parseRegionCoord, parseRingKey } from './world-validate.ts';

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;
const MAX_RING_CIRCUMFERENCE_CACHE = 32;

/** Isolate-scoped hourly edit quota bucket (`256 ops/hr` human, `128 ops/hr` agent). */
const defaultHourlyLimiter = new HourlyEditRateLimiter();

/** Isolate-scoped rate limiter for public ring-scoped rollback requests (`4 burst + 0.1/s`). */
const defaultRollbackLimiter = new RateLimiter(4, 0.1);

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

const ringCircumferenceCache = new Map<string, number>();

export interface SharedEditsHandlerOptions {
  readonly circumferenceM?: number;
  readonly protectedZones?: readonly ProtectedZoneAnchor[];
  readonly limiter?: HourlyEditRateLimiter;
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

function resolveRingCircumferenceM(ringKey: string): number {
  const cached = ringCircumferenceCache.get(ringKey);
  if (cached !== undefined) {
    ringCircumferenceCache.delete(ringKey);
    ringCircumferenceCache.set(ringKey, cached);
    return cached;
  }
  const preset = Object.hasOwn(presets, ringKey) ? presets[ringKey] : undefined;
  const { spec } = ringSpecFromName(ringKey, preset);
  const c =
    Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0 ? spec.circumferenceM : 262_144;
  if (ringCircumferenceCache.size >= MAX_RING_CIRCUMFERENCE_CACHE) {
    const oldest = ringCircumferenceCache.keys().next().value;
    if (oldest !== undefined) ringCircumferenceCache.delete(oldest);
  }
  ringCircumferenceCache.set(ringKey, c);
  return c;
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
    throw e;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'body is not JSON' }, 400);
  }

  const circumferenceM = opts.circumferenceM ?? resolveRingCircumferenceM(ringKey);
  const protectedZones = opts.protectedZones ?? DEFAULT_PROTECTED_ZONES;
  const limiter = opts.limiter ?? defaultHourlyLimiter;
  const db = worldDb(env);

  let result: Awaited<ReturnType<typeof submitSharedEditOp>>;
  try {
    result = await submitSharedEditOp(db, ringKey, raw, {
      circumferenceM,
      protectedZones,
      limiter,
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

async function handleChunkEditsGet(
  url: URL,
  ringKey: string,
  chunkX: number,
  chunkY: number,
  chunkZ: number,
  env: Env,
): Promise<Response> {
  const since = parseNonNegSafeInt(url.searchParams.get('since'), 0);
  if (since === null) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid since parameter' }, 400);
  }
  const rawLimit = parseNonNegSafeInt(url.searchParams.get('limit'), DEFAULT_LIMIT);
  if (rawLimit === null) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'invalid limit parameter' }, 400);
  }
  const limit = Math.max(1, Math.min(MAX_LIMIT, rawLimit));

  const hideAgentsParam = (url.searchParams.get('hideAgents') ?? '').trim().toLowerCase();
  const hideAgents = hideAgentsParam === '1' || hideAgentsParam === 'true';

  const chunk = { chunkX, chunkY, chunkZ };
  const result = await queryChunkEdits(worldDb(env), ringKey, chunk, {
    since,
    limit,
    hideAgents,
  });

  return noStoreJson({
    ringKey,
    chunk,
    since,
    nextSeq: result.nextSeq,
    snapshot: result.snapshot,
    ops: result.ops,
  });
}

async function handlePublicRingRollbackPost(
  request: Request,
  ringKey: string,
  env: Env,
  opts: SharedEditsHandlerOptions,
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
    text = await readLimited(request, 4096);
  } catch (e) {
    if (e instanceof TooLarge) {
      return noStoreJson({ ok: false, code: 'payload_too_large', error: 'body too large' }, 413);
    }
    throw e;
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'body is not JSON' }, 400);
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'body must be an object' }, 400);
  }

  const authorId = parseAuthorId((body as Record<string, unknown>).authorId);
  if (!authorId) {
    return noStoreJson({ ok: false, code: 'invalid_input', error: 'authorId invalid' }, 400);
  }

  const now = (opts.now ?? Date.now)();
  const limiter = opts.rollbackLimiter ?? defaultRollbackLimiter;
  if (!limiter.take(`${ringKey}:${authorId}`, now)) {
    return noStoreJson({ ok: false, code: 'rate_limited', error: 'rollback rate limited' }, 429);
  }

  const result = await rollbackSharedEditsByAuthor(worldDb(env), authorId, ringKey);
  return noStoreJson({
    ok: true,
    ringKey,
    authorId,
    hiddenCount: result.hiddenCount,
    invalidatedChunks: result.invalidatedChunks,
  });
}

/**
 * Routes Phase-3 shared-edit HTTP endpoints under `/_/w/:ringKey/edits`:
 * - `POST /_/w/:ringKey/edits`
 * - `POST /_/w/:ringKey/edits/rollback`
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
  const url = new URL(request.url);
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
    return handleEditsPost(request, ringKey, env, opts);
  }

  if (segs.length === 3 && segs[1] === 'edits' && segs[2] === 'rollback') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    return handlePublicRingRollbackPost(request, ringKey, env, opts);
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
    return handleChunkEditsGet(url, ringKey, chunkX, chunkY, chunkZ, env);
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
  let text: string;
  try {
    text = await readLimited(request, 4096);
  } catch (e) {
    if (e instanceof TooLarge) return noStoreJson({ error: 'body too large' }, 413);
    throw e;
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
