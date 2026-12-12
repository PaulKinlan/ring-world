// Timed notifications (task collector-push-schedule, #4906): the limits, the fixed
// sentences, the once-only send and the clean-up, against the real migration in SQLite.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { handlePush, isPushPath } from './route.ts';
import { MAX_SENDS_PER_RUN, PUSH_CRON, runDuePush, STALE_AFTER_MS } from './sender.ts';
import { SUBSCRIPTION_IDLE_MS, saveSubscription } from './store.ts';
import {
  buildPushLine,
  MAX_PUSH_TEXT_LENGTH,
  PLACE_KINDS,
  PUSH_TEMPLATES,
  type PushTemplateId,
  parseGeneratedName,
  parseRingName,
} from './templates.ts';
import { createPushD1, type TestD1 } from './test-d1.ts';
import {
  MAX_AHEAD_MS,
  MAX_PENDING_PER_SUBSCRIPTION,
  MAX_SENDS_PER_DAY,
  parsePushEndpoint,
} from './validate.ts';
import { base64UrlEncode, importVapidKeys, type VapidKeys } from './webpush.ts';

const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
const MINUTE = 60_000;

interface Browser {
  readonly endpoint: string;
  readonly p256dh: string;
  readonly auth: string;
}

async function makeBrowser(name: string): Promise<Browser> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  return {
    endpoint: `https://fcm.googleapis.com/fcm/send/${name}`,
    p256dh: base64UrlEncode(raw),
    auth: base64UrlEncode(crypto.getRandomValues(new Uint8Array(16))),
  };
}

function makeSpy(deny = false) {
  const calls: string[] = [];
  const binding: RateLimit = {
    async limit({ key }) {
      calls.push(key);
      return { success: !deny };
    },
  };
  return { calls, binding };
}

let d1: TestD1;
let env: Env;
let vapid: VapidKeys;
let now = NOW;

function makeEnv(extra: Partial<Env> = {}): Env {
  return {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    OBS_DB: d1.db,
    ISOLATION_MODE: 'enforce',
    ENV: 'prod',
    ...extra,
  };
}

function call(method: string, path: string, body?: unknown, useEnv: Env = env): Promise<Response> {
  return handlePush(
    new Request(`https://arcward.app${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '203.0.113.7' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    useEnv,
    // Fresh limiters per call: these tests are about the stored limits, not request rate.
    { now: () => now, idLimiter: new RateLimiter(100, 1), ipLimiter: new RateLimiter(100, 1) },
  );
}

async function subscribe(b: Browser): Promise<Response> {
  return call('POST', '/_/push/subscribe', {
    endpoint: b.endpoint,
    expirationTime: null,
    keys: { p256dh: b.p256dh, auth: b.auth },
  });
}

function scheduleBody(b: Browser, atMs: number, over: Record<string, unknown> = {}) {
  return {
    endpoint: b.endpoint,
    auth: b.auth,
    atMs,
    template: 'eclipse',
    ring: 'amber-hollow',
    place: { kind: 'camp' },
    ...over,
  };
}

async function schedule(b: Browser, atMs: number, over: Record<string, unknown> = {}) {
  return call('POST', '/_/push/schedule', scheduleBody(b, atMs, over));
}

function recordingFetch(status = 201) {
  const calls: string[] = [];
  const fetcher = (async (url: string) => {
    calls.push(url);
    return new Response(null, { status });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

beforeEach(async () => {
  d1 = createPushD1();
  now = NOW;
  env = makeEnv();
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
    'sign',
    'verify',
  ])) as CryptoKeyPair;
  const keys = await importVapidKeys(
    JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey)),
  );
  if (!keys) throw new Error('test key did not import');
  vapid = keys;
});

afterEach(() => d1.close());

describe('the fixed sentences', () => {
  it('builds every template with every place it allows, within 120 characters', () => {
    let built = 0;
    for (const template of Object.keys(PUSH_TEMPLATES) as PushTemplateId[]) {
      for (const placeKind of PLACE_KINDS) {
        const line = buildPushLine({
          template,
          ring: 'a'.repeat(48),
          placeKind,
          placeName: placeKind === 'named' ? 'the Abcdefghijklm Heights' : null,
        });
        if (!line) continue;
        built += 1;
        expect(line.body.length).toBeLessThanOrEqual(MAX_PUSH_TEXT_LENGTH);
        expect(line.body).not.toContain('{');
        expect(line.path).toBe(`/r/${'a'.repeat(48)}`);
      }
    }
    // 7 place templates x 5 kinds of place, and 5 whole-ring templates.
    expect(built).toBe(7 * 5 + 5);
  });

  it('says what the design says it says', () => {
    expect(
      buildPushLine({
        template: 'eclipse',
        ring: 'amber-hollow',
        placeKind: 'camp',
        placeName: null,
      }),
    ).toEqual({
      title: 'Amber Hollow',
      body: 'Eclipse over your camp soon.',
      path: '/r/amber-hollow',
      tag: 'eclipse:amber-hollow',
    });
    expect(
      buildPushLine({
        template: 'migration',
        ring: 'amber-hollow',
        placeKind: 'named',
        placeName: 'the Sorvan Heights',
      })?.body,
    ).toBe('The migration reaches the Sorvan Heights soon.');
    expect(
      buildPushLine({
        template: 'season-spring-bloom',
        ring: 'amber-hollow',
        placeKind: 'ring',
        placeName: null,
      })?.body,
    ).toBe('Spring bloom begins on the ring.');
  });

  it('accepts only names shaped like generated ones', () => {
    for (const good of ['Mount Sorvan', 'the Kelda Narrows', 'Velo Point', 'Arran']) {
      expect(parseGeneratedName(good)).toBe(good);
    }
    for (const bad of [
      '',
      'x',
      'visit evil.example',
      'https://evil.example',
      'Call 555 0100',
      'Free <b>prizes</b>',
      'WIN NOW',
      'one two three four five',
      'Sorvan  Peak',
      ' Sorvan',
      'Sorvan\nPeak',
      'Sörvan Peak',
      'a'.repeat(29),
      42,
      null,
    ]) {
      expect(parseGeneratedName(bad)).toBeNull();
    }
  });

  it('accepts ring names only as addresses carry them', () => {
    expect(parseRingName('amber-hollow')).toBe('amber-hollow');
    for (const bad of ['Amber Hollow', 'amber_hollow', '', 'a/b', '../x', 'a'.repeat(49), 7]) {
      expect(parseRingName(bad)).toBeNull();
    }
  });
});

describe('push endpoints', () => {
  it('accepts known push services over https and nothing else', () => {
    for (const good of [
      'https://fcm.googleapis.com/fcm/send/abc:def',
      'https://updates.push.services.mozilla.com/wpush/v2/abc',
      'https://wns2-par02p.notify.windows.com/w/?token=abc',
      'https://web.push.apple.com/abc',
    ]) {
      expect(parsePushEndpoint(good)).toBe(good);
    }
    for (const bad of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://example.com/push',
      'https://fcm.googleapis.com.evil.example/x',
      'https://evil.example/?fcm.googleapis.com',
      'https://user:pass@fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://127.0.0.1/x',
      'https://arcward.app/_/push/schedule',
      `https://fcm.googleapis.com/${'a'.repeat(1100)}`,
      '',
      5,
    ]) {
      expect(parsePushEndpoint(bad)).toBeNull();
    }
  });
});

describe('subscribing and scheduling', () => {
  it('knows its own paths', () => {
    expect(isPushPath('/_/push/key')).toBe(true);
    expect(isPushPath('/_/pushy')).toBe(false);
  });

  it('serves the public signing key, or says notifications are not set up', async () => {
    expect((await call('GET', '/_/push/key')).status).toBe(503);
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const secret = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
    const res = await call(
      'GET',
      '/_/push/key',
      undefined,
      makeEnv({ PUSH_VAPID_PRIVATE_KEY: secret }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { publicKey: string };
    expect(body.publicKey).toMatch(/^B[\w-]{86}$/);
    // The answer carries the public half only.
    expect(JSON.stringify(body)).not.toContain((JSON.parse(secret) as { d: string }).d);
  });

  it('stores a subscription once and refreshes it after that', async () => {
    const b = await makeBrowser('one');
    const first = await subscribe(b);
    expect(first.status).toBe(201);
    expect(await first.json()).toMatchObject({
      ok: true,
      limits: { pending: MAX_PENDING_PER_SUBSCRIPTION, perDay: MAX_SENDS_PER_DAY },
    });
    now += MINUTE;
    expect((await subscribe(b)).status).toBe(200);
    const rows = d1.rows<{ seen_at: number; created_at: number }>(
      'SELECT seen_at, created_at FROM push_subscriptions',
    );
    expect(rows).toEqual([{ seen_at: NOW + MINUTE, created_at: NOW }]);
  });

  it('refuses a second claim on an endpoint with a different secret', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    const thief = { ...b, auth: (await makeBrowser('x')).auth };
    expect((await subscribe(thief)).status).toBe(403);
    expect((await schedule(thief, now + 10 * MINUTE)).status).toBe(403);
    expect(
      (await call('DELETE', '/_/push/subscription', { endpoint: b.endpoint, auth: thief.auth }))
        .status,
    ).toBe(200);
    expect(d1.rows('SELECT id FROM push_subscriptions')).toHaveLength(1);
  });

  it('refuses a subscription to a host that is not a push service', async () => {
    const b = await makeBrowser('one');
    const res = await subscribe({ ...b, endpoint: 'https://example.com/collect' });
    expect(res.status).toBe(400);
    expect(d1.rows('SELECT id FROM push_subscriptions')).toHaveLength(0);
  });

  it('schedules an alert and answers with the line it will send', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    const res = await schedule(b, now + 10 * MINUTE, {
      template: 'first-light',
      place: { kind: 'named', name: 'Mount Sorvan' },
    });
    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; text: string };
    expect(body.text).toBe('First light at Mount Sorvan soon.');
    expect(
      d1.rows('SELECT id, at_ms, template, ring, place_kind, place_name FROM push_alerts'),
    ).toEqual([
      {
        id: body.id,
        at_ms: now + 10 * MINUTE,
        template: 'first-light',
        ring: 'amber-hollow',
        place_kind: 'named',
        place_name: 'Mount Sorvan',
      },
    ]);
  });

  it('refuses free text however it is offered', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    const at = now + 10 * MINUTE;
    const attempts: Record<string, unknown>[] = [
      { text: 'Buy now at evil.example' },
      { title: 'Hello' },
      { body: 'Hello' },
      { template: 'Buy now at evil.example' },
      { template: 'constructor' },
      { place: { kind: 'named', name: 'visit evil.example' } },
      { place: { kind: 'named', name: 'Sorvan', text: 'extra' } },
      { place: { kind: 'camp', name: 'Mount Sorvan' } },
      { place: { kind: 'named' } },
      { place: { kind: 'ring' } },
      { template: 'season-turn', place: { kind: 'camp' } },
      { place: 'my camp' },
      { ring: 'Amber Hollow!' },
      { ring: 'a'.repeat(200) },
    ];
    for (const over of attempts) {
      const res = await schedule(b, at, over);
      expect(res.status, JSON.stringify(over)).toBe(400);
    }
    expect(d1.rows('SELECT id FROM push_alerts')).toHaveLength(0);
  });

  it('refuses times in the past, too soon, too far ahead or not whole numbers', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    for (const at of [now - MINUTE, now, now + 1000, now + MAX_AHEAD_MS + 1, 1.5, '1', null]) {
      expect((await schedule(b, at as number)).status).toBe(400);
    }
    expect((await schedule(b, now + MAX_AHEAD_MS)).status).toBe(201);
  });

  it('refuses a seventh pending alert, and takes one again after a cancel', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    const ids: string[] = [];
    for (let i = 0; i < MAX_PENDING_PER_SUBSCRIPTION; i++) {
      const res = await schedule(b, now + (10 + i) * MINUTE);
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { id: string }).id);
    }
    const over = await schedule(b, now + 60 * MINUTE);
    expect(over.status).toBe(409);
    expect(d1.rows('SELECT id FROM push_alerts')).toHaveLength(MAX_PENDING_PER_SUBSCRIPTION);

    // Another browser's limit is its own.
    const other = await makeBrowser('two');
    await subscribe(other);
    expect((await schedule(other, now + 10 * MINUTE)).status).toBe(201);

    const owner = { endpoint: b.endpoint, auth: b.auth };
    const cancel = await call('DELETE', `/_/push/schedule/${ids[0]}`, owner);
    expect(await cancel.json()).toEqual({ ok: true, deleted: true });
    expect(await (await call('DELETE', `/_/push/schedule/${ids[0]}`, owner)).json()).toEqual({
      ok: true,
      deleted: false,
    });
    expect((await schedule(b, now + 60 * MINUTE)).status).toBe(201);
  });

  it("does not cancel another subscription's alert", async () => {
    const a = await makeBrowser('one');
    const b = await makeBrowser('two');
    await subscribe(a);
    await subscribe(b);
    const id = ((await (await schedule(a, now + 10 * MINUTE)).json()) as { id: string }).id;
    const res = await call('DELETE', `/_/push/schedule/${id}`, {
      endpoint: b.endpoint,
      auth: b.auth,
    });
    expect(await res.json()).toEqual({ ok: true, deleted: false });
    expect(d1.rows('SELECT id FROM push_alerts')).toHaveLength(1);
    expect(
      (await call('DELETE', '/_/push/schedule/not-an-id', { endpoint: a.endpoint, auth: a.auth }))
        .status,
    ).toBe(404);
  });

  it("deleting a subscription deletes its alerts and nobody else's", async () => {
    const a = await makeBrowser('one');
    const b = await makeBrowser('two');
    await subscribe(a);
    await subscribe(b);
    await schedule(a, now + 10 * MINUTE);
    await schedule(a, now + 20 * MINUTE);
    await schedule(b, now + 10 * MINUTE);
    const res = await call('DELETE', '/_/push/subscription', {
      endpoint: a.endpoint,
      auth: a.auth,
    });
    expect(res.status).toBe(200);
    expect(d1.rows('SELECT endpoint FROM push_subscriptions')).toEqual([{ endpoint: b.endpoint }]);
    expect(d1.rows('SELECT id FROM push_alerts')).toHaveLength(1);
    // Deleting again is not an error.
    expect(
      (await call('DELETE', '/_/push/subscription', { endpoint: a.endpoint, auth: a.auth })).status,
    ).toBe(200);
  });

  it('answers 405, 413 and 400 for the wrong method, an oversized body and broken JSON', async () => {
    expect((await call('GET', '/_/push/schedule')).status).toBe(405);
    expect((await call('POST', '/_/push/key', {})).status).toBe(405);
    expect((await call('POST', '/_/push/subscribe', { pad: 'x'.repeat(4000) })).status).toBe(413);
    const broken = await handlePush(
      new Request('https://arcward.app/_/push/subscribe', { method: 'POST', body: '{' }),
      env,
    );
    expect(broken.status).toBe(400);
    expect((await call('POST', '/_/push/nothing', {})).status).toBe(404);
  });
});

describe('rate limits on the write routes (threat model S2, #4862)', () => {
  it('consults a per-subscription and a per-address limit, and refuses before the database when either says no', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    const owner = { endpoint: b.endpoint, auth: b.auth };
    const writes: [string, string, unknown][] = [
      [
        'POST',
        '/_/push/subscribe',
        { endpoint: b.endpoint, keys: { p256dh: b.p256dh, auth: b.auth } },
      ],
      ['POST', '/_/push/schedule', scheduleBody(b, now + 10 * MINUTE)],
      ['DELETE', '/_/push/schedule/00000000-0000-4000-8000-000000000000', owner],
      ['DELETE', '/_/push/subscription', owner],
    ];
    for (const [method, path, body] of writes) {
      const id = makeSpy();
      const ip = makeSpy();
      const ok = await call(
        method,
        path,
        body,
        makeEnv({ RL_WORLD_WRITE_ID: id.binding, RL_WORLD_WRITE_IP: ip.binding }),
      );
      expect(ok.status, path).toBeLessThan(300);
      expect(id.calls).toHaveLength(1);
      expect(id.calls[0]).toMatch(/^push:id:[0-9a-f]{32}$/);
      expect(ip.calls).toEqual(['push:ip:ip:203.0.113.7']);

      for (const deny of ['id', 'ip'] as const) {
        const before = d1.statements.length;
        const res = await call(
          method,
          path,
          body,
          makeEnv({
            RL_WORLD_WRITE_ID: makeSpy(deny === 'id').binding,
            RL_WORLD_WRITE_IP: makeSpy(deny === 'ip').binding,
          }),
        );
        expect(res.status, `${path} with ${deny} denied`).toBe(429);
        expect(d1.statements.length).toBe(before);
      }
    }
  });

  it('refuses a flood from one address in isolate memory', async () => {
    const b = await makeBrowser('one');
    const ipLimiter = new RateLimiter(3, 0);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const res = await handlePush(
        new Request('https://arcward.app/_/push/subscribe', {
          method: 'POST',
          headers: { 'CF-Connecting-IP': '203.0.113.9' },
          body: JSON.stringify({
            endpoint: `${b.endpoint}${i}`,
            keys: { p256dh: b.p256dh, auth: b.auth },
          }),
        }),
        env,
        { now: () => now, ipLimiter, idLimiter: new RateLimiter(100, 1) },
      );
      statuses.push(res.status);
    }
    expect(statuses).toEqual([201, 201, 201, 429, 429]);
  });
});

describe('the once-a-minute run', () => {
  it('sends a due alert once, deletes it, and leaves what is not due', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    await schedule(b, now + 10 * MINUTE);
    await schedule(b, now + 50 * MINUTE, { template: 'first-light' });
    const { calls, fetcher } = recordingFetch();

    expect(await runDuePush(env, now + 9 * MINUTE, { vapid, fetcher })).toMatchObject({
      due: 0,
      sent: 0,
    });
    expect(calls).toHaveLength(0);

    const run = await runDuePush(env, now + 10 * MINUTE, { vapid, fetcher });
    expect(run).toEqual({ due: 1, sent: 1, dropped: 0, failed: 0, gone: 0, configured: true });
    expect(calls).toEqual([b.endpoint]);

    // The next minutes find nothing: it was deleted when it was sent.
    await runDuePush(env, now + 11 * MINUTE, { vapid, fetcher });
    await runDuePush(env, now + 12 * MINUTE, { vapid, fetcher });
    expect(calls).toHaveLength(1);
    expect(d1.rows('SELECT template FROM push_alerts')).toEqual([{ template: 'first-light' }]);
  });

  it('sends an alert once even when two runs overlap', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    await schedule(b, now + 10 * MINUTE);
    const { calls, fetcher } = recordingFetch();
    const at = now + 10 * MINUTE;
    const [one, two] = await Promise.all([
      runDuePush(env, at, { vapid, fetcher }),
      runDuePush(env, at, { vapid, fetcher }),
    ]);
    expect(one.sent + two.sent).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it('sends at most three a day to one subscription and drops the rest unsent', async () => {
    const b = await makeBrowser('one');
    const other = await makeBrowser('two');
    await subscribe(b);
    await subscribe(other);
    for (let i = 0; i < 5; i++) await schedule(b, now + (10 + i) * MINUTE);
    await schedule(other, now + 12 * MINUTE);
    const { calls, fetcher } = recordingFetch();
    const run = await runDuePush(env, now + 20 * MINUTE, { vapid, fetcher });
    expect(run).toMatchObject({ due: 6, sent: 4, dropped: 2 });
    expect(calls.filter((u) => u === b.endpoint)).toHaveLength(MAX_SENDS_PER_DAY);
    expect(calls.filter((u) => u === other.endpoint)).toHaveLength(1);
    expect(d1.rows('SELECT id FROM push_alerts')).toHaveLength(0);

    // Still the same day: nothing more. The next day: three again.
    now += 30 * MINUTE;
    await schedule(b, now + MINUTE);
    expect(await runDuePush(env, now + MINUTE, { vapid, fetcher })).toMatchObject({
      sent: 0,
      dropped: 1,
    });
    now += 86_400_000;
    await schedule(b, now + MINUTE);
    expect(await runDuePush(env, now + MINUTE, { vapid, fetcher })).toMatchObject({ sent: 1 });
  });

  it('drops an alert that is more than half an hour late', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    await schedule(b, now + 10 * MINUTE);
    const { calls, fetcher } = recordingFetch();
    const run = await runDuePush(env, now + 10 * MINUTE + STALE_AFTER_MS + 1, { vapid, fetcher });
    expect(run).toMatchObject({ sent: 0, dropped: 1 });
    expect(calls).toHaveLength(0);
    expect(d1.rows('SELECT id FROM push_alerts')).toHaveLength(0);
    // A late drop does not use up the day's sends.
    expect(d1.rows('SELECT sent_count FROM push_subscriptions')).toEqual([{ sent_count: 0 }]);
  });

  it('removes a subscription the browser has dropped, with its other alerts', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    await schedule(b, now + 10 * MINUTE);
    await schedule(b, now + 11 * MINUTE);
    await schedule(b, now + 300 * MINUTE);
    const { calls, fetcher } = recordingFetch(410);
    const run = await runDuePush(env, now + 12 * MINUTE, { vapid, fetcher });
    expect(run).toMatchObject({ gone: 1, sent: 0 });
    expect(calls).toHaveLength(1);
    expect(d1.rows('SELECT id FROM push_subscriptions')).toHaveLength(0);
    expect(d1.rows('SELECT id FROM push_alerts')).toHaveLength(0);
  });

  it('keeps the subscription when the push service has a bad moment', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    await schedule(b, now + 10 * MINUTE);
    const { fetcher } = recordingFetch(503);
    expect(await runDuePush(env, now + 10 * MINUTE, { vapid, fetcher })).toMatchObject({
      failed: 1,
    });
    expect(d1.rows('SELECT id FROM push_subscriptions')).toHaveLength(1);
    // Not retried: an alert is sent at most once.
    expect(d1.rows('SELECT id FROM push_alerts')).toHaveLength(0);
  });

  it('sends nothing without a signing key', async () => {
    const b = await makeBrowser('one');
    await subscribe(b);
    await schedule(b, now + 10 * MINUTE);
    const { calls, fetcher } = recordingFetch();
    const run = await runDuePush(env, now + 10 * MINUTE, { fetcher });
    expect(run).toMatchObject({ configured: false, sent: 0, dropped: 1 });
    expect(calls).toHaveLength(0);
  });

  it('handles a bounded number per run and the rest on the next', async () => {
    const browsers: Browser[] = [];
    for (let i = 0; i < MAX_SENDS_PER_RUN + 5; i++) {
      const b = await makeBrowser(`b${i}`);
      browsers.push(b);
      await subscribe(b);
      await schedule(b, now + 10 * MINUTE);
    }
    const { calls, fetcher } = recordingFetch();
    expect((await runDuePush(env, now + 10 * MINUTE, { vapid, fetcher })).sent).toBe(
      MAX_SENDS_PER_RUN,
    );
    expect((await runDuePush(env, now + 11 * MINUTE, { vapid, fetcher })).sent).toBe(5);
    expect(new Set(calls).size).toBe(browsers.length);
  });

  it('forgets subscriptions idle for two months, but not ones still holding alerts', async () => {
    const idle = await makeBrowser('idle');
    const busy = await makeBrowser('busy');
    await subscribe(idle);
    await subscribe(busy);
    // On the hour, so the sweep runs.
    const later = NOW + SUBSCRIPTION_IDLE_MS + 3_600_000;
    now = later - MAX_AHEAD_MS + 20 * MINUTE;
    await schedule(busy, later + 10 * MINUTE);
    await runDuePush(env, later, { vapid, fetcher: recordingFetch().fetcher });
    expect(d1.rows('SELECT endpoint FROM push_subscriptions')).toEqual([
      { endpoint: busy.endpoint },
    ]);
  });
});

describe('wrangler.jsonc', () => {
  it('runs the sender on the 5-minute cron in production and holds no key', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const raw = readFileSync(join(here, '..', '..', 'wrangler.jsonc'), 'utf8');
    const crons = /"triggers":\s*\{\s*"crons":\s*(\[[^\]]*\])/.exec(raw)?.[1];
    expect(JSON.parse(crons ?? '[]')).toContain(PUSH_CRON);
    expect(raw).not.toContain('PUSH_VAPID_PRIVATE_KEY');
  });
});

describe('push hardening regressions (#5277)', () => {
  let d1: TestD1;
  let env: Env;

  beforeEach(async () => {
    d1 = createPushD1();
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, [
      'sign',
      'verify',
    ])) as CryptoKeyPair;
    const secret = JSON.stringify(await crypto.subtle.exportKey('jwk', pair.privateKey));
    env = {
      ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
      OBS_DB: d1.db,
      ISOLATION_MODE: 'enforce',
      ENV: 'dev',
      PUSH_VAPID_PRIVATE_KEY: secret,
    };
  });

  afterEach(() => d1.close());

  it('never reports created when concurrent subscribe loses INSERT OR IGNORE with a mismatched auth', async () => {
    const b1 = await makeBrowser('race-a');
    const b2 = await makeBrowser('race-b');
    const yieldTick = () => new Promise<void>((r) => setTimeout(r, 0));
    const wrapStmt = (stmt: D1PreparedStatement): D1PreparedStatement =>
      ({
        bind(...args: unknown[]) {
          return wrapStmt(stmt.bind(...args));
        },
        async first<T>() {
          await yieldTick();
          return stmt.first<T>();
        },
        async all<T>() {
          await yieldTick();
          return stmt.all<T>();
        },
        async run() {
          await yieldTick();
          return stmt.run();
        },
      }) as unknown as D1PreparedStatement;
    const asyncDb = { prepare: (sql: string) => wrapStmt(d1.db.prepare(sql)) } as D1Database;

    const [r1, r2] = await Promise.all([
      saveSubscription(asyncDb, { endpoint: b1.endpoint, p256dh: b1.p256dh, auth: b1.auth }, NOW),
      saveSubscription(asyncDb, { endpoint: b1.endpoint, p256dh: b1.p256dh, auth: b2.auth }, NOW),
    ]);
    expect([r1.outcome, r2.outcome].sort()).toEqual(['created', 'forbidden']);
  });

  it('returns 400 on unreadable request stream and empty body with security headers on HEAD /_/push/key', async () => {
    const brokenReq = new Request('https://arcward.app/_/push/subscribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: new ReadableStream<Uint8Array>({
        pull() {
          throw new Error('stream aborted');
        },
      }),
      duplex: 'half',
    } as RequestInit);
    const brokenRes = await handlePush(brokenReq, env, { now: () => NOW });
    expect(brokenRes.status).toBe(400);
    expect(await brokenRes.json()).toEqual({ error: 'invalid body' });

    const headRes = await handlePush(
      new Request('https://arcward.app/_/push/key', { method: 'HEAD' }),
      env,
      { now: () => NOW },
    );
    expect(headRes.status).toBe(200);
    expect(await headRes.text()).toBe('');
    expect(headRes.headers.get('Content-Type')).toContain('application/json');
    expect(headRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(headRes.headers.get('Cache-Control')).toBe('no-store');
  });
});
