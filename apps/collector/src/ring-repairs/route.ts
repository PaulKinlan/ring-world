// HTTP route handlers for shared ring repairs (`apps/collector/src/ring-repairs/route.ts`, #4937):
//   - `GET / HEAD /r/:ring/repairs`              -> `200` repair totals, completed `RepairSet`, notices
//   - `GET        /r/:ring/repairs/events`       -> `200` `text/event-stream` live `repairComplete` notices
//   - `POST       /r/:ring/repairs/:fault/work`  -> `201` work accepted (`400` forged fault/bad body,
//                                                   `401`/`503` identity, `409` already repaired, `429` cap/rate limit)
import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { json, methodNotAllowed, parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  HourlyQuotaLimiter,
  hourlyQuota,
} from '../lib/rate-limit.ts';
import {
  formatSseFrame,
  publishRepairNotice,
  type RingRepairCompletionNotice,
  subscribeRepairNotices,
} from './notices.ts';
import { parseRingRepairsPath } from './path.ts';
import { requestCatalog } from './ring.ts';
import {
  hashRepairIdentity,
  readRepairNoticesSince,
  readRingRepairs,
  recordRingRepairWork,
} from './store.ts';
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

const sseEncoder = new TextEncoder();

export interface RingRepairsHandlerOptions {
  readonly now?: () => number;
  readonly capPerHour?: number;
  readonly workIdLimiter?: HourlyQuotaLimiter;
  readonly workIpLimiter?: HourlyQuotaLimiter;
}

function repairsDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

function noStoreJson(body: unknown, status = 200, setCookie: string | null = null): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  if (setCookie) res.headers.append('Set-Cookie', setCookie);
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

  const closeAfterSnapshot = parsedUrl.searchParams.get('once') === '1';

  // Subscribe BEFORE the D1 read so a completion that lands during the read round-trip is
  // buffered rather than lost; buffered notices already covered by the snapshot are skipped.
  let unsubscribe: (() => void) | null = null;
  let liveSink: ((notice: RingRepairCompletionNotice) => void) | null = null;
  const pending: RingRepairCompletionNotice[] = [];
  if (!closeAfterSnapshot) {
    unsubscribe = subscribeRepairNotices(catalog.ringKey, (notice) => {
      if (liveSink) liveSink(notice);
      else if (pending.length < 64) pending.push(notice);
    });
  }

  let initial: Awaited<ReturnType<typeof readRepairNoticesSince>>;
  try {
    initial = await readRepairNoticesSince(repairsDb(env), catalog.ringKey, sinceSeq);
  } catch (err) {
    if (unsubscribe) unsubscribe();
    throw err;
  }

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const enqueue = (frame: string): void => {
        try {
          controller.enqueue(sseEncoder.encode(frame));
        } catch {
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
        }
      };

      // Initial snapshot + any notices missed since `sinceSeq`.
      enqueue(
        formatSseFrame(
          'snapshot',
          {
            ringKey: catalog.ringKey,
            repaired: initial.repaired,
            latestSeq: initial.latestSeq,
          },
          initial.latestSeq,
        ),
      );
      for (let i = 0; i < initial.notices.length; i++) {
        const notice = initial.notices[i];
        if (notice) enqueue(formatSseFrame('repairComplete', notice, notice.seq));
      }

      if (closeAfterSnapshot || request.signal.aborted) {
        if (unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        controller.close();
        return;
      }

      // Flush notices buffered during the D1 read (skipping any the snapshot already covered),
      // then switch to direct live delivery. Concurrent completions in one isolate may publish
      // slightly out of `seq` order, so de-duplicate by exact `seq` rather than a high-water mark.
      const snapshotSeq = initial.latestSeq;
      const delivered = new Set<number>();
      for (let i = 0; i < initial.notices.length; i++) {
        const notice = initial.notices[i];
        if (notice) delivered.add(notice.seq);
      }
      const deliver = (notice: RingRepairCompletionNotice): void => {
        if (notice.seq <= snapshotSeq || delivered.has(notice.seq)) return;
        delivered.add(notice.seq);
        enqueue(formatSseFrame('repairComplete', notice, notice.seq));
      };
      for (let i = 0; i < pending.length; i++) {
        const notice = pending[i];
        if (notice) deliver(notice);
      }
      pending.length = 0;
      liveSink = deliver;

      request.signal.addEventListener(
        'abort',
        () => {
          if (unsubscribe) {
            unsubscribe();
            unsubscribe = null;
          }
          try {
            controller.close();
          } catch {
            // Stream already closed.
          }
        },
        { once: true },
      );
    },
    cancel() {
      if (unsubscribe) {
        unsubscribe();
        unsubscribe = null;
      }
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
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

  // 5. Persist work atomically in D1, enforce per-identity hourly work cap, and broadcast notice ONCE.
  const identityHash = await hashRepairIdentity(catalog.ringKey, identity.playerId);
  const result = await recordRingRepairWork(
    repairsDb(env),
    catalog.ringKey,
    fault,
    identityHash,
    parsedBody.amount,
    nowMs,
    opts?.capPerHour ?? MAX_WORK_PER_IDENTITY_PER_HOUR,
    parsedBody.clientOpId,
    parsedBody.expectedWork,
  );

  if (!result.ok) {
    const res = noStoreJson(
      result,
      result.status,
      result.status === 429 ? null : identity.setCookie,
    );
    if (result.retryAfterS !== undefined) {
      res.headers.set('Retry-After', String(result.retryAfterS));
    }
    return res;
  }

  if (result.justCompleted && result.notice) {
    publishRepairNotice(result.notice);
  }

  return noStoreJson(result, result.workAdded === 0 ? 200 : 201, identity.setCookie);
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
