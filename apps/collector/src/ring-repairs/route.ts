// HTTP route handlers for shared ring repairs (`apps/collector/src/ring-repairs/route.ts`, #4937):
//   - `GET / HEAD /r/:ring/repairs`              -> `200` repair totals, completed `RepairSet`, notices
//   - `GET        /r/:ring/repairs/events`       -> `200` live repairProgress and repairComplete SSE
//   - `POST       /r/:ring/repairs/:fault/work`  -> `201` work accepted (`400` forged fault/bad body,
//                                                   `401`/`503` identity, `403` read-only, `409` already repaired, `429` cap/rate limit)
import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { json, methodNotAllowed, parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  HourlyQuotaLimiter,
  hourlyQuota,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import type { StreamArgs, WorkArgs } from './notices.ts';
import { parseRingRepairsPath } from './path.ts';
import { requestCatalog } from './ring.ts';
import { hashRepairIdentity, type RecordRepairWorkResult, readRingRepairs } from './store.ts';
import {
  MAX_WORK_PER_IDENTITY_PER_HOUR,
  parseFaultIdSegment,
  parseSinceSeq,
  parseWorkBody,
  RING_REPAIR_WORK_MAX_BODY_BYTES,
} from './validate.ts';

/** Isolate-scoped hourly HTTP request quotas (`120/hr` per identity, `360/hr` per IP). */
const defaultWorkIdLimiter = new HourlyQuotaLimiter(120, 60);
const defaultWorkIpLimiter = new HourlyQuotaLimiter(360, 360);

// Match presence upgrades: 60 connections in a burst, then two per second.
const eventsIpLimiter = new RateLimiter(60, 2);

function canWork(grants: string | undefined, identityHash: string): boolean {
  if (!grants) return false;
  try {
    const roles: unknown = JSON.parse(grants);
    if (!roles || typeof roles !== 'object' || !Object.hasOwn(roles, identityHash)) return false;
    const role = (roles as Record<string, unknown>)[identityHash];
    return role === 'owner' || role === 'collaborator';
  } catch {
    return false;
  }
}

function coordinator(env: Env, ringKey: string) {
  const ns = env.RING_REPAIRS_DO;
  return ns?.get(ns.idFromName(ringKey));
}

export interface RingRepairsHandlerOptions {
  readonly now?: () => number;
  readonly capPerHour?: number;
  readonly workIdLimiter?: HourlyQuotaLimiter;
  readonly workIpLimiter?: HourlyQuotaLimiter;
}

function repairsDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

function noStoreJson(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

async function handleRepairsGet(
  request: Request,
  rawRing: string,
  parsedUrl: URL,
  env: Env,
): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return methodNotAllowed('GET, HEAD');
  }
  const catalog = requestCatalog(rawRing, parsedUrl, request);
  if (!catalog) {
    return noStoreJson({ ok: false, code: 'invalid_ring', error: 'invalid ring address' }, 400);
  }
  const sinceSeq = parseSinceSeq(parsedUrl.searchParams.get('sinceSeq'));
  if (sinceSeq === null) {
    return noStoreJson(
      { ok: false, code: 'invalid_cursor', error: 'sinceSeq must be a non-negative integer' },
      400,
    );
  }

  const doc = await readRingRepairs(repairsDb(env), catalog, sinceSeq);
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  if (request.method === 'HEAD') {
    return new Response(null, { status: 200, headers });
  }
  return new Response(JSON.stringify(doc), { status: 200, headers });
}

async function handleRepairsEvents(
  request: Request,
  rawRing: string,
  parsedUrl: URL,
  env: Env,
): Promise<Response> {
  if (request.method !== 'GET') {
    return methodNotAllowed('GET');
  }
  const key = `repair-events:${clientIpRateKey(request)}`;
  const verdict = await checkDualRateLimit({
    ipMemory: tokenBucketQuota(eventsIpLimiter, key, Date.now()),
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key },
  });
  if (!verdict.allowed) return noStoreJson({ ok: false, code: 'rate_limited' }, 429);
  const catalog = requestCatalog(rawRing, parsedUrl, request);
  if (!catalog) {
    return noStoreJson({ ok: false, code: 'invalid_ring', error: 'invalid ring address' }, 400);
  }
  const rawSince = parsedUrl.searchParams.get('sinceSeq') ?? request.headers.get('Last-Event-ID');
  const sinceSeq = parseSinceSeq(rawSince);
  if (sinceSeq === null) {
    return noStoreJson(
      { ok: false, code: 'invalid_cursor', error: 'sinceSeq must be a non-negative integer' },
      400,
    );
  }

  const stub = coordinator(env, catalog.ringKey);
  if (!stub) return noStoreJson({ ok: false, code: 'repairs_unavailable' }, 503);
  const { name, ringKey, faults, spec } = catalog;
  const args: StreamArgs = {
    catalog: {
      name,
      ringKey,
      faults,
      spec: { condition: spec.condition, light: { kind: spec.light.kind } },
    },
    since: sinceSeq,
    once: parsedUrl.searchParams.get('once') === '1',
  };
  return stub.fetch('https://repairs.internal/events', {
    method: 'POST',
    body: JSON.stringify(args),
    signal: request.signal,
  });
}

async function handleRepairWorkPost(
  request: Request,
  rawRing: string,
  rawFault: string,
  parsedUrl: URL,
  env: Env,
  opts?: RingRepairsHandlerOptions,
): Promise<Response> {
  if (request.method !== 'POST') {
    return methodNotAllowed('POST');
  }

  // 1. Resolve ring & verify fault id exists on that ring BEFORE touching D1.
  const catalog = requestCatalog(rawRing, parsedUrl, request);
  if (!catalog) {
    return noStoreJson({ ok: false, code: 'invalid_ring', error: 'invalid ring address' }, 400);
  }
  const faultId = parseFaultIdSegment(rawFault);
  if (!faultId) {
    return noStoreJson(
      { ok: false, code: 'unknown_fault', error: 'malformed or unknown fault id' },
      400,
    );
  }
  const fault = catalog.faultById.get(faultId);
  if (!fault) {
    return noStoreJson(
      { ok: false, code: 'unknown_fault', error: `fault "${faultId}" does not exist on this ring` },
      400,
    );
  }

  // 2. Strict JSON content-type & closed body validation.
  const ct = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return noStoreJson(
      { ok: false, code: 'unsupported_media_type', error: 'Content-Type must be application/json' },
      415,
    );
  }
  let rawBody: string;
  try {
    rawBody = await readLimited(request, RING_REPAIR_WORK_MAX_BODY_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) {
      return noStoreJson(
        { ok: false, code: 'payload_too_large', error: 'work payload exceeds size limit' },
        413,
      );
    }
    return noStoreJson({ ok: false, code: 'invalid_body', error: 'unable to read body' }, 400);
  }
  // The named v2 alias must not bypass canonical step checks.
  const stepped = parsedUrl.pathname.startsWith('/_/w/') || catalog.spec.terrainVersion === 2;
  const parsedBody = parseWorkBody(rawBody, stepped ? { catalog, fault } : null);
  if (!parsedBody.ok) {
    return noStoreJson(
      { ok: false, code: parsedBody.code, error: parsedBody.error },
      parsedBody.code === 'outside_site' ? 422 : 400,
    );
  }

  // 3. Server-issued HMAC identity cookie (#4859; fails closed 503 outside dev without secret, 401 on tamper).
  const identity = await resolveServerIdentity(request, env);
  if (!identity.ok) {
    return noStoreJson({ ok: false, code: identity.code, error: identity.error }, identity.status);
  }

  // 4. Threat Model 40 Rule S2 dual per-identity + per-IP rate limiting BEFORE any D1 write.
  const nowMs = opts?.now ? opts.now() : Date.now();
  const ipKey = clientIpRateKey(request);
  const rateVerdict = await checkDualRateLimit({
    identityMemory: hourlyQuota(
      opts?.workIdLimiter ?? defaultWorkIdLimiter,
      identity.playerId,
      'human',
      nowMs,
    ),
    ipMemory: hourlyQuota(opts?.workIpLimiter ?? defaultWorkIpLimiter, ipKey, 'human', nowMs),
    identityBinding: {
      binding: env.RL_WORLD_WRITE_ID,
      key: `ring-repairs:id:${identity.playerId}`,
    },
    ipBinding: {
      binding: env.RL_WORLD_WRITE_IP,
      key: `ring-repairs:ip:${ipKey}`,
    },
  });
  if (!rateVerdict.allowed) {
    // Never mint/attach Set-Cookie on 429 rejections.
    const res = noStoreJson(
      {
        ok: false,
        code: 'rate_limited',
        error: 'too many repair requests',
      },
      429,
    );
    res.headers.set('Retry-After', '60');
    return res;
  }

  // A freshly minted anonymous identity is never a grant. Never return its cookie.
  const identityHash = await hashRepairIdentity(catalog.ringKey, identity.playerId);
  if (identity.setCookie || !canWork(env.RING_REPAIR_GRANTS, identityHash)) {
    return noStoreJson({ ok: false, code: 'read_only', error: 'repair membership required' }, 403);
  }
  const stub = coordinator(env, catalog.ringKey);
  if (!stub) return noStoreJson({ ok: false, code: 'repairs_unavailable' }, 503);
  const args: WorkArgs = [
    catalog.ringKey,
    fault,
    identityHash,
    parsedBody.amount,
    nowMs,
    opts?.capPerHour ?? MAX_WORK_PER_IDENTITY_PER_HOUR,
    parsedBody.clientOpId,
    parsedBody.expectedWork,
  ];
  const reply = await stub.fetch('https://repairs.internal/work', {
    method: 'POST',
    body: JSON.stringify(args),
  });
  if (!reply.ok) return noStoreJson({ ok: false, code: 'repairs_unavailable' }, 503);
  const result = (await reply.json()) as RecordRepairWorkResult;

  if (!result.ok) {
    const res = noStoreJson(result, result.status);
    if (result.retryAfterS !== undefined) {
      res.headers.set('Retry-After', String(result.retryAfterS));
    }
    return res;
  }

  return noStoreJson(result, result.workAdded === 0 ? 200 : 201);
}

/** Main entry point lazily loaded from `router.ts` for `/r/:ring/repairs*` paths. */
export async function handleRingRepairs(
  request: Request,
  env: Env,
  opts?: RingRepairsHandlerOptions,
): Promise<Response> {
  const parsedUrl = parseRequestUrl(request);
  if (!parsedUrl) {
    return noStoreJson({ ok: false, code: 'invalid_url', error: 'invalid url' }, 400);
  }
  const routeMatch = parseRingRepairsPath(parsedUrl.pathname);
  if (!routeMatch) {
    return noStoreJson({ ok: false, code: 'not_found', error: 'not found' }, 404);
  }

  switch (routeMatch.kind) {
    case 'status':
      return handleRepairsGet(request, routeMatch.rawRing, parsedUrl, env);
    case 'events':
      return handleRepairsEvents(request, routeMatch.rawRing, parsedUrl, env);
    case 'work':
      return handleRepairWorkPost(
        request,
        routeMatch.rawRing,
        routeMatch.rawFault,
        parsedUrl,
        env,
        opts,
      );
  }
}
