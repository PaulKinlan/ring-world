// Public Worker routing for Phase-2 live-presence Durable Objects (#5490):
//   - `GET    /_/w/:ringKey/shard/:rs/:ru/ws`       -> `env.REGION_SHARD_DO` WebSocket upgrade
//   - `GET    /_/w/:ringKey/presence/ws`            -> `env.RING_PRESENCE_DO` WebSocket upgrade
//   - `POST   /_/w/:ringKey/presence/heartbeat`     -> `env.RING_PRESENCE_DO` coarse heartbeat
//   - `DELETE /_/w/:ringKey/presence/heartbeat`     -> `env.RING_PRESENCE_DO` sign-off
//   - `GET    /_/w/:ringKey/presence/constellations`-> `env.RING_PRESENCE_DO` sector counts
import type { Env } from '../env.ts';
import { parseRequestUrl, readLimited, TooLarge } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { parseRegionCoord, parseRingKey } from '../routes/world-validate.ts';
import { noStoreJson, noStoreMethodNotAllowed, parseBoolParam } from './shard-helpers.ts';
import {
  MAX_SHARD_TEXT_BYTES,
  regionShardDoId,
  ringPresenceDoId,
  validatePresenceAuthor,
} from './types.ts';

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

function defaultGuestId(): string {
  try {
    if (typeof crypto?.randomUUID === 'function') {
      return `guest:${crypto.randomUUID()}`;
    }
  } catch {
    // Fallback below if randomUUID is unavailable.
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return `guest:${hex}`;
}

function resolvePublicHumanAuthorId(
  request: Request,
  url: URL,
  createGuestId: () => string,
):
  | { readonly ok: true; readonly authorId: string }
  | { readonly ok: false; readonly response: Response } {
  const rawActorKind =
    request.headers.get('x-arcward-actor-kind') ?? url.searchParams.get('actorKind');
  if (rawActorKind !== null && rawActorKind.trim().toLowerCase() !== 'human') {
    return {
      ok: false,
      response: noStoreJson({ error: 'agent actorKind not permitted on public upgrades' }, 403),
    };
  }

  const rawAuthorId =
    request.headers.get('x-arcward-author-id') ?? url.searchParams.get('authorId');
  if (rawAuthorId === null || rawAuthorId.trim() === '') {
    return { ok: true, authorId: createGuestId() };
  }
  if (rawAuthorId.trim().toLowerCase().startsWith('agent:')) {
    return {
      ok: false,
      response: noStoreJson({ error: 'spoofed agent authorId rejected on public upgrade' }, 403),
    };
  }
  const checked = validatePresenceAuthor(rawAuthorId, 'human');
  if (!checked) {
    return { ok: false, response: noStoreJson({ error: 'invalid authorId' }, 400) };
  }
  return { ok: true, authorId: checked.authorId };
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

function buildWsForwardRequest(
  request: Request,
  targetUrl: string,
  authorId: string,
  ringKey: string,
): Request {
  const headers = new Headers(request.headers);
  headers.set('x-arcward-author-id', authorId);
  headers.set('x-arcward-actor-kind', 'human');
  headers.set('x-arcward-ring-key', ringKey);
  return new Request(targetUrl, { method: 'GET', headers });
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

  if (request.method === 'DELETE') {
    const rawIds = url.searchParams.getAll('authorId');
    if (rawIds.some((id) => id.trim().toLowerCase().startsWith('agent:'))) {
      return noStoreJson(
        { error: 'agent authorId deletion not permitted on public heartbeat' },
        403,
      );
    }
    if (rawIds.length === 0 || (rawIds[0] ?? '').trim() === '') {
      return noStoreJson({ error: 'authorId query param required' }, 400);
    }
    if (rawIds.length > 1) {
      return noStoreJson({ error: 'multiple authorId query params not allowed' }, 400);
    }
    const checked = validatePresenceAuthor(rawIds[0], 'human');
    if (!checked) {
      return noStoreJson({ error: 'invalid authorId query param' }, 400);
    }
    if (!(await checkPresenceIpLimit(request, env, 'presence-hb', opts))) {
      return noStoreJson({ error: 'rate limited' }, 429);
    }
    if (!env.RING_PRESENCE_DO) {
      return noStoreJson({ error: 'live_presence_unavailable' }, 503);
    }
    const doName = ringPresenceDoId(ringKey);
    const stub = env.RING_PRESENCE_DO.get(env.RING_PRESENCE_DO.idFromName(doName));
    const headers = new Headers();
    headers.set('x-arcward-ring-key', ringKey);
    const targetUrl = `https://ring-presence.internal/heartbeat?authorId=${encodeURIComponent(checked.authorId)}`;
    return stub.fetch(new Request(targetUrl, { method: 'DELETE', headers }));
  }

  // `POST` — enforce public human-only presence writes before forwarding to RingPresenceDO.
  const ct = (request.headers.get('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (ct !== 'application/json') {
    return noStoreJson({ error: 'unsupported content type' }, 415);
  }
  if (!(await checkPresenceIpLimit(request, env, 'presence-hb', opts))) {
    return noStoreJson({ error: 'rate limited' }, 429);
  }
  let rawBody: string;
  try {
    rawBody = await readLimited(request, MAX_SHARD_TEXT_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) return noStoreJson({ error: 'body too large' }, 413);
    return noStoreJson({ error: 'invalid body' }, 400);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    return noStoreJson({ error: 'invalid JSON' }, 400);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return noStoreJson({ error: 'heartbeat must be an object' }, 400);
  }
  const body = parsed as Record<string, unknown>;
  const rawActorKind = Object.hasOwn(body, 'actorKind') ? body.actorKind : undefined;
  const rawAuthorId = Object.hasOwn(body, 'authorId') ? body.authorId : undefined;
  if (rawActorKind !== undefined && rawActorKind !== 'human') {
    return noStoreJson({ error: 'non-human actorKind not permitted on public heartbeat' }, 403);
  }
  if (typeof rawAuthorId === 'string' && rawAuthorId.trim().toLowerCase().startsWith('agent:')) {
    return noStoreJson({ error: 'spoofed agent authorId rejected on public heartbeat' }, 403);
  }
  const checked = validatePresenceAuthor(rawAuthorId, rawActorKind);
  if (!checked) {
    return noStoreJson({ error: 'invalid authorId or actorKind' }, 400);
  }
  if (!env.RING_PRESENCE_DO) {
    return noStoreJson({ error: 'live_presence_unavailable' }, 503);
  }
  const forwardedPayload: Record<string, unknown> = {
    authorId: checked.authorId,
    actorKind: 'human',
  };
  for (const key of HEARTBEAT_FORWARD_FIELDS) {
    if (Object.hasOwn(body, key)) forwardedPayload[key] = body[key];
  }
  const doName = ringPresenceDoId(ringKey);
  const stub = env.RING_PRESENCE_DO.get(env.RING_PRESENCE_DO.idFromName(doName));
  const headers = new Headers();
  headers.set('Content-Type', 'application/json');
  headers.set('x-arcward-ring-key', ringKey);
  return stub.fetch(
    new Request('https://ring-presence.internal/heartbeat', {
      method: 'POST',
      headers,
      body: JSON.stringify(forwardedPayload),
    }),
  );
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

  const createGuestId =
    typeof opts.createGuestId === 'function' ? opts.createGuestId : defaultGuestId;

  if (matched.kind === 'shard-ws') {
    if (request.method !== 'GET') return noStoreMethodNotAllowed('GET');
    const rs = parseRegionCoord(matched.rawRs);
    const ru = parseRegionCoord(matched.rawRu);
    if (rs === null || ru === null) {
      return noStoreJson({ error: 'invalid region coordinates' }, 400);
    }
    const upgrade = (request.headers.get('upgrade') ?? '').trim().toLowerCase();
    if (upgrade !== 'websocket') {
      const res = noStoreJson({ error: 'expected WebSocket upgrade' }, 426);
      res.headers.set('Upgrade', 'websocket');
      return res;
    }
    if (!isAllowedOrigin(request, url)) {
      return noStoreJson({ error: 'cross-origin WebSocket upgrade rejected' }, 403);
    }
    const author = resolvePublicHumanAuthorId(request, url, createGuestId);
    if (!author.ok) return author.response;
    if (!(await checkPresenceIpLimit(request, env, 'presence-ws', opts))) {
      return noStoreJson({ error: 'rate limited' }, 429);
    }
    if (!env.REGION_SHARD_DO) {
      return noStoreJson({ error: 'live_presence_unavailable' }, 503);
    }
    const readOnly = parseBoolParam(url.searchParams.get('ro') ?? url.searchParams.get('readOnly'));
    const hideAgents = parseBoolParam(url.searchParams.get('hideAgents'));
    const doName = regionShardDoId(ringKey, rs, ru, 0);
    const stub = env.REGION_SHARD_DO.get(env.REGION_SHARD_DO.idFromName(doName));
    const targetUrl = `https://region-shard.internal/ws?readOnly=${readOnly ? '1' : '0'}&hideAgents=${hideAgents ? '1' : '0'}`;
    return stub.fetch(buildWsForwardRequest(request, targetUrl, author.authorId, ringKey));
  }

  if (matched.kind === 'presence-ws') {
    if (request.method !== 'GET') return noStoreMethodNotAllowed('GET');
    const upgrade = (request.headers.get('upgrade') ?? '').trim().toLowerCase();
    if (upgrade !== 'websocket') {
      const res = noStoreJson({ error: 'expected WebSocket upgrade' }, 426);
      res.headers.set('Upgrade', 'websocket');
      return res;
    }
    if (!isAllowedOrigin(request, url)) {
      return noStoreJson({ error: 'cross-origin WebSocket upgrade rejected' }, 403);
    }
    const author = resolvePublicHumanAuthorId(request, url, createGuestId);
    if (!author.ok) return author.response;
    if (!(await checkPresenceIpLimit(request, env, 'presence-ws', opts))) {
      return noStoreJson({ error: 'rate limited' }, 429);
    }
    if (!env.RING_PRESENCE_DO) {
      return noStoreJson({ error: 'live_presence_unavailable' }, 503);
    }
    const hideAgents = parseBoolParam(url.searchParams.get('hideAgents'));
    const doName = ringPresenceDoId(ringKey);
    const stub = env.RING_PRESENCE_DO.get(env.RING_PRESENCE_DO.idFromName(doName));
    const targetUrl = `https://ring-presence.internal/ws?hideAgents=${hideAgents ? '1' : '0'}`;
    return stub.fetch(buildWsForwardRequest(request, targetUrl, author.authorId, ringKey));
  }

  if (matched.kind === 'presence-heartbeat') {
    return handlePresenceHeartbeat(request, url, env, ringKey, opts);
  }

  // `presence-constellations`
  if (request.method !== 'GET') return noStoreMethodNotAllowed('GET');
  if (!env.RING_PRESENCE_DO) {
    return noStoreJson({ error: 'live_presence_unavailable' }, 503);
  }
  const hideAgents = parseBoolParam(url.searchParams.get('hideAgents'));
  const doName = ringPresenceDoId(ringKey);
  const stub = env.RING_PRESENCE_DO.get(env.RING_PRESENCE_DO.idFromName(doName));
  const headers = new Headers();
  headers.set('x-arcward-ring-key', ringKey);
  const targetUrl = `https://ring-presence.internal/constellations?hideAgents=${hideAgents ? '1' : '0'}`;
  return stub.fetch(new Request(targetUrl, { method: 'GET', headers }));
}
