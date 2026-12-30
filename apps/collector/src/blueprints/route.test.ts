import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { createReportsD1 } from '../routes/player-reports.test-d1.ts';
import { handleBlueprints, isBlueprintPath } from './route.ts';

const origin = 'https://arcward.app';
const base = '/_/blueprints';
const flags = '?flags=sidekick,sidekick-build';
const part = { kind: 'stone-wall', s: 0, u: 0, h: 0, rot: 1 };
const house = { v: 1, footprintM: [2, 2], parts: [part], tags: ['home'] };

async function setup() {
  const d1 = createReportsD1();
  afterEachCleanup.push(d1.close);
  d1.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  const files = new Map<string, string>();
  const bucket = {
    put: vi.fn(async (key: string, body: string) => {
      files.set(key, body);
    }),
    get: vi.fn(async (key: string) => (files.has(key) ? new Response(files.get(key)) : null)),
    delete: vi.fn(async (key: string) => {
      files.delete(key);
    }),
  };
  const env = { ENV: 'dev', OBS_DB: d1.db, BLUEPRINTS_BUCKET: bucket } as unknown as Env;
  async function cookie() {
    const result = await resolveServerIdentity(new Request(origin), env);
    if (!result.ok || !result.setCookie) throw new Error('expected signed cookie');
    return result.setCookie.split(';')[0] ?? '';
  }
  function call(
    owner: string,
    method = 'GET',
    path = '/home',
    body?: unknown,
    query = flags,
    headers = {},
  ) {
    return handleBlueprints(
      new Request(origin + base + path + query, {
        method,
        headers: { Cookie: owner, 'Content-Type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      }),
      env,
    );
  }
  return { d1, env, files, bucket, call, alice: await cookie(), bob: await cookie() };
}
const afterEachCleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of afterEachCleanup.splice(0)) close();
});

it('scopes every operation to the verified identity, including identical local ids', async () => {
  const { alice, bob, call, files, bucket } = await setup();
  expect((await call(alice, 'PUT', '/home', house)).status).toBe(204);
  const list = await call(alice, 'GET', '');
  expect(list.headers.get('Cache-Control')).toBe('no-store');
  expect(await list.json()).toEqual({
    blueprints: [{ id: 'home', tags: ['home'], partCount: 1, updatedAt: expect.any(Number) }],
  });
  expect(await (await call(bob, 'GET', '')).json()).toEqual({ blueprints: [] });
  expect((await call(bob, 'GET', '/home', undefined, `${flags}&owner=alice`)).status).toBe(404);
  expect(bucket.get).not.toHaveBeenCalled();
  expect((await call(bob, 'DELETE')).status).toBe(404);
  expect((await call(bob, 'PUT', '/home', { ...house, tags: [] })).status).toBe(204);
  expect(await (await call(alice)).json()).toEqual(house);
  expect((await call(alice, 'DELETE')).status).toBe(204);
  expect((await call(alice)).status).toBe(404);
  expect(files.size).toBe(1);
  expect(await (await call(bob)).json()).toEqual({ ...house, tags: [] });
});

it('follows a replacement or deletion between the owner lookup and the file read', async () => {
  const { alice, bob, bucket, call } = await setup();
  const updated = { ...house, tags: ['updated'] };
  await call(alice, 'PUT', '/home', house);
  await call(bob, 'PUT', '/home', house);
  const read = bucket.get.getMockImplementation();
  if (!read) throw new Error('missing bucket reader');
  bucket.get.mockImplementationOnce(async (key) => {
    await call(alice, 'PUT', '/home', updated);
    return read(key);
  });
  expect(await (await call(alice)).json()).toEqual(updated);
  bucket.get.mockImplementationOnce(async (key) => {
    await call(alice, 'DELETE');
    return read(key);
  });
  expect((await call(alice)).status).toBe(404);
  expect(await (await call(bob)).json()).toEqual(house);
});

it('reports a missing current file without repeatedly fetching it', async () => {
  const { alice, bucket, call, files } = await setup();
  await call(alice, 'PUT', '/home', house);
  files.clear();
  expect((await call(alice)).status).toBe(503);
  expect(bucket.get).toHaveBeenCalledTimes(1);
});

it('requires both flags and a signed existing identity, rejects cross-origin writes and bad paths', async () => {
  const { alice, call, d1 } = await setup();
  expect(isBlueprintPath(base)).toBe(true);
  expect(isBlueprintPath(`${base}/home`)).toBe(true);
  expect(isBlueprintPath(`${base}s`)).toBe(false);
  for (const query of ['', '?flags=sidekick-build', '?flags=sidekick', `${flags},no-sidekick`]) {
    expect((await call(alice, 'GET', '', undefined, query)).status).toBe(404);
  }
  for (const method of ['GET', 'PUT', 'DELETE']) {
    expect((await call('', method)).status).toBe(401);
    expect((await call(`${alice}0`, method)).status).toBe(401);
  }
  expect(
    (await call(alice, 'PUT', '/home', house, flags, { Origin: 'https://other.example' })).status,
  ).toBe(403);
  expect((await call(alice, 'GET', '/x%2fy')).status).toBe(404);
  expect((await call(alice, 'POST', '')).status).toBe(405);
  expect(d1.statements).toHaveLength(0);
});

it('bounds the stream and rejects scripts, invalid catalogue, geometry, material and oversized parts before upload', async () => {
  const { alice, call, bucket } = await setup();
  for (const bad of [
    null,
    { ...house, script: 'run' },
    { ...house, parts: Array(513).fill(part) },
    ...[{ kind: 'ghost' }, { h: 20 }, { s: -1 }, { mat: 3 }, { rot: 4 }, { owner: 'bob' }].map(
      (change) => ({ ...house, parts: [{ ...part, ...change }] }),
    ),
  ]) {
    expect((await call(alice, 'PUT', '/home', bad)).status).toBe(400);
  }
  expect((await call(alice, 'PUT', '/home', { ...house, tags: ['é'.repeat(33000)] })).status).toBe(
    413,
  );
  expect(bucket.put).not.toHaveBeenCalled();
});

it('atomically limits each library to 100 files but allows replacement and cleans superseded versions', async () => {
  const { alice, bob, call, d1, files, bucket } = await setup();
  await call(alice, 'PUT', '/home', house);
  d1.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<98)
    INSERT INTO blueprints SELECT owner, 'id'||i, 'key'||i, tags, part_count, updated_at FROM blueprints, n WHERE id='home'`);
  const race = await Promise.all(['/a', '/b'].map((id) => call(alice, 'PUT', id, house)));
  expect(race.map((r) => r.status).sort()).toEqual([204, 409]);
  expect(files.size).toBe(2);
  expect((await call(bob, 'PUT', '/home', house)).status).toBe(204);
  expect((await call(alice, 'PUT', '/home', { ...house, tags: [] })).status).toBe(204);
  expect(files.size).toBe(3);
  bucket.put.mockRejectedValueOnce(new Error('offline'));
  expect((await call(alice, 'PUT', '/home', house)).status).toBe(503);
  expect(await (await call(alice)).json()).toEqual({ ...house, tags: [] });
});

it('reclaims unpublished files after D1 rollback without removing a committed file on lost acknowledgement', async () => {
  const { alice, call, d1, files } = await setup();
  const batch = d1.db.batch.bind(d1.db);
  const spy = vi.spyOn(d1.db, 'batch').mockRejectedValueOnce(new Error('rolled back'));
  expect((await call(alice, 'PUT', '/home', house)).status).toBe(503);
  expect(files.size).toBe(0);
  spy.mockImplementationOnce(async (statements) => {
    await batch(statements);
    throw new Error('lost response');
  });
  expect((await call(alice, 'PUT', '/home', house)).status).toBe(503);
  expect(await (await call(alice)).json()).toEqual(house);
});

it('checks both Workers limits before storage', async () => {
  const { alice, env, call, bucket } = await setup();
  const limit = vi.fn(async () => ({ success: false }));
  const ip = vi.fn(async () => ({ success: true }));
  Object.assign(env, { RL_WORLD_WRITE_ID: { limit }, RL_WORLD_WRITE_IP: { limit: ip } });
  expect((await call(alice, 'PUT', '/home', house)).status).toBe(429);
  expect(limit).toHaveBeenCalled();
  expect(ip).toHaveBeenCalled();
  expect(bucket.put).not.toHaveBeenCalled();
});
