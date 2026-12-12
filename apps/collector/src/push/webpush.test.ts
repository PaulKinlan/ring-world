// The Web Push crypto, checked against an independent reading of the RFCs with node:crypto:
// a browser's side of RFC 8291 decrypts what the Worker encrypts, and the VAPID token
// (RFC 8292) verifies against the public key the Worker serves.
import {
  createDecipheriv,
  createECDH,
  createHmac,
  createPublicKey,
  hkdfSync,
  verify,
} from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  base64UrlDecode,
  base64UrlEncode,
  encryptPushPayload,
  importVapidKeys,
  sendPush,
  VAPID_TOKEN_LIFETIME_S,
  vapidAuthorization,
} from './webpush.ts';

async function makeVapidSecret(): Promise<string> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  return JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
}

/** A browser's half of a push subscription. */
function makeBrowser() {
  const ecdh = createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const p256dh = new Uint8Array(new ArrayBuffer(65));
  p256dh.set(ecdh.getPublicKey());
  return { ecdh, auth, p256dh };
}

/** RFC 8291 section 3.4 and RFC 8188 section 2, as the receiving browser does it. */
function decrypt(body: Uint8Array, browser: ReturnType<typeof makeBrowser>): string {
  const salt = body.subarray(0, 16);
  const recordSize = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idLen = body[20] ?? 0;
  const serverPublic = body.subarray(21, 21 + idLen);
  const sealed = body.subarray(21 + idLen);
  expect(recordSize).toBe(4096);
  expect(idLen).toBe(65);
  const shared = browser.ecdh.computeSecret(serverPublic);
  const prkKey = createHmac('sha256', browser.auth).update(shared).digest();
  const keyInfo = Buffer.concat([
    Buffer.from('WebPush: info\0'),
    browser.ecdh.getPublicKey(),
    serverPublic,
    Buffer.from([1]),
  ]);
  const ikm = createHmac('sha256', prkKey).update(keyInfo).digest();
  const cek = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: aes128gcm\0', 16));
  const nonce = Buffer.from(hkdfSync('sha256', ikm, salt, 'Content-Encoding: nonce\0', 12));
  const decipher = createDecipheriv('aes-128-gcm', cek, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  const plain = Buffer.concat([
    decipher.update(sealed.subarray(0, sealed.length - 16)),
    decipher.final(),
  ]);
  expect(plain[plain.length - 1]).toBe(2);
  return plain.subarray(0, plain.length - 1).toString('utf8');
}

describe('web push crypto', () => {
  it('encrypts a message only the subscribed browser can read (RFC 8291)', async () => {
    const browser = makeBrowser();
    const text = JSON.stringify({ title: 'Amber Hollow', body: 'Eclipse over your camp soon.' });
    const body = await encryptPushPayload(new TextEncoder().encode(text), browser);
    expect(decrypt(body, browser)).toBe(text);
    // A fresh key and salt every time: the same text never encrypts the same way twice.
    const again = await encryptPushPayload(new TextEncoder().encode(text), browser);
    expect(base64UrlEncode(again)).not.toBe(base64UrlEncode(body));
    expect(decrypt(again, browser)).toBe(text);
  });

  it('refuses keys that are not a P-256 point and a 16 byte secret', async () => {
    const browser = makeBrowser();
    const short = new Uint8Array(new ArrayBuffer(8));
    await expect(
      encryptPushPayload(new Uint8Array(1), { p256dh: browser.p256dh, auth: short }),
    ).rejects.toThrow();
    await expect(
      encryptPushPayload(new Uint8Array(1), { p256dh: short, auth: browser.auth }),
    ).rejects.toThrow();
  });

  it('signs a token the served public key verifies (RFC 8292)', async () => {
    const secret = await makeVapidSecret();
    const keys = await importVapidKeys(secret);
    if (!keys) throw new Error('keys did not import');
    const publicRaw = base64UrlDecode(keys.publicKey);
    expect(publicRaw?.byteLength).toBe(65);
    expect(publicRaw?.[0]).toBe(4);

    const nowMs = 1_800_000_000_000;
    const header = await vapidAuthorization(
      keys,
      'https://fcm.googleapis.com',
      'https://arcward.app',
      nowMs,
    );
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
    if (!match) throw new Error(`unexpected header ${header}`);
    const [, h, c, sig, k] = match as unknown as [string, string, string, string, string];
    expect(k).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(h, 'base64url').toString())).toEqual({
      typ: 'JWT',
      alg: 'ES256',
    });
    expect(JSON.parse(Buffer.from(c, 'base64url').toString())).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: nowMs / 1000 + VAPID_TOKEN_LIFETIME_S,
      sub: 'https://arcward.app',
    });
    expect(VAPID_TOKEN_LIFETIME_S).toBeLessThanOrEqual(24 * 3600);
    const jwk = JSON.parse(secret) as { x: string; y: string };
    const publicKey = createPublicKey({
      key: { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y },
      format: 'jwk',
    });
    const ok = verify(
      'sha256',
      Buffer.from(`${h}.${c}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(sig, 'base64url'),
    );
    expect(ok).toBe(true);
  });

  it('reads no key from a missing, malformed or wrong-curve secret', async () => {
    expect(await importVapidKeys(undefined)).toBeNull();
    expect(await importVapidKeys('')).toBeNull();
    expect(await importVapidKeys('not json')).toBeNull();
    expect(await importVapidKeys('{"kty":"EC","crv":"P-384","x":"a","y":"b","d":"c"}')).toBeNull();
    expect(await importVapidKeys('{"kty":"EC","crv":"P-256","x":"a","y":"b","d":"c"}')).toBeNull();
  });

  it('posts the encrypted body with the headers push services require', async () => {
    const keys = await importVapidKeys(await makeVapidSecret());
    if (!keys) throw new Error('keys did not import');
    const browser = makeBrowser();
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const result = await sendPush(
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        keys: browser,
        payload: { body: 'hello' },
        ttlS: 900,
      },
      keys,
      'https://arcward.app',
      Date.now(),
      fetcher,
    );
    expect(result).toEqual({ ok: true, status: 201 });
    expect(calls).toHaveLength(1);
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['Content-Encoding']).toBe('aes128gcm');
    expect(headers.TTL).toBe('900');
    expect(headers.Authorization).toMatch(/^vapid t=/);
    expect(decrypt(calls[0]?.init.body as Uint8Array, browser)).toBe('{"body":"hello"}');
  });

  it('reports a dropped subscription as gone, and other failures as not gone', async () => {
    const keys = await importVapidKeys(await makeVapidSecret());
    if (!keys) throw new Error('keys did not import');
    const browser = makeBrowser();
    const message = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: browser,
      payload: {},
      ttlS: 1,
    };
    const answering = (status: number) =>
      (async () => new Response(null, { status })) as unknown as typeof fetch;
    const at = Date.now();
    expect(await sendPush(message, keys, 'https://arcward.app', at, answering(410))).toEqual({
      ok: false,
      status: 410,
      gone: true,
    });
    expect(await sendPush(message, keys, 'https://arcward.app', at, answering(404))).toMatchObject({
      gone: true,
    });
    expect(await sendPush(message, keys, 'https://arcward.app', at, answering(500))).toMatchObject({
      ok: false,
      gone: false,
    });
    const throwing = (async () => {
      throw new Error('network');
    }) as unknown as typeof fetch;
    expect(await sendPush(message, keys, 'https://arcward.app', at, throwing)).toEqual({
      ok: false,
      status: 0,
      gone: false,
    });
  });
});
