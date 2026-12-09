// Verifies Cloudflare Access application tokens (decision
// `2026-12-08-admin-behind-cloudflare-access`). Access puts a signed JWT in the
// `Cf-Access-Jwt-Assertion` header of every request it lets through. Checking it here as
// well means the admin cannot be reached on hostnames Access does not cover
// (workers.dev, preview URLs). No dependency: WebCrypto does RS256.

export const ACCESS_JWT_HEADER = 'Cf-Access-Jwt-Assertion';

/** Clock skew allowed on `exp` and `nbf`, seconds. */
const SKEW_S = 60;
/** How long fetched signing keys are trusted before they are fetched again. */
const CERTS_TTL_MS = 60 * 60 * 1000;
const MAX_JWT_BYTES = 8192;
const MAX_JWKS_KEYS = 64;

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
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    throw new AccessDenied('certs: invalid JSON');
  }
  const keys =
    typeof body === 'object' && body !== null ? (body as { keys?: unknown }).keys : undefined;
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
    if (
      !jwk ||
      typeof jwk !== 'object' ||
      jwk.kty !== 'RSA' ||
      typeof jwk.kid !== 'string' ||
      !jwk.kid
    ) {
      continue;
    }
    if (jwk.use !== undefined && jwk.use !== 'sig') continue;
    if (jwk.alg !== undefined && jwk.alg !== 'RS256') continue;
    if (Array.isArray(jwk.key_ops) && !jwk.key_ops.includes('verify')) continue;
    const { kid, ...material } = jwk;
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
  if (!teamDomain || /[\s/@?#:]/u.test(teamDomain) || !config.aud.trim()) {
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
  if (
    header.alg !== 'RS256' ||
    typeof header.kid !== 'string' ||
    header.kid.length === 0 ||
    header.crit !== undefined
  ) {
    throw new AccessDenied('unsupported token');
  }
  const signature = b64urlBytes(sig);
  const claims = b64urlJson(p);
  const issuer = `https://${teamDomain}`;
  // Claims first: they are cheap, and a token for another app never costs a key fetch.
  // They count only once the signature below checks out.
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(config.aud)) throw new AccessDenied('wrong audience');
  if (claims.iss !== issuer) throw new AccessDenied('wrong issuer');
  const nowS = now / 1000;
  if (
    typeof claims.exp !== 'number' ||
    !Number.isFinite(claims.exp) ||
    claims.exp + SKEW_S < nowS
  ) {
    throw new AccessDenied('expired');
  }
  if (claims.nbf !== undefined) {
    if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf)) {
      throw new AccessDenied('malformed token');
    }
    if (claims.nbf - SKEW_S > nowS) {
      throw new AccessDenied('not yet valid');
    }
  }
  const key = await keyFor(
    header.kid,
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

  return {
    email: typeof claims.email === 'string' ? claims.email : '',
    serviceToken: typeof claims.common_name === 'string' ? claims.common_name : '',
    sub: typeof claims.sub === 'string' ? claims.sub : '',
  };
}
