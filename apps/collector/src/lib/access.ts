// Verifies Cloudflare Access application tokens (decision
// `2026-12-08-admin-behind-cloudflare-access`). Access puts a signed JWT in the
// `Cf-Access-Jwt-Assertion` header of every request it lets through. Checking it here as
// well means the admin cannot be reached on hostnames Access does not cover
// (workers.dev, preview URLs). No dependency: WebCrypto does RS256.

import { readLimited, TooLarge } from './body.ts';

export const ACCESS_JWT_HEADER = 'Cf-Access-Jwt-Assertion';

/** Clock skew allowed on `exp` and `nbf`, seconds. */
const SKEW_S = 60;
/** How long fetched signing keys are trusted before they are fetched again. */
const CERTS_TTL_MS = 60 * 60 * 1000;
const MAX_JWT_BYTES = 8192;
const MAX_JWKS_KEYS = 64;
const MAX_JWKS_BYTES = 131_072;

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

export interface Jwk extends JsonWebKey {
  kid?: string;
}

export interface AccessConfig {
  /** The Zero Trust team domain, e.g. `example.cloudflareaccess.com`. */
  teamDomain: string;
  /** The Access application's audience (`aud`) tag. */
  aud: string;
}

export interface AccessIdentity {
  /** A person's email, or empty for a service token. */
  email: string;
  /** The service token's client id, for agents. */
  serviceToken: string;
  sub: string;
}

export class AccessDenied extends Error {}

type FetchKeys = (url: string) => Promise<Jwk[]>;

const defaultFetchKeys: FetchKeys = async (url) => {
  let res: Response;
  try {
    res = await fetch(url);
  } catch {
    throw new AccessDenied('certs: fetch failed');
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => {});
    throw new AccessDenied(`certs: HTTP ${res.status}`);
  }
  let text: string;
  try {
    text = await readLimited(res as unknown as Request, MAX_JWKS_BYTES);
  } catch (err) {
    if (err instanceof TooLarge) throw new AccessDenied('certs: response too large');
    throw new AccessDenied('certs: fetch failed');
  }
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new AccessDenied('certs: invalid JSON');
  }
  const keys =
    typeof body === 'object' && body !== null && !Array.isArray(body)
      ? ownProp(body as Record<string, unknown>, 'keys')
      : undefined;
  if (!Array.isArray(keys)) {
    throw new AccessDenied('certs: missing keys array');
  }
  return keys as Jwk[];
};

/**
 * Signing keys per certs URL, shared by requests in one isolate. A token naming a key id
 * we do not have triggers a refetch (Access rotates keys), but at most once per
 * `REFETCH_MIN_MS`, and concurrent refetches share one request, so forged tokens on
 * hostnames Access does not cover cannot turn into a stream of fetches and key imports.
 */
const cache = new Map<string, { at: number; keys: Map<string, CryptoKey> }>();
const inflight = new Map<string, Promise<Map<string, CryptoKey>>>();
const REFETCH_MIN_MS = 60 * 1000;

/** Forgets cached keys (tests). */
export function clearAccessKeyCache(): void {
  cache.clear();
  inflight.clear();
}

async function importKeys(jwks: Jwk[]): Promise<Map<string, CryptoKey>> {
  const out = new Map<string, CryptoKey>();
  if (!Array.isArray(jwks)) return out;
  for (const jwk of jwks.slice(0, MAX_JWKS_KEYS)) {
    if (!jwk || typeof jwk !== 'object' || Array.isArray(jwk)) continue;
    const rec = jwk as unknown as Record<string, unknown>;
    const kty = ownProp(rec, 'kty');
    const kid = ownProp(rec, 'kid');
    const use = ownProp(rec, 'use');
    const alg = ownProp(rec, 'alg');
    const keyOps = ownProp(rec, 'key_ops');
    if (kty !== 'RSA' || typeof kid !== 'string' || !kid) continue;
    if (use !== undefined && use !== 'sig') continue;
    if (alg !== undefined && alg !== 'RS256') continue;
    if (Array.isArray(keyOps) && !keyOps.includes('verify')) continue;
    const { kid: _kid, ...material } = jwk;
    try {
      const key = await crypto.subtle.importKey(
        'jwk',
        { ...material, alg: 'RS256', ext: true },
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify'],
      );
      out.set(kid, key);
    } catch {
      // Skip malformed or non-verification RSA JWKs so one bad entry cannot break valid keys.
    }
  }
  return out;
}

async function keyFor(kid: string, url: string, now: number, fetchKeys: FetchKeys) {
  if (!Number.isFinite(now)) return undefined;
  const hit = cache.get(url);
  const fresh = hit !== undefined && now >= hit.at && now - hit.at < CERTS_TTL_MS;
  if (fresh && hit.keys.has(kid)) return hit.keys.get(kid);
  // Known keys, recently fetched: an unknown kid is not worth another fetch.
  if (hit && now >= hit.at && now - hit.at < REFETCH_MIN_MS) return undefined;
  let pending = inflight.get(url);
  if (!pending) {
    pending = fetchKeys(url)
      .then(importKeys)
      .then((keys) => {
        cache.set(url, { at: now, keys });
        return keys;
      })
      .finally(() => inflight.delete(url));
    inflight.set(url, pending);
  }
  return (await pending).get(kid);
}

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new AccessDenied('malformed token');
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  let bin: string;
  try {
    bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  } catch {
    throw new AccessDenied('malformed token');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(s: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder().decode(b64urlBytes(s)));
  } catch {
    throw new AccessDenied('malformed token');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new AccessDenied('malformed token');
  }
  return value as Record<string, unknown>;
}

/**
 * Checks an Access JWT: RS256 signature by one of the team's keys, issuer, audience,
 * expiry and not-before. Returns who it is for, or throws `AccessDenied`.
 */
export async function verifyAccessJwt(
  token: string,
  config: AccessConfig,
  opts: { now?: number; fetchKeys?: FetchKeys } = {},
): Promise<AccessIdentity> {
  if (typeof token !== 'string' || token.length === 0 || token.length > MAX_JWT_BYTES) {
    throw new AccessDenied('malformed token');
  }
  if (
    !config ||
    typeof config !== 'object' ||
    typeof config.teamDomain !== 'string' ||
    typeof config.aud !== 'string'
  ) {
    throw new AccessDenied('misconfigured access');
  }
  const teamDomain = config.teamDomain.trim();
  const expectedAud = config.aud.trim();
  if (!teamDomain || /[\s/@?#:]/u.test(teamDomain) || !expectedAud) {
    throw new AccessDenied('misconfigured access');
  }
  const resolvedOpts = opts && typeof opts === 'object' ? opts : {};
  const now = resolvedOpts.now ?? Date.now();
  if (typeof now !== 'number' || !Number.isFinite(now)) {
    throw new AccessDenied('invalid clock');
  }
  const parts = token.split('.');
  if (parts.length !== 3) throw new AccessDenied('malformed token');
  const [h, p, sig] = parts as [string, string, string];
  const header = b64urlJson(h);
  const headerAlg = ownProp(header, 'alg');
  const headerKid = ownProp(header, 'kid');
  const headerCrit = ownProp(header, 'crit');
  if (
    headerAlg !== 'RS256' ||
    typeof headerKid !== 'string' ||
    headerKid.length === 0 ||
    headerCrit !== undefined
  ) {
    throw new AccessDenied('unsupported token');
  }
  const signature = b64urlBytes(sig);
  const claims = b64urlJson(p);
  const issuer = `https://${teamDomain}`;
  // Claims first: they are cheap, and a token for another app never costs a key fetch.
  // They count only once the signature below checks out.
  const rawAud = ownProp(claims, 'aud');
  const auds = Array.isArray(rawAud) ? rawAud : [rawAud];
  if (!auds.includes(expectedAud)) throw new AccessDenied('wrong audience');
  if (ownProp(claims, 'iss') !== issuer) throw new AccessDenied('wrong issuer');
  const nowS = now / 1000;
  const claimExp = ownProp(claims, 'exp');
  if (typeof claimExp !== 'number' || !Number.isFinite(claimExp) || claimExp + SKEW_S < nowS) {
    throw new AccessDenied('expired');
  }
  const claimNbf = ownProp(claims, 'nbf');
  if (claimNbf !== undefined) {
    if (typeof claimNbf !== 'number' || !Number.isFinite(claimNbf)) {
      throw new AccessDenied('malformed token');
    }
    if (claimNbf - SKEW_S > nowS) {
      throw new AccessDenied('not yet valid');
    }
  }
  const key = await keyFor(
    headerKid,
    `${issuer}/cdn-cgi/access/certs`,
    now,
    resolvedOpts.fetchKeys ?? defaultFetchKeys,
  );
  if (!key) throw new AccessDenied('unknown signing key');
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    signature,
    new TextEncoder().encode(`${h}.${p}`),
  );
  if (!ok) throw new AccessDenied('bad signature');

  const claimEmail = ownProp(claims, 'email');
  const claimCommonName = ownProp(claims, 'common_name');
  const claimSub = ownProp(claims, 'sub');
  return {
    email: typeof claimEmail === 'string' ? claimEmail : '',
    serviceToken: typeof claimCommonName === 'string' ? claimCommonName : '',
    sub: typeof claimSub === 'string' ? claimSub : '',
  };
}
