import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import {
  checkDualRateLimit,
  clientIpRateKey,
  RateLimiter,
  tokenBucketQuota,
} from '../lib/rate-limit.ts';

const encoder = new TextEncoder();
const lifetimeMs = 15 * 60_000;
const ownerLimiter = new RateLimiter(4, 1 / 60);
const ipLimiter = new RateLimiter(16, 1 / 10);

function reply(body: unknown, status: number, cookie?: string | null): Response {
  return Response.json(body, {
    status,
    headers: { 'Cache-Control': 'no-store', ...(cookie ? { 'Set-Cookie': cookie } : {}) },
  });
}

async function signingKey(env: Env): Promise<CryptoKey | null> {
  let secret = env.IDENTITY_SECRET?.trim() ?? '';
  if (secret.length < 16) {
    if (env.ENV !== 'dev') return null;
    secret = 'arcward-local-dev-agent-key-only';
  }
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );
}

function message(env: Env, request: Request, claims: string) {
  return encoder.encode(`arcward-agent-v1:${env.ENV}:${new URL(request.url).origin}:${claims}`);
}

function revoked(env: Env, agentId: string) {
  return env.MCP_REVOKED_AGENTS?.split(',').some((id) => id.trim() === agentId) ?? false;
}

function canIssue(request: Request, env: Env) {
  const configured = env.MCP_WRITE_TOKENS?.trim();
  if (!configured) return env.ENV === 'dev';
  const presented = /^Bearer (\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  if (!presented) return false;
  let match = 0;
  for (const raw of configured.split(',')) {
    const key = raw.trim();
    let diff = presented.length ^ key.length;
    for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ presented.charCodeAt(i);
    match |= Number(diff === 0);
  }
  return match === 1;
}

/** Only the owner presents the bootstrap credential. The delegated agent never needs the cookie. */
export async function issueAgentToken(request: Request, env: Env): Promise<Response> {
  if (request.method !== 'POST') return reply({ error: 'POST required' }, 405);
  if (
    request.headers.get('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json'
  )
    return reply({ error: 'JSON required' }, 415);
  const origin = request.headers.get('Origin');
  if (origin && origin !== new URL(request.url).origin)
    return reply({ error: 'wrong origin' }, 403);
  if (!canIssue(request, env)) return reply({ error: 'bootstrap authorization required' }, 401);
  const owner = await resolveServerIdentity(request, env);
  if (!owner.ok) return reply(owner, owner.status);
  // One stable slot until accounts: renewing a lease does not create a fresh quota.
  const agentId = `agent:${owner.playerId}:1`;
  if (revoked(env, agentId)) return reply({ error: 'agent revoked' }, 403);
  const now = Date.now();
  const ip = clientIpRateKey(request);
  const limit = await checkDualRateLimit({
    identityMemory: tokenBucketQuota(ownerLimiter, owner.playerId, now),
    ipMemory: tokenBucketQuota(ipLimiter, ip, now),
    identityBinding: { binding: env.RL_WORLD_WRITE_ID, key: `delegate:id:${owner.playerId}` },
    ipBinding: { binding: env.RL_WORLD_WRITE_IP, key: `delegate:ip:${ip}` },
  });
  if (!limit.allowed) return reply({ error: 'rate limited' }, 429);
  const key = await signingKey(env);
  if (!key) return reply({ error: 'identity unconfigured' }, 503);
  const expiresAt = now + lifetimeMs;
  const claims = `${agentId}.${expiresAt}`;
  const mac = await crypto.subtle.sign('HMAC', key, message(env, request, claims));
  const signature = Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return reply({ agentId, expiresAt, token: `${claims}.${signature}` }, 200, owner.setCookie);
}

export async function verifyAgentToken(request: Request, env: Env): Promise<string | null> {
  const auth = request.headers.get('Authorization') ?? '';
  const match = /^Bearer (agent:p_[0-9a-f]{32}:1)\.(\d{13})\.([0-9a-f]{64})$/.exec(auth);
  if (!match) return null;
  const [, agentId, expiry, signature] = match;
  if (!agentId || !signature || Number(expiry) <= Date.now() || revoked(env, agentId)) return null;
  const key = await signingKey(env);
  if (!key) return null;
  const mac = new Uint8Array(32);
  for (let i = 0; i < 32; i++) mac[i] = Number.parseInt(signature.slice(2 * i, 2 * i + 2), 16);
  return (await crypto.subtle.verify(
    'HMAC',
    key,
    mac,
    message(env, request, `${agentId}.${expiry}`),
  ))
    ? agentId
    : null;
}
