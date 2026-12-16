// Server-issued anonymous player identity via HMAC-SHA256 signed HttpOnly cookie
// (Threat Model 40 §6, #4859 minimum version; consumed by collector-day-atlas #4922).
// Write routes NEVER trust body or header author IDs; they verify this signed cookie and hash
// it per UTC date before storing in D1 so no raw identity or cross-day linkage leaks.
import type { Env } from '../env.ts';

/** Cookie carrying the signed server-issued anonymous player id (`<id>.<hmacHex>`). */
export const IDENTITY_COOKIE_NAME = 'arcward_id';

const PLAYER_ID_RE = /^p_[0-9a-f]{32}$/;
const SIG_HEX_RE = /^[0-9a-f]{64}$/;
const MIN_SECRET_LEN = 16;
const DEV_FALLBACK_SECRET = 'arcward-dev-only-day-atlas-identity-key-v1';
const COOKIE_MAX_AGE_S = 31_536_000;

const encoder = new TextEncoder();

export type IdentityResolveResult =
  | {
      readonly ok: true;
      readonly playerId: string;
      /** Set-Cookie header value when a new identity was minted on this request, or `null`. */
      readonly setCookie: string | null;
    }
  | {
      readonly ok: false;
      readonly status: 401 | 503;
      readonly code: 'invalid_identity' | 'identity_unconfigured';
      readonly error: string;
    };

function toHex(buf: ArrayBuffer | Uint8Array): string {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += (bytes[i] ?? 0).toString(16).padStart(2, '0');
  }
  return out;
}

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function readCookieValue(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      return part.slice(eq + 1).trim();
    }
  }
  return null;
}

function resolveSigningSecret(env: Env): string | null {
  const configured = typeof env.IDENTITY_SECRET === 'string' ? env.IDENTITY_SECRET.trim() : '';
  if (configured.length >= MIN_SECRET_LEN) return configured;
  if (env.ENV === 'dev') return DEV_FALLBACK_SECRET;
  return null;
}

async function signPlayerId(playerId: string, secret: string): Promise<string> {
  return hmac(`arcward-id-v1:${playerId}`, secret);
}

/** Separate domain from cookie signatures; unavailable secrets never produce a vote. */
export async function signReportNetwork(env: Env, scopedPrefix: string): Promise<string | null> {
  const secret = resolveSigningSecret(env);
  return secret ? hmac(`arcward-report-network-v1:${scopedPrefix}`, secret) : null;
}

async function hmac(message: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(message));
  return toHex(sig);
}

function mintPlayerId(): string {
  const random = new Uint8Array(16);
  crypto.getRandomValues(random);
  return `p_${toHex(random)}`;
}

function formatIdentitySetCookie(token: string, isHttps: boolean): string {
  const parts = [
    `${IDENTITY_COOKIE_NAME}=${token}`,
    'Path=/',
    `Max-Age=${COOKIE_MAX_AGE_S}`,
    'HttpOnly',
    'SameSite=Strict',
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

/**
 * Verifies the signed `arcward_id` cookie on a write request, or mints a new server-issued
 * anonymous identity when no cookie is present.
 * - Outside `ENV=dev`, fails closed (`503 identity_unconfigured`) when `IDENTITY_SECRET` is unset.
 * - Rejects malformed or signature-mismatched cookies with `401 invalid_identity`.
 */
export async function resolveServerIdentity(
  request: Request,
  env: Env,
): Promise<IdentityResolveResult> {
  const secret = resolveSigningSecret(env);
  if (!secret) {
    return {
      ok: false,
      status: 503,
      code: 'identity_unconfigured',
      error: 'server identity secret not configured',
    };
  }

  const rawCookie = readCookieValue(request.headers.get('Cookie'), IDENTITY_COOKIE_NAME);
  if (rawCookie !== null) {
    const dot = rawCookie.indexOf('.');
    if (dot <= 0 || rawCookie.indexOf('.', dot + 1) !== -1) {
      return {
        ok: false,
        status: 401,
        code: 'invalid_identity',
        error: 'invalid server identity cookie',
      };
    }
    const playerId = rawCookie.slice(0, dot);
    const sigHex = rawCookie.slice(dot + 1).toLowerCase();
    if (!PLAYER_ID_RE.test(playerId) || !SIG_HEX_RE.test(sigHex)) {
      return {
        ok: false,
        status: 401,
        code: 'invalid_identity',
        error: 'invalid server identity cookie',
      };
    }
    const expected = await signPlayerId(playerId, secret);
    if (!timingSafeEqualHex(sigHex, expected)) {
      return {
        ok: false,
        status: 401,
        code: 'invalid_identity',
        error: 'invalid server identity cookie',
      };
    }
    return { ok: true, playerId, setCookie: null };
  }

  const playerId = mintPlayerId();
  const sigHex = await signPlayerId(playerId, secret);
  let isHttps = true;
  try {
    isHttps = new URL(request.url).protocol === 'https:';
  } catch {
    isHttps = true;
  }
  return {
    ok: true,
    playerId,
    setCookie: formatIdentitySetCookie(`${playerId}.${sigHex}`, isHttps),
  };
}

/**
 * Computes a per-day salted SHA-256 hex digest of `playerId` so D1 rows deduplicate one identity
 * per feature/sector within a day without storing raw player IDs or enabling cross-day tracking.
 */
export async function hashIdentityForDay(date: string, playerId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    encoder.encode(`day-atlas-v1:${date}:${playerId}`),
  );
  return toHex(digest);
}
