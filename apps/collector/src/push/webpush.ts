// Web Push with nothing but WebCrypto (task collector-push-schedule, #4906): the signed
// "who is sending" token (VAPID, RFC 8292) and the encrypted message body (RFC 8291,
// `aes128gcm` from RFC 8188). The signing key is a Worker secret; it is never in the repo.

const encoder = new TextEncoder();

export function base64UrlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Decodes base64url (or plain base64); null when the text is not valid. */
export function base64UrlDecode(text: string): Uint8Array<ArrayBuffer> | null {
  if (typeof text !== 'string' || !/^[A-Za-z0-9_\-+/]*={0,2}$/.test(text)) return null;
  try {
    const raw = atob(text.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, ''));
    const out = new Uint8Array(new ArrayBuffer(raw.length));
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  let size = 0;
  for (const p of parts) size += p.byteLength;
  const out = new Uint8Array(new ArrayBuffer(size));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

/** The server's signing key pair, read once from the Worker secret. */
export interface VapidKeys {
  readonly privateKey: CryptoKey;
  /** The public key as browsers want it: 65 bytes, base64url. */
  readonly publicKey: string;
}

interface EcJwk {
  kty?: unknown;
  crv?: unknown;
  x?: unknown;
  y?: unknown;
  d?: unknown;
}

/**
 * Reads the signing key from the secret's text: a P-256 private key as a JWK (JSON with
 * `kty`, `crv`, `x`, `y`, `d`). Returns null when the secret is missing or not such a key.
 */
export async function importVapidKeys(secret: string | undefined): Promise<VapidKeys | null> {
  if (typeof secret !== 'string' || secret.length === 0 || secret.length > 2048) return null;
  let jwk: EcJwk;
  try {
    jwk = JSON.parse(secret) as EcJwk;
  } catch {
    return null;
  }
  if (jwk === null || typeof jwk !== 'object') return null;
  if (jwk.kty !== 'EC' || jwk.crv !== 'P-256') return null;
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string' || typeof jwk.d !== 'string') {
    return null;
  }
  const x = base64UrlDecode(jwk.x);
  const y = base64UrlDecode(jwk.y);
  if (!x || !y || x.byteLength !== 32 || y.byteLength !== 32) return null;
  try {
    const privateKey = await crypto.subtle.importKey(
      'jwk',
      { kty: 'EC', crv: 'P-256', x: jwk.x, y: jwk.y, d: jwk.d, ext: false },
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['sign'],
    );
    return { privateKey, publicKey: base64UrlEncode(concat(new Uint8Array([4]), x, y)) };
  } catch {
    return null;
  }
}

/** How long a signed token is good for. Push services refuse more than 24 hours. */
export const VAPID_TOKEN_LIFETIME_S = 12 * 3600;

/** The `Authorization` header value for one push service origin. */
export async function vapidAuthorization(
  keys: VapidKeys,
  audience: string,
  subject: string,
  nowMs: number,
): Promise<string> {
  const header = base64UrlEncode(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = base64UrlEncode(
    encoder.encode(
      JSON.stringify({
        aud: audience,
        exp: Math.floor(nowMs / 1000) + VAPID_TOKEN_LIFETIME_S,
        sub: subject,
      }),
    ),
  );
  const signature = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    keys.privateKey,
    encoder.encode(`${header}.${claims}`),
  );
  const token = `${header}.${claims}.${base64UrlEncode(new Uint8Array(signature))}`;
  return `vapid t=${token}, k=${keys.publicKey}`;
}

async function hkdf(
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info },
    key,
    bytes * 8,
  );
  return new Uint8Array(bits);
}

/** The two keys a browser hands out with a push subscription, decoded. */
export interface SubscriptionKeys {
  /** The browser's public key: 65 bytes, uncompressed P-256. */
  readonly p256dh: Uint8Array<ArrayBuffer>;
  /** The shared secret: 16 bytes. */
  readonly auth: Uint8Array<ArrayBuffer>;
}

const RECORD_SIZE = 4096;
/** The most plain text one record holds (record size less header, tag and padding byte). */
export const MAX_PUSH_PLAINTEXT_BYTES = 3000;

/** Encrypts `plaintext` so that only the subscribed browser can read it (RFC 8291). */
export async function encryptPushPayload(
  plaintext: Uint8Array,
  keys: SubscriptionKeys,
): Promise<Uint8Array<ArrayBuffer>> {
  if (keys.p256dh.byteLength !== 65 || keys.p256dh[0] !== 4 || keys.auth.byteLength !== 16) {
    throw new Error('bad subscription keys');
  }
  if (plaintext.byteLength > MAX_PUSH_PLAINTEXT_BYTES) throw new Error('payload too large');
  const browserKey = await crypto.subtle.importKey(
    'raw',
    keys.p256dh,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const ours = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const ourPublic = new Uint8Array(
    (await crypto.subtle.exportKey('raw', ours.publicKey)) as ArrayBuffer,
  );
  const shared = new Uint8Array(
    await crypto.subtle.deriveBits({ name: 'ECDH', public: browserKey }, ours.privateKey, 256),
  );
  const ikm = await hkdf(
    keys.auth,
    shared,
    concat(encoder.encode('WebPush: info\0'), keys.p256dh, ourPublic),
    32,
  );
  const salt = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(16)));
  const contentKey = await hkdf(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12);
  const aes = await crypto.subtle.importKey('raw', contentKey, 'AES-GCM', false, ['encrypt']);
  // One record: the text, then 0x02 to mark it as the last record.
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce },
      aes,
      concat(plaintext, new Uint8Array([2])),
    ),
  );
  const header = new Uint8Array(new ArrayBuffer(21));
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = ourPublic.byteLength;
  return concat(header, ourPublic, sealed);
}

export interface PushMessage {
  readonly endpoint: string;
  readonly keys: SubscriptionKeys;
  /** The JSON the service worker reads. */
  readonly payload: unknown;
  /** How long the push service may hold the message for an offline device, seconds. */
  readonly ttlS: number;
}

export type PushSendResult =
  | { readonly ok: true; readonly status: number }
  /** `gone`: the browser unsubscribed; the subscription should be deleted. */
  | { readonly ok: false; readonly status: number; readonly gone: boolean };

/** Sends one message to a push service. Never throws for a refused or failed request. */
export async function sendPush(
  message: PushMessage,
  vapid: VapidKeys,
  subject: string,
  nowMs: number,
  fetcher: typeof fetch = fetch,
): Promise<PushSendResult> {
  let audience: string;
  try {
    audience = new URL(message.endpoint).origin;
  } catch {
    return { ok: false, status: 0, gone: true };
  }
  try {
    const body = await encryptPushPayload(
      encoder.encode(JSON.stringify(message.payload)),
      message.keys,
    );
    const res = await fetcher(message.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidAuthorization(vapid, audience, subject, nowMs),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(Math.max(0, Math.floor(message.ttlS))),
        Urgency: 'normal',
      },
      body,
    });
    await res.body?.cancel().catch(() => {});
    if (res.status >= 200 && res.status < 300) return { ok: true, status: res.status };
    return { ok: false, status: res.status, gone: res.status === 404 || res.status === 410 };
  } catch {
    return { ok: false, status: 0, gone: false };
  }
}
