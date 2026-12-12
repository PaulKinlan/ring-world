// The push routes in the real Worker runtime (task collector-push-schedule, #4906): the
// router reaches them, the migration applies, and the signing key imports in workerd.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { startTestWorker, type TestWorker } from '../test/worker.ts';
import { base64UrlEncode } from './webpush.ts';

let worker: TestWorker;
let secret: string;

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  secret = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
  worker = await startTestWorker({ PUSH_VAPID_PRIVATE_KEY: secret });
});

afterAll(async () => {
  await worker?.dispose();
});

function send(method: string, path: string, body: unknown): Promise<Response> {
  return worker.fetch(path, {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('push routes in the Worker', () => {
  it('serves the public key that matches the secret, and never the secret', async () => {
    const res = await worker.fetch('/_/push/key');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const { publicKey } = (await res.json()) as { publicKey: string };
    const jwk = JSON.parse(secret) as { x: string; y: string; d: string };
    const x = Buffer.from(jwk.x, 'base64url');
    const y = Buffer.from(jwk.y, 'base64url');
    expect(publicKey).toBe(base64UrlEncode(new Uint8Array([4, ...x, ...y])));
    expect(publicKey).not.toContain(jwk.d);
  });

  it('subscribes, schedules, refuses free text and a seventh alert, and cleans up', async () => {
    const browser = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
      'deriveBits',
    ])) as CryptoKeyPair;
    const p256dh = base64UrlEncode(
      new Uint8Array((await crypto.subtle.exportKey('raw', browser.publicKey)) as ArrayBuffer),
    );
    const auth = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
    const endpoint = 'https://fcm.googleapis.com/fcm/send/worker-test';

    const sub = await send('POST', '/_/push/subscribe', { endpoint, keys: { p256dh, auth } });
    expect(sub.status).toBe(201);

    const atMs = Date.now() + 3_600_000;
    const base = {
      endpoint,
      auth,
      atMs,
      template: 'eclipse',
      ring: 'amber-hollow',
      place: { kind: 'camp' },
    };
    expect((await send('POST', '/_/push/schedule', { ...base, text: 'free text' })).status).toBe(
      400,
    );
    for (let i = 0; i < 6; i++) {
      const res = await send('POST', '/_/push/schedule', { ...base, atMs: atMs + i });
      expect(res.status).toBe(201);
      expect(((await res.json()) as { text: string }).text).toBe('Eclipse over your camp soon.');
    }
    expect((await send('POST', '/_/push/schedule', base)).status).toBe(409);
    expect(worker.query('SELECT id FROM push_alerts')).toHaveLength(6);

    const gone = await send('DELETE', '/_/push/subscription', { endpoint, auth });
    expect(gone.status).toBe(200);
    expect(worker.query('SELECT id FROM push_alerts')).toHaveLength(0);
    expect(worker.query('SELECT id FROM push_subscriptions')).toHaveLength(0);
  });
});
