// Timed notification routes (idea W6, task collector-push-schedule, #4906, design 46):
//   - `GET    /_/push/key`           -> `200 { publicKey }`, `503` when no signing key is set
//   - `POST   /_/push/subscribe`     -> `201`/`200 { ok, id, limits }`
//   - `POST   /_/push/schedule`      -> `201 { ok, id, text }`, `409` at six pending
//   - `DELETE /_/push/schedule/:id`  -> `200 { ok, deleted }`
//   - `DELETE /_/push/subscription`  -> `200 { ok }`, and its alerts go with it
// A caller proves a subscription is theirs with its endpoint and its 16 byte secret, which
// only the subscribed browser and this table hold. No route accepts a sentence: the line
// is built here from a template id and generated names (`templates.ts`).
import type { Env } from '../env.ts';
import { json, methodNotAllowed, parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import { worldDb } from '../lib/d1.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { vapidKeysFor } from './sender.ts';
import {
  addAlert,
  deleteAlert,
  deleteSubscription,
  findOwnedSubscription,
  saveSubscription,
  subscriptionId,
} from './store.ts';
import {
  MAX_PENDING_PER_SUBSCRIPTION,
  MAX_PUSH_BODY_BYTES,
  MAX_SENDS_PER_DAY,
  parseAlertId,
  parseOwnerBody,
  parseScheduleBody,
  parseSubscribeBody,
} from './validate.ts';

export const PUSH_ENDPOINT_PREFIX = '/_/push/';
const KEY_PATH = `${PUSH_ENDPOINT_PREFIX}key`;
const SUBSCRIBE_PATH = `${PUSH_ENDPOINT_PREFIX}subscribe`;
const SCHEDULE_PATH = `${PUSH_ENDPOINT_PREFIX}schedule`;
const SUBSCRIPTION_PATH = `${PUSH_ENDPOINT_PREFIX}subscription`;

/** Writes per subscription: a visit reschedules six alerts and cancels six, with room to spare. */
const defaultIdLimiter = new RateLimiter(30, 0.25);
const defaultIpLimiter = new RateLimiter(60, 1);

export interface PushHandlerOptions {
  readonly idLimiter?: RateLimiter;
  readonly ipLimiter?: RateLimiter;
  readonly now?: () => number;
}

export function isPushPath(pathname: string): boolean {
  return typeof pathname === 'string' && pathname.startsWith(PUSH_ENDPOINT_PREFIX);
}

async function readJson(request: Request): Promise<unknown | Response> {
  let text: string;
  try {
    text = await readLimited(request, MAX_PUSH_BODY_BYTES);
  } catch (e) {
    if (e instanceof TooLarge) return json({ error: 'too large' }, 413);
    return json({ error: 'invalid body' }, 400);
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return json({ error: 'invalid json' }, 400);
  }
}

/** Both limits, per subscription and per address, before anything touches the database. */
async function limited(
  request: Request,
  env: Env,
  opts: PushHandlerOptions,
  endpoint: unknown,
  nowMs: number,
): Promise<boolean> {
  const ipKey = clientIpRateKey(request);
  const id =
    typeof endpoint === 'string' && endpoint.length > 0 && endpoint.length <= 1024
      ? (await subscriptionId(endpoint)).slice(0, 32)
      : `anon:${ipKey}`;
  const rl = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(opts.idLimiter ?? defaultIdLimiter, id, nowMs),
    ipMemory: tokenBucketQuota(opts.ipLimiter ?? defaultIpLimiter, ipKey, nowMs),
    identityBinding: { binding: env.RL_WORLD_WRITE_ID, key: `push:id:${id}` },
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `push:ip:${ipKey}` },
  });
  return !rl.allowed;
}

function endpointOf(body: unknown): unknown {
  return typeof body === 'object' && body !== null
    ? (body as Record<string, unknown>).endpoint
    : undefined;
}

export async function handlePush(
  request: Request,
  env: Env,
  opts: PushHandlerOptions = {},
): Promise<Response> {
  const url = parseRequestUrl(request);
  if (!url) return json({ error: 'invalid url' }, 400);
  const { pathname } = url;
  const nowMs = (opts.now ?? Date.now)();
  const db = worldDb(env);

  if (pathname === KEY_PATH) {
    if (request.method !== 'GET' && request.method !== 'HEAD') return methodNotAllowed();
    const keys = await vapidKeysFor(env);
    if (!keys) return json({ error: 'notifications are not set up' }, 503);
    const res = json({ publicKey: keys.publicKey });
    return request.method === 'HEAD'
      ? new Response(null, { status: res.status, headers: res.headers })
      : res;
  }

  if (pathname === SUBSCRIBE_PATH) {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    const body = await readJson(request);
    if (body instanceof Response) return body;
    if (await limited(request, env, opts, endpointOf(body), nowMs)) {
      return json({ error: 'rate limited' }, 429);
    }
    const parsed = parseSubscribeBody(body);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const saved = await saveSubscription(db, parsed.value, nowMs);
    if (saved.outcome === 'forbidden') return json({ error: 'not your subscription' }, 403);
    return json(
      {
        ok: true,
        id: saved.id,
        limits: { pending: MAX_PENDING_PER_SUBSCRIPTION, perDay: MAX_SENDS_PER_DAY },
      },
      saved.outcome === 'created' ? 201 : 200,
    );
  }

  if (pathname === SCHEDULE_PATH) {
    if (request.method !== 'POST') return methodNotAllowed('POST');
    const body = await readJson(request);
    if (body instanceof Response) return body;
    if (await limited(request, env, opts, endpointOf(body), nowMs)) {
      return json({ error: 'rate limited' }, 429);
    }
    const parsed = parseScheduleBody(body, nowMs);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const subId = await findOwnedSubscription(db, parsed.value.owner);
    if (subId === null) return json({ error: 'not your subscription' }, 403);
    const added = await addAlert(db, subId, parsed.value.atMs, parsed.value.parts, nowMs);
    if (!added.ok) {
      return json({ error: 'too many pending alerts', limit: MAX_PENDING_PER_SUBSCRIPTION }, 409);
    }
    return json({ ok: true, id: added.id, text: parsed.value.text }, 201);
  }

  if (pathname.startsWith(`${SCHEDULE_PATH}/`)) {
    if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
    const alertId = parseAlertId(pathname.slice(SCHEDULE_PATH.length + 1));
    const body = await readJson(request);
    if (body instanceof Response) return body;
    if (await limited(request, env, opts, endpointOf(body), nowMs)) {
      return json({ error: 'rate limited' }, 429);
    }
    if (alertId === null) return json({ error: 'not found' }, 404);
    const parsed = parseOwnerBody(body);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const subId = await findOwnedSubscription(db, parsed.value);
    if (subId === null) return json({ error: 'not your subscription' }, 403);
    return json({ ok: true, deleted: await deleteAlert(db, subId, alertId) });
  }

  if (pathname === SUBSCRIPTION_PATH) {
    if (request.method !== 'DELETE') return methodNotAllowed('DELETE');
    const body = await readJson(request);
    if (body instanceof Response) return body;
    if (await limited(request, env, opts, endpointOf(body), nowMs)) {
      return json({ error: 'rate limited' }, 429);
    }
    const parsed = parseOwnerBody(body);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const subId = await findOwnedSubscription(db, parsed.value);
    // Already gone is the result the caller wanted.
    if (subId !== null) await deleteSubscription(db, subId);
    return json({ ok: true });
  }

  return json({ error: 'not found' }, 404);
}
