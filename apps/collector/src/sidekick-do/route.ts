// Authenticated Worker route gateway for `SidekickDO` (`/_/sidekick/:sidekickId/{handoff,take-back,ack,status}`).
// Enforces server-issued #4859 owner verification, same-origin checks, and dual per-identity + per-IP rate limiting.
import type { Env } from '../env.ts';
import { parseRequestUrl } from '../lib/body.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';
import { verifySidekickOwnerRequest } from './auth.ts';
import { methodNotAllowed, noStoreJson } from './http.ts';
import { resolveSidekickIdentity, type SidekickOwnerVerifier } from './types.ts';

const SIDEKICK_PREFIX = '/_/sidekick/';
const writeOwnerLimiter = new RateLimiter(20, 0.5);
const writeIpLimiter = new RateLimiter(40, 1);
const readOwnerLimiter = new RateLimiter(240, 10);
const readIpLimiter = new RateLimiter(480, 20);

type SidekickDoRouteAction = 'handoff' | 'take-back' | 'ack' | 'status';

export interface SidekickDoRouteOptions {
  readonly namespace?: DurableObjectNamespace;
  readonly ownerVerifier?: SidekickOwnerVerifier;
  readonly now?: () => number;
  readonly ownerLimiter?: RateLimiter;
  readonly ipLimiter?: RateLimiter;
  readonly readOwnerLimiter?: RateLimiter;
  readonly readIpLimiter?: RateLimiter;
}

function parseSidekickPath(
  pathname: string,
): { readonly rawSidekickId: string; readonly action: SidekickDoRouteAction } | null {
  if (!pathname.startsWith(SIDEKICK_PREFIX)) return null;
  const rest = pathname.slice(SIDEKICK_PREFIX.length);
  const segs = rest.split('/');
  if (segs.length !== 2 || !segs[0] || !segs[1]) return null;
  const action = segs[1];
  if (action !== 'handoff' && action !== 'take-back' && action !== 'ack' && action !== 'status') {
    return null;
  }
  try {
    return { rawSidekickId: decodeURIComponent(segs[0]), action };
  } catch {
    return null;
  }
}

/** True when `pathname` targets a SidekickDO gateway endpoint (`/_/sidekick/...`). */
export function isSidekickDoPath(pathname: string): boolean {
  return typeof pathname === 'string' && parseSidekickPath(pathname) !== null;
}

function isAllowedOrigin(request: Request, url: URL): boolean {
  const origin = request.headers.get('Origin');
  if (!origin) return true;
  return origin.trim() === url.origin;
}

/**
 * Validates owner credentials, dual rate limits (identity + IP), and same-owner sidekick binding
 * before forwarding to `SidekickDO` (`v1:sidekick:<ownerId>:<n>`).
 */
export async function handleSidekickDoRequest(
  request: Request,
  env: Partial<Env> & { readonly SIDEKICK_DO?: DurableObjectNamespace },
  opts: SidekickDoRouteOptions = {},
): Promise<Response> {
  const url = parseRequestUrl(request);
  if (!url) return noStoreJson({ ok: false, error: 'invalid_url' }, 400);
  const parsed = parseSidekickPath(url.pathname);
  if (!parsed) return noStoreJson({ ok: false, error: 'not_found' }, 404);

  if (env.ENV !== 'dev' && url.protocol !== 'https:') {
    return noStoreJson({ ok: false, code: 'https_required', error: 'https required' }, 403);
  }
  if (!isAllowedOrigin(request, url)) {
    return noStoreJson({ ok: false, code: 'forbidden_origin', error: 'wrong origin' }, 403);
  }

  const expectedMethod = parsed.action === 'status' ? 'GET' : 'POST';
  if (request.method !== expectedMethod) {
    return methodNotAllowed(expectedMethod);
  }

  const auth = opts.ownerVerifier
    ? await opts.ownerVerifier.verifyOwner(request)
    : await verifySidekickOwnerRequest(request, env);
  if (!auth.ok) {
    return noStoreJson({ ok: false, code: auth.code, error: auth.error }, auth.status);
  }

  // Strictly bind slot/address to verified server owner id (Design 39 §9 rule 5).
  const identity = resolveSidekickIdentity(auth.ownerId, parsed.rawSidekickId);
  if (!identity) {
    return noStoreJson(
      {
        ok: false,
        code: 'forbidden_owner',
        error: 'sidekick does not belong to authenticated owner',
      },
      403,
    );
  }

  const now = (opts.now ?? Date.now)();
  const ip = clientIpRateKey(request);
  const isRead = parsed.action === 'status';
  const ownerLimiter = isRead
    ? (opts.readOwnerLimiter ?? readOwnerLimiter)
    : (opts.ownerLimiter ?? writeOwnerLimiter);
  const ipLimiter = isRead
    ? (opts.readIpLimiter ?? readIpLimiter)
    : (opts.ipLimiter ?? writeIpLimiter);
  const rl = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(ownerLimiter, auth.ownerId, now),
    ipMemory: tokenBucketQuota(ipLimiter, ip, now),
    identityBinding: isRead
      ? { binding: env.RL_MCP_READ_ID, key: `sidekick:read:id:${auth.ownerId}` }
      : { binding: env.RL_WORLD_WRITE_ID, key: `sidekick:id:${auth.ownerId}` },
    ipBinding: isRead
      ? { binding: env.RL_MCP_READ_IP, key: `sidekick:read:ip:${ip}` }
      : { binding: env.RL_WORLD_WRITE_IP, key: `sidekick:ip:${ip}` },
  });
  if (!rl.allowed) {
    return noStoreJson({ ok: false, code: 'rate_limited', error: 'rate limited' }, 429);
  }

  const ns = opts.namespace ?? env.SIDEKICK_DO;
  if (!ns) {
    return noStoreJson(
      { ok: false, code: 'sidekick_do_unavailable', error: 'SIDEKICK_DO binding unavailable' },
      503,
    );
  }

  const stub = ns.get(ns.idFromName(identity.doId));
  const targetUrl = new URL(`/${parsed.action}`, url.origin);
  const forwardHeaders = new Headers(request.headers);
  return stub.fetch(targetUrl.toString(), {
    method: request.method,
    headers: forwardHeaders,
    body: request.method === 'POST' ? await request.arrayBuffer() : undefined,
  });
}
