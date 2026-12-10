// Access JWT verification (task admin-dashboard) with a locally generated RS256 key.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AccessDenied, clearAccessKeyCache, type Jwk, verifyAccessJwt } from './lib/access.ts';

const TEAM = 'team.cloudflareaccess.com';
const AUD = 'aud-tag-123';
const NOW = 1_800_000_000_000;
let priv: CryptoKey;
let jwks: Jwk[];
let otherPriv: CryptoKey;

const b64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));

async function sign(claims: Record<string, unknown>, key = priv, kid = 'k1', alg = 'RS256') {
  const input = `${enc({ alg, kid, typ: 'JWT' })}.${enc(claims)}`;
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(input));
  return `${input}.${b64url(new Uint8Array(sig))}`;
}

async function rsa() {
  return (await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )) as CryptoKeyPair;
}

const good = () => ({
  aud: [AUD],
  iss: `https://${TEAM}`,
  email: 'paul@example.com',
  sub: 'u1',
  exp: NOW / 1000 + 600,
  nbf: NOW / 1000 - 10,
});

let fetches = 0;
const verify = (token: string) =>
  verifyAccessJwt(
    token,
    { teamDomain: TEAM, aud: AUD },
    {
      now: NOW,
      fetchKeys: async (url) => {
        fetches++;
        expect(url).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
        return jwks;
      },
    },
  );

beforeAll(async () => {
  const pair = await rsa();
  priv = pair.privateKey;
  jwks = [{ ...((await crypto.subtle.exportKey('jwk', pair.publicKey)) as JsonWebKey), kid: 'k1' }];
  otherPriv = (await rsa()).privateKey;
});
beforeEach(() => {
  clearAccessKeyCache();
  fetches = 0;
});

describe('verifyAccessJwt', () => {
  it('accepts a good token and caches the keys', async () => {
    expect(await verify(await sign(good()))).toEqual({
      email: 'paul@example.com',
      serviceToken: '',
      sub: 'u1',
    });
    await verify(await sign(good()));
    expect(fetches).toBe(1);
  });

  it('reads a service token client id', async () => {
    const id = await verify(await sign({ ...good(), email: undefined, common_name: 'abc.access' }));
    expect(id.serviceToken).toBe('abc.access');
  });

  it.each([
    ['wrong audience', { aud: ['other'] }],
    ['wrong issuer', { iss: 'https://evil.cloudflareaccess.com' }],
    ['expired', { exp: NOW / 1000 - 3600 }],
    ['not yet valid', { nbf: NOW / 1000 + 3600 }],
  ])('rejects %s', async (reason, patch) => {
    await expect(verify(await sign({ ...good(), ...patch }))).rejects.toThrow(reason);
  });

  it('rejects a signature from another key', async () => {
    await expect(verify(await sign(good(), otherPriv))).rejects.toThrow('bad signature');
  });

  it('rejects an unknown key id after refetching', async () => {
    await expect(verify(await sign(good(), priv, 'k9'))).rejects.toThrow('unknown signing key');
    expect(fetches).toBe(1);
  });

  it('refetches keys for an unknown kid at most once a minute, sharing one request', async () => {
    await verify(await sign(good()));
    expect(fetches).toBe(1);
    const forged = await sign(good(), otherPriv, 'k9');
    await Promise.all(
      [verify(forged), verify(forged), verify(forged)].map((p) => p.catch(() => {})),
    );
    expect(fetches).toBe(1);
    clearAccessKeyCache();
    fetches = 0;
    await Promise.all([verify(forged), verify(forged)].map((p) => p.catch(() => {})));
    expect(fetches).toBe(1);
  });

  it('fetches no keys for a token for another app', async () => {
    await expect(verify(await sign({ ...good(), aud: ['other'] }, priv, 'k9'))).rejects.toThrow(
      'wrong audience',
    );
    expect(fetches).toBe(0);
  });

  it('denies, never throws otherwise, on malformed parts', async () => {
    const [, p, s] = (await sign(good())).split('.');
    const nul = b64url(new TextEncoder().encode('null'));
    await expect(verify(`${nul}.${p}.${s}`)).rejects.toBeInstanceOf(AccessDenied);
    const [h] = (await sign(good())).split('.');
    await expect(verify(`${h}.${nul}.${s}`)).rejects.toBeInstanceOf(AccessDenied);
    await expect(verify(`${h}.${p}.a+b/c=`)).rejects.toBeInstanceOf(AccessDenied);
    await expect(verify(`${h}.${p}.a`)).rejects.toBeInstanceOf(AccessDenied);
  });

  it('rejects other algorithms and junk', async () => {
    await expect(verify(await sign(good(), priv, 'k1', 'none'))).rejects.toBeInstanceOf(
      AccessDenied,
    );
    await expect(verify('a.b')).rejects.toBeInstanceOf(AccessDenied);
    await expect(verify('!!.??.##')).rejects.toBeInstanceOf(AccessDenied);
  });

  it('rejects a tampered payload', async () => {
    const [h, , s] = (await sign(good())).split('.');
    await expect(verify(`${h}.${enc({ ...good(), email: 'x@y' })}.${s}`)).rejects.toThrow(
      'bad signature',
    );
  });

  it('cancels response body when default JWKS fetch returns non-OK (#680)', async () => {
    let cancelled = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(
        new ReadableStream({
          cancel() {
            cancelled = true;
          },
        }),
        { status: 503 },
      )) as typeof fetch;
    try {
      await expect(
        verifyAccessJwt(await sign(good()), { teamDomain: TEAM, aud: AUD }, { now: NOW }),
      ).rejects.toThrow('certs: HTTP 503');
      expect(cancelled).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('skips non-signing or malformed JWKs without breaking valid signing keys (#901)', async () => {
    const mixed: Jwk[] = [
      { kty: 'RSA', kid: 'enc-1', use: 'enc', n: 'bad', e: 'AQAB' },
      { kty: 'RSA', kid: 'corrupt-1', n: '!!!', e: 'AQAB' },
      ...jwks,
    ];
    const id = await verifyAccessJwt(
      await sign(good()),
      { teamDomain: TEAM, aud: AUD },
      { now: NOW, fetchKeys: async () => mixed },
    );
    expect(id.email).toBe('paul@example.com');
  });

  it('turns default JWKS network and malformed JSON failures into AccessDenied (#901)', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () => {
        throw new TypeError('network down');
      }) as typeof fetch;
      await expect(
        verifyAccessJwt(await sign(good()), { teamDomain: TEAM, aud: AUD }, { now: NOW }),
      ).rejects.toBeInstanceOf(AccessDenied);

      clearAccessKeyCache();
      globalThis.fetch = (async () => new Response('not-json', { status: 200 })) as typeof fetch;
      await expect(
        verifyAccessJwt(await sign(good()), { teamDomain: TEAM, aud: AUD }, { now: NOW }),
      ).rejects.toBeInstanceOf(AccessDenied);

      clearAccessKeyCache();
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ keys: 'bad' }), { status: 200 })) as typeof fetch;
      await expect(
        verifyAccessJwt(await sign(good()), { teamDomain: TEAM, aud: AUD }, { now: NOW }),
      ).rejects.toBeInstanceOf(AccessDenied);
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it('rejects oversized tokens, crit headers, non-numeric nbf, invalid clocks, and mismatched alg JWKs', async () => {
    await expect(verify('a'.repeat(9000))).rejects.toThrow('malformed token');
    expect(fetches).toBe(0);

    const badClock = verifyAccessJwt(
      await sign(good()),
      { teamDomain: TEAM, aud: AUD },
      { now: Number.NaN, fetchKeys: async () => jwks },
    );
    await expect(badClock).rejects.toThrow('invalid clock');

    const critHeader = enc({ alg: 'RS256', kid: 'k1', crit: ['exp'] });
    const [, p, s] = (await sign(good())).split('.');
    await expect(verify(`${critHeader}.${p}.${s}`)).rejects.toThrow('unsupported token');

    await expect(verify(await sign({ ...good(), nbf: '9999999999' }))).rejects.toThrow(
      'malformed token',
    );

    const mismatchKey: Jwk = { ...(jwks[0] as Jwk), kid: 'k1', alg: 'PS256' };
    clearAccessKeyCache();
    await expect(
      verifyAccessJwt(
        await sign(good()),
        { teamDomain: TEAM, aud: AUD },
        { now: NOW, fetchKeys: async () => [mismatchKey] },
      ),
    ).rejects.toThrow('unknown signing key');
  });

  it('fails closed with AccessDenied on non-finite clock, invalid nbf, empty kid, nullish config/token, and malformed JWKS', async () => {
    const expired = await sign({ ...good(), exp: NOW / 1000 - 3600 });
    await expect(
      verifyAccessJwt(
        expired,
        { teamDomain: TEAM, aud: AUD },
        { now: Number.NaN, fetchKeys: async () => jwks },
      ),
    ).rejects.toThrow(AccessDenied);
    await expect(
      verifyAccessJwt(
        expired,
        { teamDomain: TEAM, aud: AUD },
        { now: Number.POSITIVE_INFINITY, fetchKeys: async () => jwks },
      ),
    ).rejects.toThrow(AccessDenied);

    const badNbf = await sign({ ...good(), nbf: '2099-01-01' });
    await expect(verify(badNbf)).rejects.toBeInstanceOf(AccessDenied);

    const emptyKid = await sign(good(), priv, '');
    await expect(verify(emptyKid)).rejects.toBeInstanceOf(AccessDenied);

    await expect(
      verifyAccessJwt(null as unknown as string, { teamDomain: TEAM, aud: AUD }, { now: NOW }),
    ).rejects.toBeInstanceOf(AccessDenied);
    await expect(
      verifyAccessJwt(await sign(good()), null as unknown as { teamDomain: string; aud: string }),
    ).rejects.toBeInstanceOf(AccessDenied);
    await expect(
      verifyAccessJwt(await sign(good()), { teamDomain: 'bad/host', aud: AUD }, { now: NOW }),
    ).rejects.toBeInstanceOf(AccessDenied);
    await expect(
      verifyAccessJwt(await sign(good()), { teamDomain: TEAM, aud: '  ' }, { now: NOW }),
    ).rejects.toBeInstanceOf(AccessDenied);

    // Nullish entries or non-array custom fetchKeys never crash with TypeError.
    const idWithNullJwk = await verifyAccessJwt(
      await sign(good()),
      { teamDomain: TEAM, aud: AUD },
      { now: NOW, fetchKeys: async () => [null as unknown as Jwk, ...jwks] },
    );
    expect(idWithNullJwk.email).toBe('paul@example.com');

    clearAccessKeyCache();
    await expect(
      verifyAccessJwt(
        await sign(good()),
        { teamDomain: TEAM, aud: AUD },
        { now: NOW, fetchKeys: async () => null as unknown as Jwk[] },
      ),
    ).rejects.toBeInstanceOf(AccessDenied);

    // Trimmed config.aud secret matches cleanly, and oversized JWKS responses fail closed with AccessDenied.
    clearAccessKeyCache();
    const trimmedId = await verifyAccessJwt(
      await sign(good()),
      { teamDomain: ` ${TEAM} `, aud: `  ${AUD}\n` },
      { now: NOW, fetchKeys: async () => jwks },
    );
    expect(trimmedId.email).toBe('paul@example.com');

    clearAccessKeyCache();
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ keys: [], pad: 'x'.repeat(200_000) }), {
        status: 200,
      })) as typeof fetch;
    try {
      await expect(
        verifyAccessJwt(await sign(good()), { teamDomain: TEAM, aud: AUD }, { now: NOW }),
      ).rejects.toThrow('certs: response too large');
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
