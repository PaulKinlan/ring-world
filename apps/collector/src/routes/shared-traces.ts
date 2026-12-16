// Shared-world expedition trace routes (#5986):
//   - `POST   /_/w/:ringKey/traces`                   publish (author session; dual rate limit)
//   - `GET    /_/w/:ringKey/traces/:rs/:ru`           full moderation-filtered region snapshot
//   - `DELETE /_/w/:ringKey/traces/:traceId`          author removal (dual rate limit)
//   - `POST   /_/w/:ringKey/traces/:traceId/report`   report; hidden for the reporter at once and
//                                                     for everyone at 3 distinct reporter networks
import { presets, ringSpecFromName } from '@arcward/ringspec';
import type { Env } from '../env.ts';
import { attributed, viewer, type WorldActor, withWorldActor } from '../identity/world.ts';
import { json, methodNotAllowed, parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  HourlyQuotaLimiter,
  hourlyQuota,
} from '../lib/rate-limit.ts';
import { reportNetworkHash } from '../lib/report-network.ts';
import {
  publishTrace,
  queryRegionTraces,
  removeTrace,
  reportTrace,
} from '../shared-traces/store.ts';
import {
  checkTraceInput,
  parseReportReason,
  parseTraceId,
  TRACE_MAX_BODY_BYTES,
} from '../shared-traces/validate.ts';
import { WORLD_ENDPOINT_PREFIX } from './world.ts';
import { parseRegionCoord, parseRingKey } from './world-validate.ts';

/** Hourly write quotas: publishes and removals (`6/hr` human, `2/hr` agent), reports (`24/hr`). */
const defaultWriteLimiter = new HourlyQuotaLimiter(6, 2, 10_000);
const defaultWriteIpLimiter = new HourlyQuotaLimiter(24, 24, 10_000);
const defaultReportLimiter = new HourlyQuotaLimiter(24, 8, 10_000);
const defaultReportIpLimiter = new HourlyQuotaLimiter(48, 48, 10_000);
const MAX_CIRCUMFERENCE_CACHE = 32;
const circumferenceCache = new Map<string, number>();

interface SharedTracesHandlerOptions {
  readonly circumferenceM?: number;
  readonly writeLimiter?: HourlyQuotaLimiter;
  readonly writeIpLimiter?: HourlyQuotaLimiter;
  readonly reportLimiter?: HourlyQuotaLimiter;
  readonly reportIpLimiter?: HourlyQuotaLimiter;
  readonly now?: () => number;
}

function worldDb(env: Env): D1Database {
  return env.WORLD_DB ?? env.OBS_DB;
}

function noStore(body: unknown, status = 200): Response {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

function circumferenceFor(ringKey: string): number {
  const hit = circumferenceCache.get(ringKey);
  if (hit !== undefined) return hit;
  const preset = Object.hasOwn(presets, ringKey) ? presets[ringKey] : undefined;
  const c = ringSpecFromName(ringKey, preset).spec.circumferenceM;
  const value = Number.isFinite(c) && c > 0 ? c : 262_144;
  if (circumferenceCache.size >= MAX_CIRCUMFERENCE_CACHE) {
    const oldest = circumferenceCache.keys().next().value;
    if (oldest !== undefined) circumferenceCache.delete(oldest);
  }
  circumferenceCache.set(ringKey, value);
  return value;
}

/** True when `pathname` targets `/_/w/:ringKey/traces` or a subpath beneath it. */
export function isSharedTracesPath(pathname: string): boolean {
  if (typeof pathname !== 'string' || !pathname.startsWith(WORLD_ENDPOINT_PREFIX)) return false;
  const segs = pathname.slice(WORLD_ENDPOINT_PREFIX.length).split('/');
  return segs.length >= 2 && segs[0] !== '' && segs[1] === 'traces';
}

async function rateLimited(
  request: Request,
  env: Env,
  actor: WorldActor,
  scope: 'trace-write' | 'trace-report',
  idLimiter: HourlyQuotaLimiter,
  ipLimiter: HourlyQuotaLimiter,
  nowMs: number,
): Promise<Response | null> {
  const id = `author:${actor.authorId}`;
  const ipKey = clientIpRateKey(request);
  const rl = await checkDualRateLimit({
    identityMemory: hourlyQuota(idLimiter, id, actor.authorKind, nowMs),
    ipMemory: hourlyQuota(ipLimiter, ipKey, actor.authorKind, nowMs),
    identityBinding: { binding: env.RL_WORLD_WRITE_ID, key: `${scope}:id:${actor.authorId}` },
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `${scope}:ip:${ipKey}` },
  });
  if (rl.allowed) return null;
  return noStore({ ok: false, code: 'rate_limited', error: 'hourly trace limit exceeded' }, 429);
}

async function readJson(
  request: Request,
): Promise<{ ok: true; raw: unknown } | { ok: false; res: Response }> {
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return {
      ok: false,
      res: noStore(
        { ok: false, code: 'unsupported_media_type', error: 'unsupported content type' },
        415,
      ),
    };
  }
  let text: string;
  try {
    text = await readLimited(request, TRACE_MAX_BODY_BYTES);
  } catch (err) {
    const tooLarge = err instanceof TooLarge;
    return {
      ok: false,
      res: noStore(
        tooLarge
          ? { ok: false, code: 'payload_too_large', error: 'trace body over 8 KB' }
          : { ok: false, code: 'invalid_input', error: 'invalid body' },
        tooLarge ? 413 : 400,
      ),
    };
  }
  try {
    return { ok: true, raw: JSON.parse(text) };
  } catch {
    return {
      ok: false,
      res: noStore({ ok: false, code: 'invalid_input', error: 'body is not JSON' }, 400),
    };
  }
}

/** Routes `/_/w/:ringKey/traces*`. */
export async function handleSharedTraces(
  request: Request,
  env: Env,
  opts: SharedTracesHandlerOptions = {},
): Promise<Response> {
  const url = parseRequestUrl(request);
  if (!url) return noStore({ ok: false, code: 'invalid_input', error: 'invalid url' }, 400);
  const segs = url.pathname.slice(WORLD_ENDPOINT_PREFIX.length).split('/');
  if (segs.length < 2 || segs[1] !== 'traces') {
    return noStore({ ok: false, code: 'not_found', error: 'not found' }, 404);
  }
  const ringKey = parseRingKey(segs[0]);
  if (!ringKey) return noStore({ ok: false, code: 'invalid_input', error: 'invalid ringKey' }, 400);
  const now = (): number => Math.floor((opts.now ?? Date.now)());
  const circumferenceM = (): number => opts.circumferenceM ?? circumferenceFor(ringKey);
  const writeLimiter = opts.writeLimiter ?? defaultWriteLimiter;
  const writeIpLimiter = opts.writeIpLimiter ?? defaultWriteIpLimiter;

  // POST /_/w/:ringKey/traces
  if (segs.length === 2) {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    return withWorldActor(request, env, async (actor) => {
      const limited = await rateLimited(
        request,
        env,
        actor,
        'trace-write',
        writeLimiter,
        writeIpLimiter,
        now(),
      );
      if (limited) return limited;
      const body = await readJson(request);
      if (!body.ok) return body.res;
      const checked = checkTraceInput(attributed(body.raw, actor));
      if (!checked.ok)
        return noStore({ ok: false, code: 'invalid_input', error: checked.error }, 400);
      const result = await publishTrace(worldDb(env), ringKey, checked.value, {
        circumferenceM: circumferenceM(),
        now: now(),
      });
      if (!result.ok)
        return noStore({ ok: false, code: result.code, error: result.error }, result.status);
      return noStore(
        { ok: true, duplicate: result.duplicate, trace: result.trace },
        result.duplicate ? 200 : 201,
      );
    });
  }

  // GET /_/w/:ringKey/traces/:rs/:ru
  if (segs.length === 4 && segs[3] !== 'report') {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed('GET, HEAD');
    const rs = parseRegionCoord(segs[2]);
    const ru = parseRegionCoord(segs[3]);
    if (rs === null || ru === null) {
      return noStore(
        { ok: false, code: 'invalid_input', error: 'invalid region coordinates' },
        400,
      );
    }
    const at = now();
    const traces = await queryRegionTraces(worldDb(env), ringKey, rs, ru, {
      viewerId: await viewer(request, env),
      now: at,
      circumferenceM: circumferenceM(),
    });
    const res = noStore({ ringKey, rs, ru, asOf: at, traces });
    return request.method === 'HEAD'
      ? new Response(null, { status: res.status, headers: res.headers })
      : res;
  }

  // DELETE /_/w/:ringKey/traces/:traceId
  if (segs.length === 3) {
    if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
    const traceId = parseTraceId(segs[2]);
    if (!traceId)
      return noStore({ ok: false, code: 'invalid_input', error: 'invalid traceId' }, 400);
    return withWorldActor(request, env, async (actor) => {
      const limited = await rateLimited(
        request,
        env,
        actor,
        'trace-write',
        writeLimiter,
        writeIpLimiter,
        now(),
      );
      if (limited) return limited;
      const result = await removeTrace(worldDb(env), ringKey, traceId, actor.authorId);
      if (!result.ok)
        return noStore({ ok: false, code: result.code, error: result.error }, result.status);
      return noStore({ ok: true, removed: result.removed });
    });
  }

  // POST /_/w/:ringKey/traces/:traceId/report
  if (segs.length === 4 && segs[3] === 'report') {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    const traceId = parseTraceId(segs[2]);
    if (!traceId)
      return noStore({ ok: false, code: 'invalid_input', error: 'invalid traceId' }, 400);
    return withWorldActor(request, env, async (actor) => {
      const limited = await rateLimited(
        request,
        env,
        actor,
        'trace-report',
        opts.reportLimiter ?? defaultReportLimiter,
        opts.reportIpLimiter ?? defaultReportIpLimiter,
        now(),
      );
      if (limited) return limited;
      const body = await readJson(request);
      if (!body.ok) return body.res;
      const reason = parseReportReason(body.raw);
      if (!reason)
        return noStore({ ok: false, code: 'invalid_input', error: 'reason invalid' }, 400);
      const result = await reportTrace(
        worldDb(env),
        ringKey,
        traceId,
        actor.authorId,
        reason,
        now(),
        { networkHash: await reportNetworkHash(request, env, 'trace', ringKey, traceId) },
      );
      if (!result.ok)
        return noStore({ ok: false, code: result.code, error: result.error }, result.status);
      return noStore(result);
    });
  }

  return noStore({ ok: false, code: 'not_found', error: 'not found' }, 404);
}
