// HTTP route unit tests for `/_/w/:ringKey/echo-stones/*` (`apps/collector/src/routes/echo-stones.ts`, Refs #193).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { HourlyEchoRateLimiter } from '../echo-stones/store.ts';
import { ECHO_STONE_MAX_AUDIO_BYTES } from '../echo-stones/validate.ts';
import type { Env, R2Bucket, R2ObjectBody } from '../env.ts';
import { cookieFrom, testSession } from '../identity/fixtures.ts';
import { handleEchoStones, isEchoStonesPath } from './echo-stones.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-10-echo-stones.sql'),
  'utf8',
);

function makeOgg(len = 48, tag = 5): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(4 + len));
  out[0] = 0x4f;
  out[1] = 0x67;
  out[2] = 0x67;
  out[3] = 0x53;
  for (let i = 4; i < out.length; i++) out[i] = (i + tag) & 0xff;
  return out;
}

function makeTestEnv(withR2 = false): {
  env: Env;
  close: () => void;
  r2Keys: Set<string>;
} {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migrationSql);
  sqlite.exec(
    readFileSync(
      join(here, '..', '..', 'migrations', '2026-12-16-echo-report-networks.sql'),
      'utf8',
    ),
  );
  sqlite.exec(
    readFileSync(join(here, '..', '..', 'migrations', '2026-12-14-echo-removals.sql'), 'utf8'),
  );
  const r2Map = new Map<string, Uint8Array>();
  const r2Keys = new Set<string>();

  const wrap = (sql: string, params: unknown[]): D1PreparedStatement =>
    ({
      bind(...next: unknown[]) {
        return wrap(sql, next);
      },
      async first<T = unknown>() {
        const row = sqlite.prepare(sql).get(...(params as never[])) as T | undefined;
        return row ?? null;
      },
      async all<T = unknown>() {
        const results = sqlite.prepare(sql).all(...(params as never[])) as T[];
        return { results, success: true, meta: { rows_read: results.length } };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...(params as never[]));
        return {
          results: [],
          success: true,
          meta: {
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes),
            last_row_id: Number(info.lastInsertRowid),
          },
        };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return wrap(sql, []);
    },
  } as unknown as D1Database;

  const bucket: R2Bucket = {
    async put(key, value) {
      const bytes = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(0);
      r2Map.set(key, bytes);
      r2Keys.add(key);
      return { key };
    },
    async get(key) {
      const bytes = r2Map.get(key);
      if (!bytes) return null;
      const body: R2ObjectBody = {
        key,
        size: bytes.byteLength,
        async arrayBuffer() {
          const copy = new Uint8Array(bytes.byteLength);
          copy.set(bytes);
          return copy.buffer;
        },
      };
      return body;
    },
  };

  const env: Env = {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    OBS_DB: db,
    ...(withR2 ? { ECHO_AUDIO_BUCKET: bucket } : {}),
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
  };

  return { env, close: () => sqlite.close(), r2Keys };
}

describe('HTTP routes: /_/w/:ringKey/echo-stones/* (#193)', () => {
  it('matches echo-stones paths accurately and returns 405/404 for wrong methods or routes', async () => {
    expect(isEchoStonesPath('/_/w/amber-hollow/echo-stones')).toBe(true);
    expect(isEchoStonesPath('/_/w/amber-hollow/echo-stones/audio')).toBe(true);
    expect(isEchoStonesPath('/_/w/amber-hollow/echo-stones/1/2')).toBe(true);
    expect(isEchoStonesPath('/_/w/amber-hollow/edits')).toBe(false);
    expect(isEchoStonesPath('/_/health')).toBe(false);

    const { env, close } = makeTestEnv();
    try {
      const wrongMethod = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones', { method: 'GET' }),
        env,
      );
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.get('allow')).toBe('POST');

      const wrongAudioMethod = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', { method: 'POST' }),
        env,
      );
      expect(wrongAudioMethod.status).toBe(405);
      expect(wrongAudioMethod.headers.get('allow')).toBe('PUT');

      const deepUnknown = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/a/b/c', { method: 'GET' }),
        env,
      );
      expect(deepUnknown.status).toBe(404);
    } finally {
      close();
    }
  });

  it('handles PUT/GET audio with nosniff + immutable caching, 413/415/429 guards, and R2 + D1 storage', async () => {
    const { env, close, r2Keys } = makeTestEnv(true);
    try {
      const audioLimiter = new HourlyEchoRateLimiter(2, 1);
      const ogg = makeOgg(64, 9);

      // 415 on invalid Content-Type
      const badCt = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
          method: 'PUT',
          headers: { 'Content-Type': 'text/plain' },
          body: 'not audio',
        }),
        env,
        { audioLimiter },
      );
      expect(badCt.status).toBe(415);

      // 415 on mismatched magic bytes
      const badMagic = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
          method: 'PUT',
          headers: { 'Content-Type': 'audio/ogg', 'X-Arcward-Author-Id': 'tester-1' },
          body: new Uint8Array([0, 1, 2, 3, 4, 5]),
        }),
        env,
        { audioLimiter },
      );
      expect(badMagic.status).toBe(415);

      // 413 on > 128 KiB audio
      const huge = new Uint8Array(ECHO_STONE_MAX_AUDIO_BYTES + 1);
      huge.set([0x4f, 0x67, 0x67, 0x53]);
      const tooBig = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
          method: 'PUT',
          headers: { 'Content-Type': 'audio/ogg', 'X-Arcward-Author-Id': 'tester-2' },
          body: huge,
        }),
        env,
        { audioLimiter },
      );
      expect(tooBig.status).toBe(413);

      // 201 valid OggS upload to R2
      const putRes = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
          method: 'PUT',
          headers: {
            'Content-Type': 'audio/ogg; codecs=opus',
            'X-Arcward-Author-Id': 'tester-2',
          },
          body: ogg,
        }),
        env,
        { audioLimiter },
      );
      expect(putRes.status).toBe(201);
      const putJson = (await putRes.json()) as {
        ok: boolean;
        audioKey: string;
        byteLength: number;
        contentType: string;
        storage: string;
      };
      expect(putJson).toMatchObject({
        ok: true,
        byteLength: ogg.byteLength,
        contentType: 'audio/ogg',
        storage: 'r2',
      });
      expect(r2Keys.has(`echo-stones/${putJson.audioKey}`)).toBe(true);

      // GET binary audio returns immutable + nosniff + exact bytes
      const getRes = await handleEchoStones(
        new Request(`https://arcward.app/_/w/amber-hollow/echo-stones/audio/${putJson.audioKey}`, {
          method: 'GET',
        }),
        env,
      );
      expect(getRes.status).toBe(200);
      expect(getRes.headers.get('content-type')).toBe('audio/ogg');
      expect(getRes.headers.get('x-content-type-options')).toBe('nosniff');
      expect(getRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
      expect(new Uint8Array(await getRes.arrayBuffer())).toEqual(ogg);

      // 400 on malformed audioKey, 404 on unknown SHA-256
      const badKey = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio/not-a-sha', {
          method: 'GET',
        }),
        env,
      );
      expect(badKey.status).toBe(400);

      const missingKey = await handleEchoStones(
        new Request(`https://arcward.app/_/w/amber-hollow/echo-stones/audio/${'f'.repeat(64)}`, {
          method: 'GET',
        }),
        env,
      );
      expect(missingKey.status).toBe(404);

      // 429 after exhausting per-author upload limiter (tester-2 used 1 above; 2nd succeeds, 3rd -> 429)
      const secondPut = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
          method: 'PUT',
          headers: {
            'Content-Type': 'audio/ogg',
            Cookie: cookieFrom(putRes),
            'X-Arcward-Author-Id': 'tester-2',
          },
          body: makeOgg(32, 12),
        }),
        env,
        { audioLimiter },
      );
      expect(secondPut.status).toBe(201);

      const thirdPut = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
          method: 'PUT',
          headers: {
            'Content-Type': 'audio/ogg',
            Cookie: cookieFrom(putRes),
            'X-Arcward-Author-Id': 'rotated',
          },
          body: makeOgg(32, 13),
        }),
        env,
        { audioLimiter },
      );
      expect(thirdPut.status).toBe(429);
    } finally {
      close();
    }
  });

  it('handles stone placement, region sync with viewerId/hideAgents, and moderation reports end-to-end', async () => {
    const { env, close } = makeTestEnv(false);
    try {
      const limiter = new HourlyEchoRateLimiter();

      // Upload clip to D1 fallback
      const putRes = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
          method: 'PUT',
          headers: { 'Content-Type': 'audio/ogg' },
          body: makeOgg(40, 21),
        }),
        env,
        { audioLimiter: new HourlyEchoRateLimiter() },
      );
      expect(putRes.status).toBe(201);
      const { audioKey, storage } = (await putRes.json()) as { audioKey: string; storage: string };
      expect(storage).toBe('d1');

      // Protected spawn origin -> 403
      const body = {
        objectId: 'route-stone-1',
        authorId: 'walker-1',
        authorKind: 'human',
        timbre: 'crystal',
        cadence: 'welcome',
        pos: { ts0: 12, s: 50, u: 200, h: 8 },
        normal: [0, 2, 0],
        audioKey,
        transcript: 'Shelter behind the twin arches.',
        createdSimS: 75,
      };
      const spawnBlocked = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, pos: { ts0: 0, s: 4, u: 0, h: 0 } }),
        }),
        env,
        { limiter },
      );
      expect(spawnBlocked.status).toBe(403);
      expect(await spawnBlocked.json()).toMatchObject({ ok: false, code: 'protected_zone' });

      // Valid placement -> 201; replay -> 200; cross-author -> 409
      const createdRes = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        env,
        { limiter },
      );
      expect(createdRes.status).toBe(201);
      const created = (await createdRes.json()) as {
        ok: boolean;
        seq: number;
        stone: { rs: number; ru: number; normal: number[] };
      };
      expect(created.stone.normal).toEqual([0, 1, 0]);

      const replayRes = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieFrom(createdRes) },
          body: JSON.stringify(body),
        }),
        env,
        { limiter },
      );
      expect(replayRes.status).toBe(200);

      const conflictRes = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...body, authorId: 'other-walker' }),
        }),
        env,
        { limiter },
      );
      expect(conflictRes.status).toBe(409);

      // Region GET returns Cache-Control: no-store
      const { rs, ru } = created.stone;
      const listRes = await handleEchoStones(
        new Request(`https://arcward.app/_/w/amber-hollow/echo-stones/${rs}/${ru}?since=0`, {
          method: 'GET',
        }),
        env,
      );
      expect(listRes.status).toBe(200);
      expect(listRes.headers.get('cache-control')).toBe('no-store');
      expect(((await listRes.json()) as { stones: unknown[] }).stones).toHaveLength(1);

      // Report by reporter-1 hides for reporter-1 immediately
      const repRes = await handleEchoStones(
        new Request('https://arcward.app/_/w/amber-hollow/echo-stones/route-stone-1/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reporterId: 'reporter-1', reason: 'spam' }),
        }),
        env,
      );
      expect(repRes.status).toBe(200);
      expect(await repRes.json()).toMatchObject({
        ok: true,
        reported: true,
        hiddenForReporter: true,
        hiddenGlobally: false,
      });

      const hiddenForRep = await handleEchoStones(
        new Request(
          `https://arcward.app/_/w/amber-hollow/echo-stones/${rs}/${ru}?viewerId=reporter-1`,
          { method: 'GET', headers: { Cookie: cookieFrom(repRes) } },
        ),
        env,
      );
      expect(((await hiddenForRep.json()) as { stones: unknown[] }).stones).toHaveLength(0);

      // The first (no edge IP) report does not vote. Fresh cookies on one /24 only hide locally.
      for (const ip of ['192.0.2.1', '192.0.2.2', '192.0.2.3', '198.51.100.1', '203.0.113.1']) {
        const response = await handleEchoStones(
          new Request('https://arcward.app/_/w/amber-hollow/echo-stones/route-stone-1/report', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
            body: JSON.stringify({ reason: 'spam', networkHash: ip }),
          }),
          env,
        );
        expect(await response.json()).toMatchObject({
          reported: true,
          hiddenForReporter: true,
          hiddenGlobally: ip === '203.0.113.1',
        });
      }

      // Rotating X-Arcward-Author-Id cannot bypass CF-Connecting-IP quota on PUT /audio (#4763)
      const ipAudioLimiter = new HourlyEchoRateLimiter(2, 1);
      for (let i = 1; i <= 3; i++) {
        const audioIpRes = await handleEchoStones(
          new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
            method: 'PUT',
            headers: {
              'Content-Type': 'audio/ogg',
              'CF-Connecting-IP': '198.51.100.88',
              'X-Arcward-Author-Id': `spoofed-author-${i}`,
            },
            body: makeOgg(32, 30 + i),
          }),
          env,
          { audioIpLimiter: ipAudioLimiter },
        );
        expect(audioIpRes.status).toBe(i <= 2 ? 201 : 429);
      }

      // Secondary IP quota blocks rotated authorId placements on POST /echo-stones (#4763)
      const stoneIpLimiter = new HourlyEchoRateLimiter(1, 1);
      for (let i = 1; i <= 2; i++) {
        const stoneIpRes = await handleEchoStones(
          new Request('https://arcward.app/_/w/amber-hollow/echo-stones', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'CF-Connecting-IP': '198.51.100.99',
            },
            body: JSON.stringify({
              ...body,
              objectId: `ip-stone-${i}`,
              authorId: `rot-walker-${i}`,
            }),
          }),
          env,
          { ipLimiter: stoneIpLimiter },
        );
        expect(stoneIpRes.status).toBe(i === 1 ? 201 : 429);
      }

      // Stream read failure maps to 400 on audio & stone POST (#4763)
      const brokenAudioReq = new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
        method: 'PUT',
        headers: { 'Content-Type': 'audio/ogg' },
        body: new ReadableStream<Uint8Array>({
          pull() {
            throw new Error('stream aborted');
          },
        }),
        duplex: 'half',
      } as RequestInit);
      expect((await handleEchoStones(brokenAudioReq, env)).status).toBe(400);

      // A delegated agent cannot bypass its 4/hr limit with a human header (#5277).
      const { agent } = await testSession(env);
      const audioLimiter = new HourlyEchoRateLimiter();
      for (let i = 1; i <= 5; i++) {
        const res = await handleEchoStones(
          new Request('https://arcward.app/_/w/amber-hollow/echo-stones/audio', {
            method: 'PUT',
            headers: {
              'Content-Type': 'audio/ogg',
              'CF-Connecting-IP': `198.51.100.${110 + i}`,
              ...agent,
              'X-Arcward-Author-Id': 'Agent:bot:1',
              'X-Arcward-Author-Kind': 'human',
            },
            body: makeOgg(32, 60 + i),
          }),
          env,
          { audioLimiter },
        );
        expect(res.status).toBe(i <= 4 ? 201 : 429);
      }
    } finally {
      close();
    }
  });
});
