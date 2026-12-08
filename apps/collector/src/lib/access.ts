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
  const res = await fetch(url);
  if (!res.ok) throw new AccessDenied(`certs: HTTP ${res.status}`);
  const body = (await res.json()) as { keys?: Jwk[] };
  return body.keys ?? [];
};

/** Signing keys per certs URL, shared by requests in one isolate. */
const cache = new Map<string, { at: number; keys: Map<string, CryptoKey> }>();

/** Forgets cached keys (tests). */
export function clearAccessKeyCache(): void {
  cache.clear();
}

async function importKeys(jwks: Jwk[]): Promise<Map<string, CryptoKey>> {
  const out = new Map<string, CryptoKey>();
  for (const jwk of jwks) {
    if (jwk.kty !== 'RSA' || !jwk.kid) continue;
    const { kid, ...material } = jwk;
    const key = await crypto.subtle.importKey(
      'jwk',
      { ...material, alg: 'RS256', ext: true },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    out.set(kid, key);
  }
  return out;
}

async function keyFor(kid: string, url: string, now: number, fetchKeys: FetchKeys) {
  const hit = cache.get(url);
  if (hit && now - hit.at < CERTS_TTL_MS && hit.keys.has(kid)) return hit.keys.get(kid);
  // Unknown kid or stale: fetch again (Access rotates keys).
  const keys = await importKeys(await fetchKeys(url));
  cache.set(url, { at: now, keys });
  return keys.get(kid);
}

function b64urlBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(s: string): Record<string, unknown> {
  try {
    return JSON.parse(new TextDecoder().decode(b64urlBytes(s))) as Record<string, unknown>;
  } catch {
    throw new AccessDenied('malformed token');
  }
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
  const now = opts.now ?? Date.now();
  const parts = token.split('.');
  if (parts.length !== 3) throw new AccessDenied('malformed token');
  const [h, p, sig] = parts as [string, string, string];
  const header = b64urlJson(h);
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') {
    throw new AccessDenied('unsupported token');
  }
  const issuer = `https://${config.teamDomain}`;
  const key = await keyFor(
    header.kid,
    `${issuer}/cdn-cgi/access/certs`,
    now,
    opts.fetchKeys ?? defaultFetchKeys,
  );
  if (!key) throw new AccessDenied('unknown signing key');
  const ok = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    b64urlBytes(sig),
    new TextEncoder().encode(`${h}.${p}`),
  );
  if (!ok) throw new AccessDenied('bad signature');

  const claims = b64urlJson(p);
  const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!auds.includes(config.aud)) throw new AccessDenied('wrong audience');
  if (claims.iss !== issuer) throw new AccessDenied('wrong issuer');
  const nowS = now / 1000;
  if (typeof claims.exp !== 'number' || claims.exp + SKEW_S < nowS) {
    throw new AccessDenied('expired');
  }
  if (typeof claims.nbf === 'number' && claims.nbf - SKEW_S > nowS) {
    throw new AccessDenied('not yet valid');
  }
  return {
    email: typeof claims.email === 'string' ? claims.email : '',
    serviceToken: typeof claims.common_name === 'string' ? claims.common_name : '',
    sub: typeof claims.sub === 'string' ? claims.sub : '',
  };
}
