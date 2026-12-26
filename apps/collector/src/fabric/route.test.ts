import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { withHeaders } from '../headers.ts';
import { handleAdminFabricApi, renderAdminFabricPage } from '../routes/admin-fabric.ts';
import { FABRIC_MAX_BODY_BYTES, handleFabric, makeFabricLimits, visibleText } from './route.ts';
import { FABRIC_MAX_MESSAGES_PER_DAY, FABRIC_RETENTION_DAYS, purgeFabric } from './store.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migration = readFileSync(join(here, '../../migrations/2026-12-26-fabric.sql'), 'utf8');
const ORIGIN = 'https://arcward.app';
const NOW = Date.UTC(2026, 11, 26, 12);
const DAY = 86_400_000;
const COMMIT = 'abcdef1234567890';

const open: DatabaseSync[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.close();
});

function setup() {
  const sqlite = new DatabaseSync(':memory:');
  open.push(sqlite);
  sqlite.exec(migration);
  const wrap = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind: (...v: unknown[]) => wrap(sql, v as SQLInputValue[]),
      first: async () => sqlite.prepare(sql).get(...params) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...params), success: true, meta: {} }),
      run: async () => {
        const info = sqlite.prepare(sql).run(...params);
        return { results: [], success: true, meta: { changes: Number(info.changes) } };
      },
    }) as unknown as D1PreparedStatement;
  const db = {
    prepare: (sql: string) => wrap(sql),
    batch: async (stmts: D1PreparedStatement[]) => {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  } as unknown as D1Database;
  const env: Env = {
    ASSETS: { fetch: async () => new Response('no', { status: 404 }) } as unknown as Fetcher,
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: 'prod',
    BUILD_COMMIT_SHA: COMMIT,
  };
  const limits = makeFabricLimits();
  const call = (path: string, init: RequestInit = {}, now = NOW) =>
    handleFabric(new Request(path.startsWith('http') ? path : ORIGIN + path, init), env, {
      limits,
      now: () => now,
    });
  const post = (path: string, body: string, type = 'text/plain') =>
    call(path, { method: 'POST', body, headers: { 'Content-Type': type } });
  const admin = (change: unknown) =>
    handleAdminFabricApi(
      new Request(`${ORIGIN}/admin/api/fabric`, {
        method: 'POST',
        body: JSON.stringify(change),
        headers: { 'Content-Type': 'application/json' },
      }),
      env,
      NOW,
    );
  return { sqlite, db, env, call, post, admin };
}

describe('discovery', () => {
  it('answers in text by default and in JSON when asked, without offering source', async () => {
    const { call } = setup();
    const text = await call('/_fabric');
    expect(text.headers.get('Content-Type')).toContain('text/plain');
    expect(await text.text()).toContain(`${ORIGIN}/_fabric/pull-requests`);
    const res = await call('/_fabric', { headers: { Accept: 'application/json' } });
    expect(await res.json()).toMatchObject({
      app: 'Arcward',
      version: COMMIT,
      source: null,
      data: null,
      fork: null,
      pullRequests: `${ORIGIN}/_fabric/pull-requests`,
      inbox: `${ORIGIN}/_fabric/inbox`,
    });
    for (const path of ['/_fabric/source/live', '/_fabric/data/live', '/_fabric/fork']) {
      expect((await call(path)).status).toBe(404);
    }
  });

  it('is linked from HTML pages only', () => {
    const { env } = setup();
    const link = (type: string) =>
      withHeaders(
        new Response('x', { headers: { 'Content-Type': type } }),
        new Request(`${ORIGIN}/`),
        env,
      ).headers.get('Link');
    expect(link('text/html')).toBe('</_fabric>; rel="fabric"');
    expect(link('application/json')).toBeNull();
  });

  it('answers preflights, HEAD and wrong methods', async () => {
    const { call } = setup();
    const preflight = await call('/_fabric/inbox', { method: 'OPTIONS' });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect(await (await call('/_fabric', { method: 'HEAD' })).text()).toBe('');
    expect((await call('/_fabric/inbox', { method: 'DELETE' })).status).toBe(405);
    expect((await call('/_fabric/inbox')).status).toBe(405);
    expect((await call('/_fabric', { method: 'POST', body: 'x' })).status).toBe(405);
  });
});

describe('suggestions', () => {
  it('stay private until published, then show the answer', async () => {
    const { call, post, admin } = setup();
    const made = await post('/_fabric/pull-requests', 'Add snow\nMore detail');
    expect(made.status).toBe(201);
    const { id, url, statusUrl } = (await made.json()) as Record<string, string>;
    expect(made.headers.get('Location')).toBe(statusUrl);

    const list = async () =>
      ((await (await call('/_fabric/pull-requests')).json()) as { pullRequests: unknown[] })
        .pullRequests;
    expect(await list()).toEqual([]);
    expect((await call(url as string)).status).toBe(404);
    expect(await (await call(statusUrl as string)).json()).toMatchObject({
      title: 'Add snow',
      status: 'open',
      base: COMMIT,
      answers: [],
    });

    const done = await admin({ id, answer: 'Good idea', status: 'accepted', isPublic: true });
    expect(done.status).toBe(200);
    const [shown] = await list();
    expect(shown).toMatchObject({ status: 'accepted', answers: ['Good idea'] });
    expect(JSON.stringify(shown)).not.toContain('status/');
    expect((await call(url as string)).status).toBe(200);
    await admin({ id, isPublic: false });
    expect((await call(url as string)).status).toBe(404);
  });

  it('accept a JSON note but refuse patches, empty and oversized bodies', async () => {
    const { post } = setup();
    const send = (body: unknown) =>
      post('/_fabric/pull-requests', JSON.stringify(body), 'application/json');
    expect((await send({ note: 'Words', changes: [] })).status).toBe(201);
    const patch = await send({ note: 'x', changes: [{ path: 'a.ts', new: 'b' }] });
    expect(patch.status).toBe(422);
    expect((await send({})).status).toBe(400);
    expect((await send(null)).status).toBe(400);
    expect((await post('/_fabric/pull-requests', '{', 'application/json')).status).toBe(400);
    expect((await post('/_fabric/pull-requests', '  \n')).status).toBe(400);
    const big = 'x'.repeat(FABRIC_MAX_BODY_BYTES + 1);
    expect((await post('/_fabric/pull-requests', big)).status).toBe(413);
  });
});

describe('questions', () => {
  it('wait for an answer at a private address and can be followed up', async () => {
    const { call, post, admin } = setup();
    const asked = await post('/_fabric/inbox', 'How big is a ring?');
    expect(asked.status).toBe(202);
    const address = asked.headers.get('Location') as string;
    expect((await call(address)).status).toBe(202);
    expect((await admin({ id: 1, answer: 'Very' })).status).toBe(200);
    const answered = await call(address);
    expect(answered.status).toBe(200);
    expect(await answered.json()).toMatchObject({
      status: 'answered',
      messages: [{ from: 'you' }, { from: 'Arcward', text: 'Very' }],
    });
    expect((await post(address, 'Thanks')).status).toBe(202);
    expect((await call(address)).status).toBe(202);
    await admin({ id: 1, status: 'closed' });
    expect((await post(address, 'One more')).status).toBe(409);
  });

  it('cannot be published, listed or read by number', async () => {
    const { call, post, admin } = setup();
    const asked = await post('/_fabric/inbox', 'secret report');
    const code = (asked.headers.get('Location') as string).split('/').at(-1);
    expect((await admin({ id: 1, isPublic: true })).status).toBe(400);
    for (const path of [
      '/_fabric/pull-requests/1',
      '/_fabric/inbox/1',
      `/_fabric/pull-requests/status/${code}`,
    ]) {
      expect((await call(path)).status).toBe(404);
    }
  });
});

describe('limits and storage', () => {
  it('limits one network address and stops storing at the daily cap', async () => {
    const { sqlite, post } = setup();
    const statuses = [];
    for (let i = 0; i < 21; i++) statuses.push((await post('/_fabric/inbox', 'hi')).status);
    expect(statuses.filter((s) => s === 202)).toHaveLength(20);
    expect(statuses.at(-1)).toBe(429);

    const full = setup();
    full.sqlite.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${FABRIC_MAX_MESSAGES_PER_DAY})
       INSERT INTO fabric_messages (thread_id, role, body, created_at) SELECT 0, 'sender', 'x', ${NOW} FROM n`,
    );
    expect((await full.post('/_fabric/inbox', 'hi')).status).toBe(429);
    const stored = sqlite.prepare('SELECT * FROM fabric_threads LIMIT 1').get();
    expect(Object.keys(stored ?? {}).filter((k) => /ip|network|player/.test(k))).toEqual([]);
  });

  it('deletes threads untouched for the retention period, with their messages', async () => {
    const { sqlite, db, call, post } = setup();
    await call('/_fabric/inbox', { method: 'POST', body: 'old' }, NOW - 1);
    await post('/_fabric/inbox', 'new');
    await purgeFabric(db, NOW + FABRIC_RETENTION_DAYS * DAY);
    expect(sqlite.prepare('SELECT body FROM fabric_messages').all()).toEqual([{ body: 'new' }]);
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM fabric_threads').get()).toEqual({ n: 1 });
  });

  it('shows hidden characters as escapes', () => {
    expect(visibleText('a\u202eb\u{e0041}\nc')).toBe('a\\u{202e}b\\u{e0041}\nc');
  });
});

describe('admin', () => {
  it('lists messages without the private code and checks each change', async () => {
    const { env, post, admin } = setup();
    await post('/_fabric/inbox', '<img src=x onerror=alert(1)>');
    const res = await handleAdminFabricApi(new Request(`${ORIGIN}/admin/api/fabric`), env);
    const { threads } = (await res.json()) as { threads: Record<string, unknown>[] };
    expect(threads).toHaveLength(1);
    expect(threads[0]).not.toHaveProperty('code');
    for (const bad of [
      { id: 1 },
      { id: '1', answer: 'x' },
      { id: 1, answer: ' ' },
      { id: 1, status: 'merged' },
      { id: 1, isPublic: 1 },
    ]) {
      expect((await admin(bad)).status).toBe(400);
    }
    expect((await admin({ id: 9, answer: 'x' })).status).toBe(404);
    const form = new Request(`${ORIGIN}/admin/api/fabric`, { method: 'POST', body: '{}' });
    expect((await handleAdminFabricApi(form, env)).status).toBe(415);
    expect(renderAdminFabricPage('<b>', 'prod', 'n1')).toContain('&#60;b&#62;');
  });
});
