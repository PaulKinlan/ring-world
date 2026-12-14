import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { route } from '../router.ts';
import { adminIdentity, isAdminPath } from './admin.ts';
import { BadRequest, handleAdminApi, parseQuery, parseTime } from './admin-api.ts';
import { adminPage } from './admin-page.ts';
import { handleDevRecent } from './dev-recent.ts';
import { handleHealth } from './health.ts';

const MIGRATIONS = resolve(import.meta.dirname, '../../migrations');

function makeD1(): { db: DatabaseSync; d1: D1Database } {
  const db = new DatabaseSync(':memory:');
  for (const m of readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .sort()) {
    db.exec(readFileSync(join(MIGRATIONS, m), 'utf8'));
  }
  const d1 = {
    prepare(sql: string) {
      let bound: SQLInputValue[] = [];
      const stmt = {
        bind(...args: unknown[]) {
          bound = args as SQLInputValue[];
          return stmt;
        },
        async all<T>() {
          return { results: db.prepare(sql).all(...bound) as T[] };
        },
        async first<T>() {
          return (db.prepare(sql).get(...bound) as T | undefined) ?? null;
        },
      };
      return stmt;
    },
    async batch<T>(stmts: { all(): Promise<{ results: T[] }> }[]) {
      return Promise.all(stmts.map((s) => s.all()));
    },
  } as unknown as D1Database;
  return { db, d1 };
}

describe('resolved_stack display in dev-recent and admin (#249)', () => {
  it('shows resolved_stack with collapsible raw stack in /_/dev/recent and falls back when null', async () => {
    const { db, d1 } = makeD1();
    db.prepare(
      `INSERT INTO errors
        (id, fingerprint, first_seen, last_seen, count, message, stack, resolved_stack, build, thread, session)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'e1',
      'fp1',
      1000,
      2000,
      3,
      'TypeError: boom',
      'Error: boom\n    at a (/assets/index-abc.js:1:42)',
      'Error: boom\n    at stepSim (packages/sim/src/step.ts:42:3)',
      'b1',
      'sim',
      's1',
    );
    db.prepare(
      `INSERT INTO errors
        (id, fingerprint, first_seen, last_seen, count, message, stack, resolved_stack, build, thread, session)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'e2',
      'fp2',
      1000,
      1500,
      1,
      'RangeError: plain',
      'RangeError: plain\n    at rawOnly (/assets/other.js:1:9)',
      null,
      'b1',
      'main',
      's1',
    );

    const env = { OBS_DB: d1, ENV: 'dev' } as unknown as Env;
    const res = await handleDevRecent(env);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('at stepSim (packages/sim/src/step.ts:42:3)');
    expect(html).toContain('<details><summary>raw stack</summary><pre>');
    expect(html).toContain('at a (/assets/index-abc.js:1:42)');
    expect(html).toContain('at rawOnly (/assets/other.js:1:9)');

    // Admin API /errors?q= matches original source names inside resolved_stack.
    const apiRes = await handleAdminApi(
      new Request('https://arcward.app/admin/api/errors?q=stepSim&since=all'),
      env,
      10_000,
    );
    expect(apiRes.status).toBe(200);
    const body = (await apiRes.json()) as {
      rows: { id: string; resolved_stack: string | null }[];
    };
    expect(body.rows).toHaveLength(1);
    expect(body.rows[0]?.id).toBe('e1');
    expect(body.rows[0]?.resolved_stack).toContain('stepSim');

    // Admin HTML page renders resolved_stack with collapsible raw stack.
    const pageHtml = adminPage('paul@example.com', 'dev');
    expect(pageHtml).toContain('r.resolved_stack');
    expect(pageHtml).toContain('raw stack');
    expect(pageHtml).toContain('Unexpected non-JSON response');
    db.close();
  });

  it('does not crash /_/dev/recent on out-of-range numeric timestamps (#680)', async () => {
    const { db, d1 } = makeD1();
    db.prepare(
      `INSERT INTO errors
        (id, fingerprint, first_seen, last_seen, count, message, stack, resolved_stack, build, thread, session)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('e-bad', 'fp-bad', 1e20, 1e20, 1, 'corrupt timestamp', null, null, 'b1', 'main', 's1');
    const env = { OBS_DB: d1, ENV: 'dev' } as unknown as Env;
    const res = await handleDevRecent(env);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('corrupt timestamp');
    db.close();
  });

  it('rejects overflowing time/offset values and empty cursor keys (#680)', () => {
    expect(() => parseTime(`${'9'.repeat(400)}s`, 1_700_000_000_000)).toThrow(BadRequest);
    expect(() => parseTime('9'.repeat(20), 1_700_000_000_000)).toThrow(BadRequest);
    expect(() =>
      parseQuery(new URLSearchParams('before=1700000000000,'), 1_700_000_000_000),
    ).toThrow(BadRequest);
    expect(() => parseQuery(new URLSearchParams('offset=1e30'), 1_700_000_000_000)).toThrow(
      BadRequest,
    );
    expect(() =>
      parseQuery(new URLSearchParams(`q=${'a'.repeat(257)}`), 1_700_000_000_000),
    ).toThrow(BadRequest);
    expect(() => parseQuery(new URLSearchParams('session=a\0b'), 1_700_000_000_000)).toThrow(
      BadRequest,
    );
    expect(() => parseTime(null as never, 1_700_000_000_000)).toThrow(BadRequest);
    expect(() => parseTime('10m', Number.NaN)).toThrow(BadRequest);
    expect(parseQuery(null as never, 1_700_000_000_000).limit).toBe(100);
    expect(isAdminPath(null as never)).toBe(false);
    expect(isAdminPath('/admin/api')).toBe(true);
  });

  it('redacts D1 internal errors in prod health checks, rejects POST, and guards admin slow/sessions edge cases', async () => {
    const brokenDb = {
      prepare: () => ({
        first: async () => {
          throw new Error('SQLITE_INTERNAL secret_table');
        },
      }),
    } as unknown as D1Database;

    const postHealth = await handleHealth(
      new Request('https://arcward.app/_/health', { method: 'POST' }),
      { OBS_DB: brokenDb, ENV: 'prod', ISOLATION_MODE: 'enforce' } as Env,
    );
    expect(postHealth.status).toBe(405);
    expect(postHealth.headers.get('allow')).toBe('GET, HEAD');

    const prodHealth = await handleHealth(new Request('https://arcward.app/_/health?db=1'), {
      OBS_DB: brokenDb,
      ENV: 'prod',
      ISOLATION_MODE: 'enforce',
    } as Env);
    expect(prodHealth.status).toBe(503);
    const prodBody = (await prodHealth.json()) as Record<string, unknown>;
    expect(prodBody.db).toBe('unavailable');
    expect(JSON.stringify(prodBody)).not.toContain('secret_table');

    const { db, d1 } = makeD1();
    db.prepare(
      `INSERT INTO events (id, received_at, session, build, address, thread, name, t, data_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('ev-bad', 1000, 's1', 'b1', '', 'main', 'loaf', 1000, '{"ms":25,"start":"not-num"}');

    const env = { OBS_DB: d1, ENV: 'dev' } as unknown as Env;
    const slowRes = await handleAdminApi(
      new Request('https://arcward.app/admin/api/slow?since=all'),
      env,
      1000,
    );
    expect(slowRes.status).toBe(200);
    const slowBody = (await slowRes.json()) as {
      frames: { t0: number; ms: number; approx: boolean }[];
    };
    expect(slowBody.frames[0]).toMatchObject({ t0: 975, ms: 25, approx: true });

    const sessRes = await handleAdminApi(
      new Request('https://arcward.app/admin/api/sessions'),
      env,
      1000,
    );
    expect(sessRes.status).toBe(200);
    expect(((await sessRes.json()) as { since: number }).since).toBe(0);

    const nulSess = await handleAdminApi(
      new Request('https://arcward.app/admin/api/sessions/%00bad'),
      env,
      1000,
    );
    expect(nulSess.status).toBe(400);

    const traversalAssets = {
      fetch: async () => new Response('should not reach assets', { status: 200 }),
    } as unknown as Fetcher;
    for (const p of [
      '/assets/surfaces/%252e%252e/manifest.json',
      '/assets/models/%252e%252e/manifest.json',
      '/assets/surfaces/foo%5cbar.png',
    ]) {
      const r = await route(new Request(`https://arcward.app${p}`), {
        ...env,
        ASSETS: traversalAssets,
      });
      expect(r.status, p).toBe(404);
    }
    db.close();
  });

  it('excludes non-numeric and infinite loaf ms before LIMIT in /admin/api/slow and guards adminIdentity', async () => {
    expect(await adminIdentity(null as never, null as never)).toBeUndefined();
    const { db, d1 } = makeD1();
    const d1WithBatch = Object.assign(d1, {
      async batch(stmts: Array<{ all: () => Promise<{ results: unknown[] }> }>) {
        return Promise.all(stmts.map((s) => s.all()));
      },
    });
    const insertEv = db.prepare(
      'INSERT INTO events (id, received_at, session, thread, name, t, data_json, build) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertEv.run('ev-str', 3000, 's1', 'main', 'loaf', 3000, '{"ms": "huge"}', 'b1');
    insertEv.run('ev-inf', 2900, 's1', 'main', 'loaf', 2900, '{"ms": 1e999}', 'b1');
    insertEv.run('ev-ok', 2000, 's1', 'main', 'loaf', 2000, '{"ms": 80, "start": 1e999}', 'b1');

    const env = { OBS_DB: d1WithBatch, ENV: 'dev' } as unknown as Env;
    const res = await handleAdminApi(
      new Request('https://arcward.app/admin/api/slow?limit=1&budget=16.6&since=all'),
      env,
      10_000,
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      frames: Array<{ id: string; ms: number; approx: boolean; t0: number }>;
    };
    expect(body.frames.map((f) => f.id)).toEqual(['ev-ok']);
    expect(body.frames[0]).toMatchObject({ id: 'ev-ok', ms: 80, approx: true, t0: 1920 });

    // /_/dev/recent sets nosniff and noindex headers; adminIdentity rejects whitespace-only Access creds.
    const recentRes = await handleDevRecent(env);
    expect(recentRes.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(recentRes.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(
      await adminIdentity(
        new Request('https://arcward.app/admin', {
          headers: { 'Cf-Access-Jwt-Assertion': '   ' },
        }),
        { ENV: 'prod', ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', ACCESS_AUD: 'aud' } as Env,
      ),
    ).toBeUndefined();
    db.close();
  });

  it('persists and surfaces errors.data_json cleanly in /admin/api and /_/dev/recent (#5509)', async () => {
    const { db, d1 } = makeD1();
    const dataJson = JSON.stringify({
      phase: 'render',
      breadcrumbs: [{ t: 10, msg: 'entered <script>alert(1)</script>' }],
    });
    db.prepare(
      `INSERT INTO errors
        (id, fingerprint, first_seen, last_seen, count, message, stack, resolved_stack, data_json, build, thread, session)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'e-ctx',
      'fp-ctx',
      1000,
      2000,
      2,
      'WebGPU boom',
      'Error: boom',
      null,
      dataJson,
      'b1',
      'render',
      's-ctx',
    );
    const env = { OBS_DB: d1, ENV: 'dev' } as unknown as Env;

    const recentHtml = await (await handleDevRecent(env)).text();
    expect(recentHtml).toContain('<details><summary>1 breadcrumb');
    expect(recentHtml).toContain('&#60;script&#62;alert(1)&#60;/script&#62;');
    expect(recentHtml).not.toContain('<script>alert(1)</script>');

    const errBody = (await (
      await handleAdminApi(
        new Request('https://arcward.app/admin/api/errors?since=all'),
        env,
        10_000,
      )
    ).json()) as {
      rows: Array<{ id: string; data_json: string | null; data: { phase?: string } | null }>;
    };
    expect(errBody.rows[0]?.data_json).toBe(dataJson);
    expect(errBody.rows[0]?.data?.phase).toBe('render');

    const sessBody = (await (
      await handleAdminApi(new Request('https://arcward.app/admin/api/sessions/s-ctx'), env, 10_000)
    ).json()) as {
      errors: Array<{ id: string; data_json: string | null; data: { phase?: string } | null }>;
    };
    expect(sessBody.errors[0]?.data_json).toBe(dataJson);
    expect(sessBody.errors[0]?.data?.phase).toBe('render');
    db.close();
  });

  it('bounds /admin/api/sessions and /admin/api/summary away from full-window spans scans (#6167)', async () => {
    const { db, d1 } = makeD1();
    const seen: Array<{ sql: string; bound: unknown[] }> = [];
    const trackingD1 = {
      prepare(sql: string) {
        const inner = d1.prepare(sql);
        let bound: unknown[] = [];
        const stmt = {
          bind(...args: unknown[]) {
            bound = args;
            inner.bind(...args);
            return stmt;
          },
          async all<T>() {
            seen.push({ sql, bound: [...bound] });
            return inner.all<T>();
          },
          async first<T>() {
            seen.push({ sql, bound: [...bound] });
            return inner.first<T>();
          },
        };
        return stmt;
      },
      batch: d1.batch,
    } as unknown as D1Database;

    const insertEv = db.prepare(
      'INSERT INTO events (id, received_at, session, build, address, thread, name, t) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const insertSpan = db.prepare(
      'INSERT INTO spans (id, received_at, session, build, address, thread, name, t0, dur) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const BASE_TS = 1_700_000_000_000;
    const NOW_TS = BASE_TS + 10_000;
    // Old session with many spans that must NOT be scanned by page 1.
    insertEv.run('ev-old', BASE_TS + 500, 's-000', 'b-old', 'w/old', 'main', 'obs.start', 500);
    for (let k = 0; k < 15; k++) {
      insertSpan.run(
        `sp-old-${k}`,
        BASE_TS + 500 + k,
        's-000',
        'b-old',
        'w/old',
        'render',
        'frame',
        k,
        16,
      );
    }
    // 95 newer sessions so limit=95 exercises chunking <= 90 IDs per spans lookup.
    for (let i = 1; i <= 95; i++) {
      const sid = `s-${String(i).padStart(3, '0')}`;
      const ts = BASE_TS + 1000 + i * 10;
      insertEv.run(`ev-${i}`, ts, sid, `b-${i}`, `w/${i}`, 'main', 'obs.start', ts);
      insertSpan.run(`sp-${i}-a`, ts - 5, sid, `b-${i}`, `w/${i}`, 'render', 'frame', 10, 8);
      insertSpan.run(`sp-${i}-b`, ts, sid, `b-${i}`, `w/${i}`, 'render', 'frame', 20, 9);
    }

    const env = { OBS_DB: trackingD1, ENV: 'dev' } as unknown as Env;

    // 1. Small page: must only touch spans for the 2 returned sessions via `session IN (...)`.
    seen.length = 0;
    const page1Res = await handleAdminApi(
      new Request('https://arcward.app/admin/api/sessions?since=all&limit=2'),
      env,
      NOW_TS,
    );
    expect(page1Res.status).toBe(200);
    const page1 = (await page1Res.json()) as {
      rows: Array<{ session: string; spans: number; records: number; first_seen: number }>;
      next: { before: string } | null;
    };
    expect(page1.rows.map((r) => r.session)).toEqual(['s-095', 's-094']);
    expect(page1.rows[0]).toMatchObject({
      session: 's-095',
      spans: 2,
      records: 3,
      first_seen: BASE_TS + 1945,
    });
    expect(page1.next).not.toBeNull();

    const spanQueries1 = seen.filter((q) => /\bFROM\s+spans\b/i.test(q.sql));
    expect(spanQueries1).toHaveLength(1);
    expect(spanQueries1[0]?.sql).toMatch(/WHERE\s+session\s+IN\s*\(/i);
    expect(spanQueries1[0]?.bound).toEqual(['s-095', 's-094', 0]);

    const plan = db
      .prepare(`EXPLAIN QUERY PLAN ${spanQueries1[0]?.sql}`)
      .all(...((spanQueries1[0]?.bound ?? []) as SQLInputValue[])) as Array<{ detail: string }>;
    expect(plan.some((p) => /spans_session_t0/i.test(p.detail))).toBe(true);

    // 2. Next page via cursor pagination returns strictly next sessions without duplicates.
    seen.length = 0;
    const page2Res = await handleAdminApi(
      new Request(
        `https://arcward.app/admin/api/sessions?since=all&limit=2&before=${encodeURIComponent(page1.next?.before ?? '')}`,
      ),
      env,
      NOW_TS,
    );
    expect(page2Res.status).toBe(200);
    const page2 = (await page2Res.json()) as { rows: Array<{ session: string; spans: number }> };
    expect(page2.rows.map((r) => r.session)).toEqual(['s-093', 's-092']);
    expect(page2.rows[0]?.spans).toBe(2);

    // 3. Large page (> 90 sessions) chunks spans lookups cleanly <= 90 IDs (< 100 D1 param limit).
    seen.length = 0;
    const largeRes = await handleAdminApi(
      new Request('https://arcward.app/admin/api/sessions?since=all&limit=95'),
      env,
      NOW_TS,
    );
    expect(largeRes.status).toBe(200);
    const large = (await largeRes.json()) as { rows: Array<{ session: string; spans: number }> };
    expect(large.rows).toHaveLength(95);
    expect(large.rows.every((r) => r.spans === 2)).toBe(true);
    const largeSpanQueries = seen.filter((q) => /\bFROM\s+spans\b/i.test(q.sql));
    expect(largeSpanQueries).toHaveLength(2);
    expect(largeSpanQueries.every((q) => q.bound.length <= 91)).toBe(true);

    // 4. Empty window issues zero `spans` queries.
    seen.length = 0;
    const emptyRes = await handleAdminApi(
      new Request(`https://arcward.app/admin/api/sessions?since=${NOW_TS + 1}`),
      env,
      NOW_TS,
    );
    expect(emptyRes.status).toBe(200);
    expect(seen.filter((q) => /\bFROM\s+spans\b/i.test(q.sql))).toHaveLength(0);

    // 5. `/admin/api/summary` session count skips `FROM spans` union scan while counting all 96 sessions.
    seen.length = 0;
    const sumRes = await handleAdminApi(
      new Request('https://arcward.app/admin/api/summary?since=all'),
      env,
      NOW_TS,
    );
    expect(sumRes.status).toBe(200);
    const sumBody = (await sumRes.json()) as { totals: { sessions: number; spans: number } };
    expect(sumBody.totals.sessions).toBe(96);
    expect(sumBody.totals.spans).toBe(205);
    const summaryDistinctSpanQueries = seen.filter((q) =>
      /SELECT\s+session\s+FROM\s+spans\b/i.test(q.sql),
    );
    expect(summaryDistinctSpanQueries).toHaveLength(0);

    db.close();
  });
});
