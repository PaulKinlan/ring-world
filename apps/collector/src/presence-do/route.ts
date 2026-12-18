// Public Worker routing for Phase-2 live-presence Durable Objects (#5490).
import type { Env } from '../env.ts';
import { viewer, type WorldActor, withWorldActor } from '../identity/world.ts';
import { parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { parseRegionCoord, parseRingKey } from '../routes/world-validate.ts';
import { noStoreJson, noStoreMethodNotAllowed, parseBoolParam } from './shard-helpers.ts';
import { MAX_SHARD_TEXT_BYTES, regionShardDoId, ringPresenceDoId } from './types.ts';

const PRESENCE_WORLD_PREFIX = '/_/w/';

/** Isolate-scoped IP rate limiter for WebSocket upgrades & presence HTTP writes (60 burst, 2/s). */
const presenceIpLimiter = new RateLimiter(60, 2);

interface PresenceRouteOptions {
  readonly ipLimiter?: RateLimiter;
  readonly now?: () => number;
  readonly createGuestId?: () => string;
}

type ParsedPresenceRoute =
  | {
      readonly kind: 'shard-ws';
      readonly rawRingKey: string;
      readonly rawRs: string;
      readonly rawRu: string;
    }
  | { readonly kind: 'presence-ws'; readonly rawRingKey: string }
  | { readonly kind: 'presence-heartbeat'; readonly rawRingKey: string }
  | { readonly kind: 'presence-constellations'; readonly rawRingKey: string };

function matchPresencePath(pathname: string): ParsedPresenceRoute | null {
  if (!pathname.startsWith(PRESENCE_WORLD_PREFIX)) return null;
  const rest = pathname.slice(PRESENCE_WORLD_PREFIX.length);
  const segs = rest.split('/');
  if (segs.some((s) => s.length === 0)) return null;
  if (segs.length === 5 && segs[1] === 'shard' && segs[4] === 'ws') {
    return {
      kind: 'shard-ws',
      rawRingKey: segs[0] as string,
      rawRs: segs[2] as string,
      rawRu: segs[3] as string,
    };
  }
  if (segs.length === 3 && segs[1] === 'presence') {
    const leaf = segs[2];
    if (leaf === 'ws') return { kind: 'presence-ws', rawRingKey: segs[0] as string };
    if (leaf === 'heartbeat') return { kind: 'presence-heartbeat', rawRingKey: segs[0] as string };
    if (leaf === 'constellations') {
      return { kind: 'presence-constellations', rawRingKey: segs[0] as string };
    }
  }
  return null;
}

/** True when `pathname` targets a Phase-2 live-presence Durable Object endpoint. */
export function isPresenceDoPath(pathname: string): boolean {
  return typeof pathname === 'string' && matchPresencePath(pathname) !== null;
}

function expectedHttpOrigin(url: URL): string {
  if (url.protocol === 'ws:') return `http://${url.host}`;
  if (url.protocol === 'wss:') return `https://${url.host}`;
  return url.origin;
}

/** Prevents cross-site WebSocket hijacking (CSWSH) and cross-origin presence writes when `Origin` is present. */
function isAllowedOrigin(request: Request, url: URL): boolean {
  const rawOrigin = request.headers.get('Origin');
  if (rawOrigin === null) return true;
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed.toLowerCase() === 'null') return false;
  let parsedOrigin: URL;
  try {
    parsedOrigin = new URL(trimmed);
  } catch {
    return false;
  }
  return parsedOrigin.origin === expectedHttpOrigin(url);
}

async function checkPresenceIpLimit(
  request: Request,
  env: Env,
  scopeKey: string,
  opts: PresenceRouteOptions,
): Promise<boolean> {
  const ipKey = clientIpRateKey(request);
  const now = (opts.now ?? Date.now)();
  const limiter = opts.ipLimiter ?? presenceIpLimiter;
  const rl = await checkDualRateLimit({
    ipMemory: tokenBucketQuota(limiter, `${scopeKey}:${ipKey}`, now),
    ipBinding: {
      binding: env.RL_WORLD_WRITE_IP,
      key: `${scopeKey}:${ipKey}`,
    },
  });
  return rl.allowed;
}

// DO fetch responses have immutable headers. Preserve the upgraded socket when making
// a mutable response for withWorldActor to append a first-visit identity cookie.
function mutableResponse(res: Response): Response {
  if (res.status !== 101) return new Response(res.body, res);
  const { webSocket } = res as Response & { webSocket: unknown };
  const init = { status: 101, headers: res.headers, webSocket };
  return new Response(null, init);
}

const HEARTBEAT_FORWARD_FIELDS = ['sectorKey', 'visibility', 'activity', 'exactPos'] as const;

async function handlePresenceHeartbeat(
  request: Request,
  url: URL,
  env: Env,
  ringKey: string,
  opts: PresenceRouteOptions,
): Promise<Response> {
  if (request.method !== 'POST' && request.method !== 'DELETE') {
    return noStoreMethodNotAllowed('POST, DELETE');
  }
  if (!isAllowedOrigin(request, url)) {
    return noStoreJson({ error: 'cross-origin heartbeat rejected' }, 403);
  }
  if (request.method === 'POST') {
    const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
    if (ct !== 'application/json') return noStoreJson({ error: 'unsupported content type' }, 415);
  }
  if (!(await checkPresenceIpLimit(request, env, 'presence-hb', opts))) {
    return noStoreJson({ error: 'rate limited' }, 429);
  }
  const ns = env.RING_PRESENCE_DO;
  if (!ns) return noStoreJson({ error: 'live_presence_unavailable' }, 503);
  return withWorldActor(request, env, async (actor) => {
    const headers = new Headers({
      'x-arcward-ring-key': ringKey,
      'x-arcward-author-id': actor.authorId,
    });
    const target = new URL('https://ring-presence.internal/heartbeat');
    let body: string | undefined;
    if (request.method === 'DELETE') {
      // Legacy ids can only veto sign-off, never select the record to remove.
      const ids = url.searchParams.getAll('authorId');
      if (ids.length > 1 || (ids.length === 1 && ids[0] !== actor.authorId)) {
        return noStoreJson({ ok: true, removed: false });
      }
      target.searchParams.set('authorId', actor.authorId);
    } else {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await readLimited(request, MAX_SHARD_TEXT_BYTES));
      } catch (err) {
        if (err instanceof TooLarge) return noStoreJson({ error: 'body too large' }, 413);
        return noStoreJson({ error: 'invalid JSON' }, 400);
      }
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return noStoreJson({ error: 'heartbeat must be an object' }, 400);
      }
      const payload: Record<string, unknown> = {
        authorId: actor.authorId,
        actorKind: actor.authorKind,
      };
      for (const key of HEARTBEAT_FORWARD_FIELDS) {
        if (Object.hasOwn(parsed, key)) payload[key] = (parsed as Record<string, unknown>)[key];
      }
      headers.set('Content-Type', 'application/json');
      body = JSON.stringify(payload);
    }
    const stub = ns.get(ns.idFromName(ringPresenceDoId(ringKey)));
    return mutableResponse(
      await stub.fetch(new Request(target, { method: request.method, headers, body })),
    );
  });
}

/** Routes Phase-2 live-presence WebSocket and coarse presence HTTP requests to Durable Objects. */
export async function handlePresenceDo(
  request: Request,
  env: Env,
  opts: PresenceRouteOptions = {},
): Promise<Response> {
  if (!request || !env) return noStoreJson({ error: 'invalid request' }, 400);
  const url = parseRequestUrl(request);
  if (!url) return noStoreJson({ error: 'invalid url' }, 400);

  const matched = matchPresencePath(url.pathname);
  if (!matched) return noStoreJson({ error: 'not found' }, 404);

  const ringKey = parseRingKey(matched.rawRingKey);
  if (!ringKey) return noStoreJson({ error: 'invalid ringKey' }, 400);
  if (matched.kind === 'presence-heartbeat') {
    return handlePresenceHeartbeat(request, url, env, ringKey, opts);
  }
  if (request.method !== 'GET') return noStoreMethodNotAllowed('GET');
  const hideAgents = parseBoolParam(url.searchParams.get('hideAgents')) ? '1' : '0';
  if (matched.kind === 'presence-constellations') {
    const ns = env.RING_PRESENCE_DO;
    if (!ns) return noStoreJson({ error: 'live_presence_unavailable' }, 503);
    const stub = ns.get(ns.idFromName(ringPresenceDoId(ringKey)));
    const target = `https://ring-presence.internal/constellations?hideAgents=${hideAgents}`;
    return stub.fetch(new Request(target, { headers: { 'x-arcward-ring-key': ringKey } }));
  }

  const shard = matched.kind === 'shard-ws';
  let doName: string;
  if (shard) {
    const rs = parseRegionCoord(matched.rawRs);
    const ru = parseRegionCoord(matched.rawRu);
    if (rs === null || ru === null)
      return noStoreJson({ error: 'invalid region coordinates' }, 400);
    doName = regionShardDoId(ringKey, rs, ru, 0);
  } else {
    doName = ringPresenceDoId(ringKey);
  }
  if (request.headers.get('upgrade')?.trim().toLowerCase() !== 'websocket') {
    const res = noStoreJson({ error: 'expected WebSocket upgrade' }, 426);
    res.headers.set('Upgrade', 'websocket');
    return res;
  }
  if (!isAllowedOrigin(request, url)) {
    return noStoreJson({ error: 'cross-origin WebSocket upgrade rejected' }, 403);
  }
  if (!(await checkPresenceIpLimit(request, env, 'presence-ws', opts))) {
    return noStoreJson({ error: 'rate limited' }, 429);
  }
  const ns = shard ? env.REGION_SHARD_DO : env.RING_PRESENCE_DO;
  if (!ns) return noStoreJson({ error: 'live_presence_unavailable' }, 503);
  const readOnly =
    shard && parseBoolParam(url.searchParams.get('ro') ?? url.searchParams.get('readOnly'));
  const target = shard
    ? `https://region-shard.internal/ws?readOnly=${readOnly ? '1' : '0'}&hideAgents=${hideAgents}`
    : `https://ring-presence.internal/ws?hideAgents=${hideAgents}`;
  const upgrade = async (actor: WorldActor) => {
    const stub = ns.get(ns.idFromName(doName));
    const headers = new Headers(request.headers);
    headers.delete('Cookie');
    headers.delete('Authorization');
    headers.set('x-arcward-author-id', actor.authorId);
    headers.set('x-arcward-actor-kind', actor.authorKind);
    headers.set('x-arcward-ring-key', ringKey);
    // Overwrite any client claim with the actual authenticated destination.
    if (shard) headers.set('x-arcward-shard', doName);
    return mutableResponse(await stub.fetch(new Request(target, { headers })));
  };
  if (
    readOnly &&
    !request.headers.has('Authorization') &&
    (env.ENV === 'dev' || url.protocol === 'https:')
  ) {
    const id = await viewer(request, env);
    return upgrade({
      authorId: id ?? opts.createGuestId?.() ?? `guest:${crypto.randomUUID()}`,
      authorKind: 'human',
    });
  }
  return withWorldActor(request, env, upgrade);
}
