// Unit & SQLite D1 tests for shared signal fires (`collector-signal-fires`, design 52, #4927).
// Tests:
//   1. A fire with ANY extra field (top-level or inside `pos`) or feed payload is refused (`400`).
//   2. Per-identity limits hold (`3` alight per identity, `50 m` spacing, `12 h` -> `24 h` feed cap).
//   3. GET list + POST responses NEVER contain a player/author id, return alight fires only,
//      and set `Cache-Control: public, max-age=60` on `GET`/`HEAD` (`no-store` on `POST`).
//   4. Scheduled expiry job deletes only burnt-out fires; 10,000-fire size estimate holds.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import worker from '../worker.ts';
import { handleSignalFires, type SignalFiresHandlerOptions } from './route.ts';
import {
  estimateSignalFiresSize,
  HourlyFireRateLimiter,
  lightSharedSignalFire,
  purgeExpiredSignalFires,
} from './store.ts';
import {
  SIGNAL_FIRES_BURN_S,
  SIGNAL_FIRES_FEED_S,
  SIGNAL_FIRES_MAX_LEFT_S,
  SIGNAL_FIRES_MAX_PER_AUTHOR,
} from './validate.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-11-signal_fires.sql'),
  'utf8',
);

const T0_MS = 1_797_000_000_000;

function createSqliteD1(): { db: D1Database; raw: DatabaseSync; close: () => void } {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migrationSql);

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
        return {
          results,
          success: true,
          meta: { changed_db: false, changes: 0, duration: 0, last_row_id: 0 },
        };
      },
      async run() {
        const info = sqlite.prepare(sql).run(...(params as never[]));
        return {
          results: [],
          success: true,
          meta: {
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes ?? 0),
            duration: 0,
            last_row_id: Number(info.lastInsertRowid ?? 0),
          },
        };
      },
    }) as unknown as D1PreparedStatement;

  return {
    db: {
      prepare: (sql: string) => wrap(sql, []),
      batch: async () => [],
      exec: async (sql: string) => {
        sqlite.exec(sql);
        return { count: 0, duration: 0 };
      },
    } as unknown as D1Database,
    raw: sqlite,
    close: () => sqlite.close(),
  };
}

function makeEnv(db: D1Database): Env {
  return {
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: 'dev',
  };
}

function makeOpts(nowMsRef: { value: number }): SignalFiresHandlerOptions {
  let seq = 1;
  return {
    ringBounds: { circumferenceM: 6_400_000, widthM: 200_000 },
    limiter: new HourlyFireRateLimiter(100, 100),
    ipLimiter: new HourlyFireRateLimiter(100, 100),
    nowMs: () => nowMsRef.value,
    generateId: () => `sf-test-${seq++}`,
  };
}

function assertNoAuthorOrPlayerIds(payload: unknown, secretAuthorTokens: readonly string[]): void {
  const text = JSON.stringify(payload);
  for (const token of secretAuthorTokens) {
    expect(text).not.toContain(token);
  }
  const visit = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    for (const [k, v] of Object.entries(node)) {
      expect(['author', 'authorId', 'author_id', 'playerId', 'player_id']).not.toContain(k);
      visit(v);
    }
  };
  visit(payload);
}

describe('collector/signal-fires validation, limits, privacy & cleanup (#4927)', () => {
  it('refuses any fire or feed payload with extra fields or invalid geometry', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);
      const clock = { value: T0_MS };
      const opts = makeOpts(clock);

      const badBodies = [
        { pos: { ts0: 1, s: 10, u: 0, h: 12 }, message: 'hello world' },
        { pos: { ts0: 1, s: 10, u: 0, h: 12 }, author: 'walker-a' },
        { pos: { ts0: 1, s: 10, u: 0, h: 12 }, extra: 1 },
        { pos: { ts0: 1, s: 10, u: 0, h: 12, color: 'red' } },
        { pos: { ts0: 1, s: 10, u: 0 } },
        {},
        [{ pos: { ts0: 1, s: 10, u: 0, h: 12 } }],
      ];

      for (const body of badBodies) {
        const res = await handleSignalFires(
          new Request('https://arcward.app/r/amber-hollow/fires', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
          }),
          env,
          opts,
        );
        expect(res.status).toBe(400);
        expect(res.headers.get('cache-control')).toBe('no-store');
      }

      // Feed with any extra field is refused too.
      const badFeed = await handleSignalFires(
        new Request('https://arcward.app/r/amber-hollow/fires/sf-test-1/feed', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ note: 'keep warm' }),
        }),
        env,
        opts,
      );
      expect(badFeed.status).toBe(400);

      // Tampered server identity cookie -> 401; production without IDENTITY_SECRET -> 503 fail closed.
      const badCookieRes = await handleSignalFires(
        new Request('https://arcward.app/r/amber-hollow/fires', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Cookie: 'arcward_id=p_00000000000000000000000000000000.deadbeef',
          },
          body: JSON.stringify({ pos: { ts0: 1, s: 10, u: 0, h: 12 } }),
        }),
        env,
        opts,
      );
      expect(badCookieRes.status).toBe(401);

      const unconfiguredRes = await handleSignalFires(
        new Request('https://arcward.app/r/amber-hollow/fires', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pos: { ts0: 1, s: 10, u: 0, h: 12 } }),
        }),
        { ...env, ENV: 'prod' },
        opts,
      );
      expect(unconfiguredRes.status).toBe(503);

      // Zero fires were stored.
      const list = await handleSignalFires(
        new Request('https://arcward.app/r/amber-hollow/fires'),
        env,
        opts,
      );
      expect(list.status).toBe(200);
      expect((await list.json()) as { fires: unknown[] }).toMatchObject({ fires: [] });
    } finally {
      close();
    }
  });

  it('enforces 3 alight per identity, 50 m spacing, and never exposes player ids in GET or POST', async () => {
    const { db, close } = createSqliteD1();
    try {
      const env = makeEnv(db);
      const clock = { value: T0_MS };
      const opts = makeOpts(clock);
      const postFire = (sM: number, cookie?: string, ip = '203.0.113.10') =>
        handleSignalFires(
          new Request('https://arcward.app/r/amber-hollow/fires', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'CF-Connecting-IP': ip,
              ...(cookie ? { Cookie: cookie } : {}),
            },
            body: JSON.stringify({ pos: { ts0: Math.floor(sM / 64), s: sM % 64, u: 0, h: 12 } }),
          }),
          env,
          opts,
        );

      // First POST without cookie mints a server-signed HttpOnly arcward_id cookie.
      const firstA = await postFire(100);
      expect(firstA.status).toBe(201);
      const setCookieA = firstA.headers.get('set-cookie') ?? '';
      expect(setCookieA).toContain('HttpOnly');
      expect(setCookieA).toContain('SameSite=Strict');
      const cookieA = setCookieA.split(';')[0] ?? '';
      const playerIdA = cookieA.slice('arcward_id='.length).split('.')[0] ?? '';
      expect(playerIdA).toMatch(/^p_[0-9a-f]{32}$/);
      assertNoAuthorOrPlayerIds(await firstA.json(), [playerIdA, '203.0.113.10']);

      // Reusing cookieA lights fires 2 and 3; 4th -> 409 limit.
      for (const sM of [300, 600]) {
        const r = await postFire(sM, cookieA);
        expect(r.status).toBe(201);
        expect(r.headers.get('set-cookie')).toBeNull();
        assertNoAuthorOrPlayerIds(await r.json(), [playerIdA, '203.0.113.10']);
      }

      const fourthA = await postFire(900, cookieA);
      expect(fourthA.status).toBe(409);
      expect(await fourthA.json()).toMatchObject({ ok: false, code: 'limit' });

      // Within 50 m of an existing fire -> refused even for Player B (new identity).
      const tooClose = await postFire(130, undefined, '203.0.113.20');
      expect(tooClose.status).toBe(409);
      expect(await tooClose.json()).toMatchObject({ ok: false, code: 'too-close' });

      // Different identity > 50 m away succeeds cleanly.
      const okB = await postFire(1200, undefined, '203.0.113.20');
      expect(okB.status).toBe(201);
      const cookieB = (okB.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
      const playerIdB = cookieB.slice('arcward_id='.length).split('.')[0] ?? '';
      expect(playerIdB).toMatch(/^p_[0-9a-f]{32}$/);
      expect(playerIdB).not.toBe(playerIdA);
      const okBBody = (await okB.json()) as {
        fire: { id: string; litAtS: number; burnsOutAtS: number };
      };

      // GET /r/:ring/fires is cacheable for 60 s and strictly omits player ids.
      const listRes = await handleSignalFires(
        new Request('https://arcward.app/r/amber-hollow/fires'),
        env,
        opts,
      );
      expect(listRes.status).toBe(200);
      expect(listRes.headers.get('cache-control')).toBe('public, max-age=60');
      const listBody = (await listRes.json()) as {
        fires: Array<{ id: string; burnsOutAtS: number }>;
      };
      expect(listBody.fires).toHaveLength(4);
      assertNoAuthorOrPlayerIds(listBody, [playerIdA, playerIdB, '203.0.113.10', '203.0.113.20']);

      // Advance 6 hours and feed Beta's fire (+12h = 18h left; second feed clamps at +24h from now).
      clock.value += 6 * 3600 * 1000;
      const feed1 = await handleSignalFires(
        new Request(`https://arcward.app/r/amber-hollow/fires/${okBBody.fire.id}/feed`, {
          method: 'POST',
          headers: { Cookie: cookieA },
        }),
        env,
        opts,
      );
      expect(feed1.status).toBe(200);
      const f1Json = (await feed1.json()) as { fire: { burnsOutAtS: number } };
      expect(f1Json.fire.burnsOutAtS).toBe(
        Math.floor(T0_MS / 1000) + SIGNAL_FIRES_BURN_S + SIGNAL_FIRES_FEED_S,
      );

      const feed2 = await handleSignalFires(
        new Request(`https://arcward.app/r/amber-hollow/fires/${okBBody.fire.id}/feed`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: cookieA },
          body: '{}',
        }),
        env,
        opts,
      );
      expect(feed2.status).toBe(200);
      const f2Json = (await feed2.json()) as { fire: { burnsOutAtS: number } };
      expect(f2Json.fire.burnsOutAtS).toBe(
        Math.floor(clock.value / 1000) + SIGNAL_FIRES_MAX_LEFT_S,
      );

      // Advance past Alpha's 12 h burn-out (total +13 h from T0); GET lists only Beta's fed fire!
      clock.value = T0_MS + 13 * 3600 * 1000;
      const afterExpiryRes = await handleSignalFires(
        new Request('https://arcward.app/r/amber-hollow/fires'),
        env,
        opts,
      );
      const afterExpiry = (await afterExpiryRes.json()) as { fires: Array<{ id: string }> };
      expect(afterExpiry.fires.map((f) => f.id)).toEqual([okBBody.fire.id]);

      // Player A can light again after their old fires burnt out.
      const relightA = await postFire(1800, cookieA);
      expect(relightA.status).toBe(201);

      // Scheduled cleanup deletes expired fires while keeping alight fires intact.
      const purged = await purgeExpiredSignalFires(db, Math.floor(clock.value / 1000));
      expect(purged).toBe(3);

      // Feeding an expired / deleted fire fails cleanly.
      const feedGone = await handleSignalFires(
        new Request('https://arcward.app/r/amber-hollow/fires/sf-test-1/feed', { method: 'POST' }),
        env,
        opts,
      );
      expect(feedGone.status).toBe(404);
    } finally {
      close();
    }
  });

  it('Worker scheduled() removes expired fires and estimateSignalFiresSize models 10,000 fires', async () => {
    const { db, raw, close } = createSqliteD1();
    try {
      const nowS = Math.floor(Date.now() / 1000);
      raw
        .prepare(
          `INSERT INTO signal_fires
            (ring_key, fire_id, author_id, pos_ts0, pos_s, pos_u, pos_h, lit_at_s, burns_out_at_s, fed_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .run(
          'amber-hollow',
          'sf-expired',
          'a1',
          0,
          10,
          0,
          12,
          nowS - 50000,
          nowS - 10,
          nowS - 50000,
        );
      raw
        .prepare(
          `INSERT INTO signal_fires
            (ring_key, fire_id, author_id, pos_ts0, pos_s, pos_u, pos_h, lit_at_s, burns_out_at_s, fed_count, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`,
        )
        .run('amber-hollow', 'sf-live', 'a1', 5, 10, 0, 12, nowS - 100, nowS + 3600, nowS - 100);

      const waitUntilPromises: Promise<unknown>[] = [];
      await worker.scheduled?.({ scheduledTime: Date.now(), cron: '0 * * * *' }, makeEnv(db), {
        waitUntil: (p) => void waitUntilPromises.push(p),
        passThroughOnException() {},
      });
      await Promise.all(waitUntilPromises);

      const remaining = raw.prepare('SELECT fire_id FROM signal_fires').all() as Array<{
        fire_id: string;
      }>;
      expect(remaining.map((r) => r.fire_id)).toEqual(['sf-live']);

      const est = estimateSignalFiresSize(10_000);
      expect(est.fireCount).toBe(10_000);
      expect(est.totalJsonBytes).toBeGreaterThan(700_000);
      expect(est.totalJsonBytes).toBeLessThan(1_600_000);
      expect(est.estimatedGzipBytes).toBeLessThan(600_000);
      expect(est.estimatedD1MiB).toBeGreaterThan(2.5);
      expect(est.estimatedD1MiB).toBeLessThan(4.0);
    } finally {
      close();
    }
  });

  it('enforces per-author active cap atomically under concurrent requests and sets nosniff on HEAD (#5277)', async () => {
    const { db, raw, close } = createSqliteD1();
    try {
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
      const asyncDb = { prepare: (sql: string) => wrapStmt(db.prepare(sql)) } as D1Database;

      const results = await Promise.all(
        Array.from({ length: 5 }, (_, i) =>
          lightSharedSignalFire(
            asyncDb,
            'amber-hollow',
            { id: 'author:p_concurrent_fire', kind: 'human' },
            { pos: { ts0: 1 + i * 10, s: 10, u: 0, h: 12 } },
            {
              ring: { circumferenceM: 1_000_000, widthM: 10_000 },
              nowMs: () => 1_700_000_000_000,
              generateId: () => `sf-race-${i}`,
            },
          ),
        ),
      );

      const lit = results.filter((r) => r.ok);
      const blocked = results.filter((r) => !r.ok);
      expect(lit).toHaveLength(SIGNAL_FIRES_MAX_PER_AUTHOR);
      expect(blocked).toHaveLength(2);
      for (const r of blocked) {
        expect(r).toMatchObject({ ok: false, status: 409, code: 'limit' });
      }
      const countRow = raw
        .prepare('SELECT COUNT(*) AS n FROM signal_fires WHERE author_id = ?')
        .get('author:p_concurrent_fire') as { n: number };
      expect(countRow.n).toBe(SIGNAL_FIRES_MAX_PER_AUTHOR);

      const headRes = await handleSignalFires(
        new Request('https://arcward.app/r/amber-hollow/fires', { method: 'HEAD' }),
        makeEnv(db),
        makeOpts({ value: 1_700_000_000_000 }),
      );
      expect(headRes.status).toBe(200);
      expect(await headRes.text()).toBe('');
      expect(headRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    } finally {
      close();
    }
  });
});
