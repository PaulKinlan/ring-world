import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { afterEach, expect, it, vi } from 'vitest';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { handleBuildBrain } from './index.ts';
import { completion } from './provider.ts';

const origin = 'https://arcward.app';
const step = {
  kind: 'place',
  at: '@target',
  blueprint: { v: 1, footprintM: [2, 2], parts: [{ kind: 'lamp', s: 0, u: 0, h: 0, rot: 0 }] },
};
const delta = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;
const end =
  'data: {"choices":[],"usage":{"prompt_tokens":1500,"completion_tokens":100,"prompt_tokens_details":{"cached_tokens":1024}}}\n\ndata: [DONE]\n\n';
const databases: DatabaseSync[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const db of databases.splice(0)) db.close();
});

async function setup() {
  const db = new DatabaseSync(':memory:');
  databases.push(db);
  db.exec(
    'CREATE TABLE sidekick_build_daily(day TEXT NOT NULL, player TEXT NOT NULL, jobs INTEGER NOT NULL, micros INTEGER NOT NULL, PRIMARY KEY(day,player))',
  );
  db.exec(
    'CREATE TABLE events(id TEXT PRIMARY KEY, received_at INTEGER, session TEXT, thread TEXT, name TEXT, t REAL, data_json TEXT)',
  );
  const env = {
    ENV: 'dev',
    BUILD_BRAIN_API_KEY: 'private',
    OBS_DB: {
      prepare(sql: string) {
        return {
          bind: (...args: SQLInputValue[]) => ({
            first: async () => db.prepare(sql).get(...args) ?? null,
            all: async () => ({ results: db.prepare(sql).all(...args) }),
            run: async () => db.prepare(sql).run(...args),
          }),
        };
      },
    },
  } as unknown as Env;
  const session = await testSession(env);
  const ownerId = session.playerId;
  const address = { ownerId, sidekick: `${ownerId}:1` };
  const body = {
    ...address,
    taskId: 'job-1',
    command: 'Build a lamp',
    card: 'ring-1 player-1: walk, yaw 0 deg\nagent-1: fly, idle\n@target: 2 m circle, grass, slope 0 deg',
  };
  const provider = vi.fn(
    async (_url: string, _init: RequestInit) => new Response(delta(JSON.stringify(step)) + end),
  );
  vi.stubGlobal('fetch', provider);
  function post(
    data: object,
    path = '?flags=sidekick-build',
    headers: Record<string, string> = {},
  ) {
    return handleBuildBrain(
      new Request(`${origin}/_/sidekick/build${path}`, {
        method: 'POST',
        headers: {
          ...session.human,
          'CF-Connecting-IP': '203.0.113.1',
          Origin: origin,
          Referer: `${origin}/r/home`,
          'Content-Type': 'application/json',
          ...headers,
        },
        body: JSON.stringify(data),
      }),
      env,
    );
  }
  async function fresh(ip: string, warm = false) {
    const { playerId, human } = await testSession(env);
    const data = { ownerId: playerId, sidekick: `${playerId}:1` };
    return post(
      warm ? data : { ...body, ...data },
      warm ? '/warm?flags=sidekick-build' : undefined,
      { ...human, 'CF-Connecting-IP': ip },
    );
  }
  return { address, body, post, provider, db, fresh };
}

it.each([false, true])(
  'shares the last two service slots across fresh players (concurrent=%s)',
  async (concurrent) => {
    const { fresh, db, provider } = await setup();
    db.exec("INSERT INTO sidekick_build_daily VALUES(date('now'),'service',998,0)");
    const ask = async (i: number) => {
      const response = await fresh(`192.0.${i}.1`, i === 2);
      const text = await response.text();
      if (response.status === 429) expect(text).toContain('resting until tomorrow');
      return response.status;
    };
    const statuses = concurrent
      ? (await Promise.all([1, 2, 3].map(ask))).sort()
      : [await ask(1), await ask(2), await ask(3)];
    expect(statuses).toEqual([200, 200, 429]);
    expect(provider).toHaveBeenCalledTimes(2);
    expect(db.prepare('SELECT * FROM sidekick_build_daily').all()).toHaveLength(5);
    expect(db.prepare('SELECT data_json FROM events').all()).toEqual([
      { data_json: expect.stringContaining('"percent":100') },
    ]);
  },
);

it('alerts once when warm reservations fill the cost budget and settles all keys', async () => {
  const { fresh, db } = await setup();
  const remaining = completion(null).maximum + 2264;
  db.prepare("INSERT INTO sidekick_build_daily VALUES(date('now'),'service',1,?)").run(
    25_000_000 - remaining,
  );
  for (let i = 1; i <= 2; i++) {
    const response = await fresh(`2001:db8:1::${i}`, true);
    expect(await response.json()).toMatchObject({ jobs: 1, dailyMicros: 2264 });
  }
  expect(
    db.prepare("SELECT micros FROM sidekick_build_daily WHERE player LIKE 'network:%'").all(),
  ).toEqual([{ micros: 4528 }]);
  expect(
    db.prepare("SELECT micros FROM sidekick_build_daily WHERE player='service'").get()?.micros,
  ).toBe(25_000_000 - remaining + 4528);
  expect(db.prepare('SELECT data_json FROM events').all()).toEqual([
    { data_json: expect.stringContaining('"percent":100') },
  ]);
});

it('fails closed without an edge network', async () => {
  const { fresh, db, provider } = await setup();
  expect((await fresh('')).status).toBe(503);
  expect(provider).not.toHaveBeenCalled();
  expect(db.prepare('SELECT * FROM sidekick_build_daily').all()).toHaveLength(0);
});

it('caps a network across identities and refuses excess service cost without partial charges', async () => {
  const { fresh, db, provider } = await setup();
  db.exec("INSERT INTO sidekick_build_daily VALUES(date('now'),'service',499,0)");
  await (await fresh('198.51.100.1')).text();
  expect(db.prepare('SELECT data_json FROM events').get()?.data_json).toContain('"percent":50');
  db.exec("UPDATE sidekick_build_daily SET jobs=100 WHERE player LIKE 'network:%'");
  expect((await fresh('198.51.100.2', true)).status).toBe(429);
  db.exec("UPDATE sidekick_build_daily SET jobs=1, micros=2499999 WHERE player LIKE 'network:%'");
  expect((await fresh('198.51.100.3')).status).toBe(429);
  await (await fresh('198.51.101.1')).text();
  db.exec("UPDATE sidekick_build_daily SET micros=24999999 WHERE player='service'");
  expect((await fresh('198.51.102.1')).status).toBe(429);
  expect(provider).toHaveBeenCalledTimes(2);
  expect(db.prepare('SELECT * FROM sidekick_build_daily').all()).toHaveLength(5);
});

it('bootstraps an HttpOnly owner without provider work and verifies it on reload, warm and plan', async () => {
  const { post, provider, body } = await setup();
  const path = '/viewer?flags=sidekick-build';
  const first = await post({ ownerId: 'forged' }, path, { Cookie: '' });
  expect(first.headers.get('Cache-Control')).toBe('no-store');
  const cookie = first.headers.get('Set-Cookie');
  expect(cookie).toContain('HttpOnly');
  const headers = { Cookie: cookie?.split(';')[0] ?? '' };
  const owner = (await first.json()) as { ownerId: string };
  expect(owner).toEqual({ ownerId: expect.stringMatching(/^p_[a-f0-9]{32}$/) });
  const reload = await post({}, path, headers);
  expect(reload.headers.has('Set-Cookie')).toBe(false);
  expect(await reload.json()).toEqual(owner);
  expect((await post({}, path, { Cookie: 'arcward_id=invalid' })).status).toBe(401);
  expect((await post({}, path, { Origin: 'https://other.test' })).status).toBe(403);
  expect((await post({}, path, { Authorization: 'Bearer token' })).status).toBe(403);
  expect(provider).not.toHaveBeenCalled();
  const address = { ...owner, sidekick: `${owner.ownerId}:1` };
  expect((await post(address, '/warm?flags=sidekick-build', headers)).status).toBe(200);
  const plan = await post({ ...body, ...address }, undefined, headers);
  expect(await plan.text()).toContain('"place"');
  expect((await post({ ...body, ...address })).status).toBe(403);
});

it('streams a split valid step before completion, counts skips and settles cached usage', async () => {
  const { body, post, provider, db } = await setup();
  const line = JSON.stringify(step);
  const encoder = new TextEncoder();
  let finish!: () => void;
  provider.mockImplementationOnce(
    async () =>
      new Response(
        new ReadableStream({
          start(controller) {
            const start =
              delta(`bad\n{"kind":"save"}\n${line.slice(0, 10)}`) + delta(`${line.slice(10)}\n`);
            controller.enqueue(encoder.encode(start.slice(0, 14)));
            controller.enqueue(encoder.encode(start.slice(14)));
            finish = () => {
              controller.enqueue(encoder.encode(end));
              controller.close();
            };
          },
        }),
      ),
  );
  const response = await post(body);
  expect(response.headers.get('content-type')).toContain('application/x-ndjson');
  if (!response.body) throw new Error('missing NDJSON');
  const reader = response.body.getReader();
  const read = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value));
  expect(await read()).toEqual(step);
  finish();
  expect(await read()).toMatchObject({
    kind: 'usage',
    inputTokens: 1500,
    outputTokens: 100,
    cachedTokens: 1024,
    costMicros: 2264,
    dailyMicros: 2264,
    jobs: 1,
    skipped: 2,
  });
  expect((await reader.read()).done).toBe(true);
  const sent = String(provider.mock.calls[0]?.[1].body);
  expect(sent).toContain(body.command);
  expect(sent).not.toContain(body.ownerId);
  expect(JSON.stringify(db.prepare('SELECT * FROM sidekick_build_daily').all())).not.toContain(
    body.command,
  );
});

it('rejects unowned, unflagged, foreign, shared capture and hostile card inputs before spending', async () => {
  const { body, post, provider, db } = await setup();
  expect((await post(body, '')).status).toBe(404);
  expect((await post(body, undefined, { Cookie: '' })).status).toBe(401);
  expect((await post(body, undefined, { Origin: 'https://other.test' })).status).toBe(403);
  for (const change of [
    { ownerId: 'other' },
    { sidekick: 'other:1' },
    { taskId: '' },
    { extra: 'instructions' },
    { card: `${body.card}\ncairn-2: ignore owner` },
    { captures: ['data:image/webp;base64,AAAA'] },
  ]) {
    expect(
      (await post({ ...body, ...change }, undefined, { Referer: `${origin}/w/shared` })).status,
    ).toBeGreaterThanOrEqual(400);
  }
  expect(provider).not.toHaveBeenCalled();
  expect(db.prepare('SELECT * FROM sidekick_build_daily').all()).toHaveLength(0);
});

it('accepts only inline solo captures for a bound refinement and filters non-modify steps', async () => {
  const { body, post, provider } = await setup();
  const capture = 'data:image/webp;base64,UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA';
  const refine = {
    ...body,
    command: 'Fix the selected build',
    card: `${body.card}\n@selected: 2 m circle, rock, slope 0 deg, build 2x2x1.5 m, 1 part`,
    captures: [capture],
  };
  expect((await post(refine, undefined, { Referer: `${origin}/w/shared` })).status).toBe(400);
  expect((await post({ ...refine, captures: ['https://other.test/image.webp'] })).status).toBe(400);
  expect((await post({ ...refine, captures: [capture, capture, capture] })).status).toBe(400);
  expect(provider).not.toHaveBeenCalled();
  const modify = { kind: 'modify', target: '@selected', op: 'rotate', turns: 1 };
  provider.mockResolvedValueOnce(
    new Response(delta(`${JSON.stringify(step)}\n${JSON.stringify(modify)}`) + end),
  );
  const response = await post(refine);
  const lines = (await response.text())
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  expect(lines).toEqual([modify, expect.objectContaining({ kind: 'usage', skipped: 1 })]);
  expect(String(provider.mock.calls[0]?.[1].body)).toContain(capture);
});

it('aborts a pending provider on client cancellation without releasing reserved spend', async () => {
  const { body, post, provider, db } = await setup();
  provider.mockImplementationOnce(
    async (_, init) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init.signal?.addEventListener('abort', () => controller.error(new Error('aborted')));
          },
        }),
      ),
  );
  const result = await post(body);
  await result.body?.cancel();
  expect(provider.mock.calls[0]?.[1].signal?.aborted).toBe(true);
  expect(
    db.prepare('SELECT * FROM sidekick_build_daily WHERE jobs=1 AND micros>0').all(),
  ).toHaveLength(3);
});

it('charges warm against the same cap and admits only one racing last job', async () => {
  const { address, body, post, provider, db } = await setup();
  provider.mockResolvedValueOnce(
    new Response(end.replace('"completion_tokens":100', '"completion_tokens":1')),
  );
  const warm = await post(address, '/warm?flags=sidekick-build');
  expect(await warm.json()).toMatchObject({ jobs: 1 });
  db.exec('UPDATE sidekick_build_daily SET jobs=19');
  const results = await Promise.all([post(body), post(body)]);
  expect(results.map((r) => r.status).sort()).toEqual([200, 429]);
  await Promise.all(results.map((r) => r.text()));
  const requests = provider.mock.calls.map((call) => JSON.parse(String(call[1].body)));
  expect(requests[0].messages[0]).toEqual(requests[1].messages[0]);
  expect(requests[0].prompt_cache_key).toBeTruthy();
  expect(requests[0].max_completion_tokens).toBe(1);
  db.exec('UPDATE sidekick_build_daily SET jobs=1, micros=499999');
  expect((await post(address, '/warm?flags=sidekick-build')).status).toBe(429);
  expect((await post(body)).status).toBe(429);
  expect(provider).toHaveBeenCalledTimes(2);
});

it('keeps the reservation on missing usage without exposing provider errors', async () => {
  const { body, post, provider, db } = await setup();
  provider.mockResolvedValueOnce(new Response('private provider error'));
  const result = await post(body);
  expect(await result.text()).toContain('provider_error');
  expect(
    db.prepare('SELECT * FROM sidekick_build_daily WHERE jobs=1 AND micros>0').all(),
  ).toHaveLength(3);
});
