import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { adminIdentity, isAdminPath } from './admin.ts';
import { BadRequest, handleAdminApi, parseQuery, parseTime } from './admin-api.ts';
import { adminPage } from './admin-page.ts';
import { handleDevRecent } from './dev-recent.ts';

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
    expect(() => parseTime(null as never, 1_700_000_000_000)).toThrow(BadRequest);
    expect(() => parseTime('10m', Number.NaN)).toThrow(BadRequest);
    expect(parseQuery(null as never, 1_700_000_000_000).limit).toBe(100);
    expect(isAdminPath(null as never)).toBe(false);
    expect(isAdminPath('/admin/api')).toBe(true);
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
    db.close();
  });
});
