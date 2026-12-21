import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { TILE_BASE_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { resolveServerIdentity } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { RateLimiter } from '../lib/rate-limit.ts';
import { route } from '../router.ts';
import { HourlyEditRateLimiter } from '../shared-edits/store.ts';
import { chunkAndRegionForPos } from '../shared-edits/validate.ts';
import { handleAdmin } from './admin.ts';
import {
  DEFAULT_SPAWN_PROTECTED_ZONE,
  handleAdminSharedEditsRollback,
  handleSharedEdits,
  isSharedEditsPath,
} from './shared-edits.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sharedEditsMigrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-edits.sql'),
  'utf8',
);
const sharedWorldMigrationSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-world.sql'),
  'utf8',
);

const CIRC_M = 262_144;

function makeSqliteD1(): { db: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(sharedWorldMigrationSql);
  raw.exec(sharedEditsMigrationSql);
  raw.exec(readFileSync(join(here, '../../migrations/2026-12-21-land-claims.sql'), 'utf8'));

  const makeStatement = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return makeStatement(sql, values as SQLInputValue[]);
      },
      async first<T>() {
        const stmt = raw.prepare(sql);
        const row = stmt.get(...params) as T | undefined;
        return row ?? null;
      },
      async all<T>() {
        const stmt = raw.prepare(sql);
        const results = stmt.all(...params) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        const stmt = raw.prepare(sql);
        const info = stmt.run(...params);
        return {
          results: [],
          success: true,
          meta: { changes: Number(info.changes ?? 0) },
        };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
  } as unknown as D1Database;

  return { db, raw };
}

function makeEnv(db: D1Database, envMode: Env['ENV'] = 'dev'): Env {
  return {
    ASSETS: {} as Fetcher,
    OBS_DB: db,
    ISOLATION_MODE: 'enforce',
    ENV: envMode,
  };
}

function postAs(headers: Record<string, string>) {
  return (url: string, body: unknown, contentType = 'application/json'): Request => {
    return new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': contentType, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    });
  };
}
const anonymousPost = postAs({});
const SAFE_POS = { ts0: 4, s: 48, u: 120, h: 12 };

function makeDigOp(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'dig',
    action: 'carve',
    entityId: 'dig-01',
    clientOpId: 'op-dig-01',
    authorId: 'explorer-ada',
    authorKind: 'human',
    simTimeS: 42.5,
    payload: { pos: SAFE_POS, radiusM: 1.5, strength: 0.75 },
    ...overrides,
  };
}

function makeBuildOp(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'build',
    action: 'place',
    entityId: 'wall-01',
    clientOpId: 'op-wall-01',
    authorId: 'explorer-ada',
    authorKind: 'human',
    simTimeS: 50,
    payload: { pos: SAFE_POS, partKind: 'wall', material: 'stone', yawDeg: 90 },
    ...overrides,
  };
}

describe('shared land permissions', () => {
  const url = 'https://arcward.app/_/w/amber-hollow/edits';
  it('filters the snapshot by verified player and enforces it at insert, including agents and brush overlap', async () => {
    const { db, raw } = makeSqliteD1();
    const env = makeEnv(db);
    const owner = await testSession(env);
    const visitor = await testSession(env);
    const guest = await testSession(env);
    const add = raw.prepare(`INSERT INTO land_claims
      (ring_key, tiles, ts0, s, u, half_m, owner_id, editors, expires_ms)
      VALUES (?, 4096, 4, 50, 120, 1, ?, ?, ?)`);
    add.run('amber-hollow', owner.playerId, JSON.stringify([guest.playerId]), Date.now() + 60000);
    add.run('amber-hollow', visitor.playerId, '[]', 1);
    add.run('another-ring', visitor.playerId, '[]', Date.now() + 60000);
    const snapshot = async (Cookie: string) =>
      handleSharedEdits(new Request(`${url}/claims`, { headers: { Cookie } }), env);
    const response = await snapshot(visitor.human.Cookie);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(await response.json()).toEqual({
      ringKey: 'amber-hollow',
      owner: visitor.playerId,
      denied: [{ ts0: 4, s: 50, u: 120, halfM: 1 }],
    });
    expect(await (await snapshot(owner.human.Cookie)).json()).toMatchObject({ denied: [] });
    const submit = (headers: Record<string, string>, op: unknown) =>
      handleSharedEdits(postAs(headers)(url, op), env);
    expect((await submit(visitor.human, makeBuildOp({ authorId: owner.playerId }))).status).toBe(
      403,
    );
    expect((await submit(visitor.agent, makeDigOp())).status).toBe(403);
    expect(raw.prepare('SELECT count(*) AS n FROM shared_edit_ops').get()).toMatchObject({ n: 0 });
    expect((await submit(owner.agent, makeBuildOp())).status).toBe(201);
    expect((await submit(guest.human, makeDigOp())).status).toBe(201);
  });

  it('never treats an unauthenticated or truncated snapshot as permission', async () => {
    const { db, raw } = makeSqliteD1();
    const env = makeEnv(db);
    const path = `${url}/claims`;
    expect((await handleSharedEdits(new Request(path), env)).status).toBe(401);
    raw.exec(`WITH RECURSIVE parcels(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM parcels WHERE x<1025)
      INSERT INTO land_claims (ring_key,tiles,ts0,s,u,half_m,owner_id,expires_ms)
      SELECT 'amber-hollow',4096,x,0,100,1,'other',500 FROM parcels`);
    const headers = (await testSession(env)).agent;
    const get = (time: number) =>
      handleSharedEdits(new Request(path, { headers }), env, { now: () => time });
    expect((await get(499)).status).toBe(503);
    expect(await (await get(500)).json()).toMatchObject({ denied: [] });
  });

  it('checks both old and new sites across the seam even for the part owner', async () => {
    const { db, raw } = makeSqliteD1();
    const env = makeEnv(db);
    const post = postAs((await testSession(env)).human);
    const submit = (op: unknown) =>
      handleSharedEdits(post(url, op), env, { circumferenceM: CIRC_M });
    const pos = { ...SAFE_POS, ts0: -1, s: 63.5 };
    expect(
      (
        await submit(
          makeBuildOp({ payload: { pos, partKind: 'wall', material: 'stone', yawDeg: 90 } }),
        )
      ).status,
    ).toBe(201);
    raw
      .prepare(`INSERT INTO land_claims (ring_key,tiles,ts0,s,u,half_m,owner_id,expires_ms)
      VALUES ('amber-hollow',4096,0,1,120,1,'someone',?)`)
      .run(Date.now() + 60000);
    expect((await submit(makeBuildOp({ clientOpId: 'move' }))).status).toBe(403);
    const { chunk, rs, ru } = chunkAndRegionForPos(SAFE_POS, CIRC_M);
    expect(
      (
        await submit(
          makeBuildOp({ action: 'remove', clientOpId: 'delete', ...chunk, rs, ru, payload: {} }),
        )
      ).status,
    ).toBe(403);
    expect((await submit(makeDigOp())).status).toBe(201);
  });
});

describe('verified build owners', () => {
  it('ignores claimed authors, including a copied real id, before ownership and replay checks', async () => {
    const { db } = makeSqliteD1();
    const env = makeEnv(db);
    const url = 'https://arcward.app/_/w/amber-hollow/edits';
    const placed = await handleSharedEdits(
      anonymousPost(url, makeBuildOp({ authorKind: 'agent', authorId: 'agent:fake:owner' })),
      env,
    );
    expect(placed.status).toBe(201);
    const ownerCookie = placed.headers.get('set-cookie')?.split(';')[0] ?? '';
    const owner = ownerCookie.slice('arcward_id='.length).split('.')[0];
    expect(owner).toMatch(/^p_[a-f0-9]{32}$/);
    expect(await placed.json()).toMatchObject({ op: { authorId: owner, authorKind: 'human' } });
    const { chunk, rs, ru } = chunkAndRegionForPos(SAFE_POS, CIRC_M);
    const remove = () =>
      anonymousPost(
        url,
        makeBuildOp({
          authorId: owner,
          clientOpId: 'remove-copy',
          action: 'remove',
          ...chunk,
          rs,
          ru,
          payload: {},
        }),
      );
    const other = await testSession(env);
    const overwrite = await handleSharedEdits(
      postAs(other.human)(url, makeBuildOp({ authorId: owner, clientOpId: 'replace-owner' })),
      env,
    );
    expect(overwrite.status).toBe(403);
    const attempt = remove();
    attempt.headers.set('Cookie', other.human.Cookie);
    const theft = await handleSharedEdits(attempt, env);
    expect(theft.status).toBe(403);
    expect(await theft.json()).toMatchObject({ code: 'forbidden_owner' });
    const valid = remove();
    valid.headers.set('Cookie', ownerCookie);
    expect((await handleSharedEdits(valid, env)).status).toBe(201);
  });
});

describe('isSharedEditsPath routing predicate', () => {
  it('matches only /_/w/:ringKey/edits and subpaths without intercepting Phase-1 world routes', () => {
    expect(isSharedEditsPath('/_/w/amber-hollow/edits')).toBe(true);
    expect(isSharedEditsPath('/_/w/amber-hollow/edits/rollback')).toBe(true);
    expect(isSharedEditsPath('/_/w/amber-hollow/edits/region/0/0')).toBe(true);
    expect(isSharedEditsPath('/_/w/amber-hollow/edits/12/0/-4')).toBe(true);
    expect(isSharedEditsPath('/_/w/amber-hollow/ops')).toBe(false);
    expect(isSharedEditsPath('/_/w/amber-hollow/region/0/0')).toBe(false);
    expect(isSharedEditsPath('/_/w//edits')).toBe(false);
    expect(isSharedEditsPath('/_/health')).toBe(false);
  });
});

describe('Phase-3 shared-edits HTTP routes (/_/w/:ringKey/edits*)', () => {
  it('submits ops (201), deduplicates retries (200), rejects conflicts (409), and streams chunk edits', async () => {
    const { db } = makeSqliteD1();
    const env = makeEnv(db);
    const session = await testSession(env);
    const postJson = postAs(session.human);
    const limiter = new HourlyEditRateLimiter(10, 5);
    const opts = { circumferenceM: CIRC_M, limiter, now: () => 1_700_000_000_000 };

    // 1. Submit new dig op -> 201
    const res1 = await handleSharedEdits(
      postJson('https://arcward.app/_/w/amber-hollow/edits', makeDigOp()),
      env,
      opts,
    );
    expect(res1.status).toBe(201);
    expect(res1.headers.get('Cache-Control')).toBe('no-store');
    const body1 = (await res1.json()) as {
      ok: boolean;
      duplicate: boolean;
      seq: number;
      chunkOpCount: number;
      op: { seq: number; chunk: { chunkX: number; chunkY: number; chunkZ: number } };
    };
    expect(body1.ok).toBe(true);
    expect(body1.duplicate).toBe(false);
    expect(body1.seq).toBeGreaterThan(0);
    expect(body1.chunkOpCount).toBe(1);
    const { chunk } = chunkAndRegionForPos(SAFE_POS, CIRC_M);
    expect(body1.op.chunk).toEqual(chunk);

    // 2. Idempotent retry -> 200 duplicate: true, same seq
    const res2 = await handleSharedEdits(
      postJson('https://arcward.app/_/w/amber-hollow/edits', makeDigOp()),
      env,
      opts,
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as { ok: boolean; duplicate: boolean; seq: number };
    expect(body2.ok).toBe(true);
    expect(body2.duplicate).toBe(true);
    expect(body2.seq).toBe(body1.seq);

    // 3. Conflicting clientOpId reuse -> 409 conflict
    const res3 = await handleSharedEdits(
      postJson(
        'https://arcward.app/_/w/amber-hollow/edits',
        makeDigOp({ entityId: 'dig-other-entity' }),
      ),
      env,
      opts,
    );
    expect(res3.status).toBe(409);
    const body3 = (await res3.json()) as { ok: boolean; code: string };
    expect(body3.ok).toBe(false);
    expect(body3.code).toBe('conflict');

    // 4. Add an agent build op in the same chunk -> 201
    const res4 = await handleSharedEdits(
      postAs(session.agent)(
        'https://arcward.app/_/w/amber-hollow/edits',
        makeBuildOp({
          clientOpId: 'op-agent-build-1',
          entityId: 'beacon-1',
          authorId: 'agent:gemini:scout-1',
          authorKind: 'agent',
        }),
      ),
      env,
      opts,
    );
    expect(res4.status).toBe(201);

    // 5. GET chunk edits with since=0 returns both human + agent ops
    const getAll = await handleSharedEdits(
      new Request(
        `https://arcward.app/_/w/amber-hollow/edits/${chunk.chunkX}/${chunk.chunkY}/${chunk.chunkZ}?since=0`,
      ),
      env,
      opts,
    );
    expect(getAll.status).toBe(200);
    expect(getAll.headers.get('Cache-Control')).toBe('no-store');
    const allJson = (await getAll.json()) as {
      ringKey: string;
      nextSeq: number;
      ops: { authorKind: string; seq: number }[];
    };
    expect(allJson.ringKey).toBe('amber-hollow');
    expect(allJson.ops).toHaveLength(2);
    expect(allJson.nextSeq).toBe(allJson.ops[1]?.seq);

    // 6. GET chunk edits with hideAgents=1 filters out agent ops
    const getHumanOnly = await handleSharedEdits(
      new Request(
        `https://arcward.app/_/w/amber-hollow/edits/${chunk.chunkX}/${chunk.chunkY}/${chunk.chunkZ}?since=0&hideAgents=1`,
      ),
      env,
      opts,
    );
    expect(getHumanOnly.status).toBe(200);
    const humanJson = (await getHumanOnly.json()) as { ops: { authorKind: string }[] };
    expect(humanJson.ops).toHaveLength(1);
    expect(humanJson.ops[0]?.authorKind).toBe('human');
    const rollback = await handleAdminSharedEditsRollback(
      postJson('https://arcward.app/admin/api/world/rollback-edits', {
        authorId: session.playerId,
      }),
      env,
    );
    expect(await rollback.json()).toMatchObject({ hiddenCount: 2 });
  });

  it('enforces 35 m spawn protected zone (wrap-safe), build ownership (403), and hourly quota (429)', async () => {
    const { db } = makeSqliteD1();
    const env = makeEnv(db);
    const limiter = new HourlyEditRateLimiter(2, 1);
    const opts = { circumferenceM: CIRC_M, limiter, now: () => 1_700_000_000_000 };

    // Inside default 35 m spawn-origin zone via wrap across s = circumferenceM - 10 m
    const postJson = postAs((await testSession(env)).human);
    const wrappedNearSpawn = { ts0: CIRC_M / TILE_BASE_M - 1, s: TILE_BASE_M - 10, u: 0, h: 5 };
    expect(DEFAULT_SPAWN_PROTECTED_ZONE.radiusM).toBe(35);
    const resSpawn = await handleSharedEdits(
      postJson(
        'https://arcward.app/_/w/amber-hollow/edits',
        makeDigOp({
          clientOpId: 'op-spawn-violation',
          payload: { pos: wrappedNearSpawn, radiusM: 1.0, strength: 0.5 },
        }),
      ),
      env,
      opts,
    );
    expect(resSpawn.status).toBe(403);
    const spawnJson = (await resSpawn.json()) as { ok: boolean; code: string };
    expect(spawnJson.ok).toBe(false);
    expect(spawnJson.code).toBe('protected_zone');

    // Place build part as ada (uses 1/2 quota)
    const placed = await handleSharedEdits(
      postJson('https://arcward.app/_/w/amber-hollow/edits', makeBuildOp()),
      env,
      opts,
    );
    expect(placed.status).toBe(201);
    const { chunk, rs, ru } = chunkAndRegionForPos(SAFE_POS, CIRC_M);

    // Another author attempting build remove -> 403 forbidden_owner
    const stolen = await handleSharedEdits(
      anonymousPost('https://arcward.app/_/w/amber-hollow/edits', {
        kind: 'build',
        action: 'remove',
        entityId: 'wall-01',
        clientOpId: 'op-steal-wall',
        authorId: 'explorer-bob',
        authorKind: 'human',
        simTimeS: 60,
        chunkX: chunk.chunkX,
        chunkY: chunk.chunkY,
        chunkZ: chunk.chunkZ,
        rs,
        ru,
        payload: {},
      }),
      env,
      opts,
    );
    expect(stolen.status).toBe(403);
    expect(((await stolen.json()) as { code: string }).code).toBe('forbidden_owner');

    // Owner removes own part -> 201 (uses 2/2 quota)
    const ownRemove = await handleSharedEdits(
      postJson('https://arcward.app/_/w/amber-hollow/edits', {
        kind: 'build',
        action: 'remove',
        entityId: 'wall-01',
        clientOpId: 'op-remove-wall-own',
        authorId: 'explorer-ada',
        authorKind: 'human',
        simTimeS: 61,
        chunkX: chunk.chunkX,
        chunkY: chunk.chunkY,
        chunkZ: chunk.chunkZ,
        rs,
        ru,
        payload: {},
      }),
      env,
      opts,
    );
    expect(ownRemove.status).toBe(201);

    // 3rd op from ada -> 429 rate_limited
    const limited = await handleSharedEdits(
      postJson(
        'https://arcward.app/_/w/amber-hollow/edits',
        makeDigOp({ clientOpId: 'op-ada-over-quota' }),
      ),
      env,
      opts,
    );
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as { code: string }).code).toBe('rate_limited');

    // Idempotent retry of earlier op STILL succeeds (200) even while quota is full
    const retryAfterQuota = await handleSharedEdits(
      postJson('https://arcward.app/_/w/amber-hollow/edits', makeBuildOp()),
      env,
      opts,
    );
    expect(retryAfterQuota.status).toBe(200);
  });

  it('auto-compacts chunk snapshots above threshold and invalidates snapshots on ring/admin rollback', async () => {
    const { db } = makeSqliteD1();
    const env = makeEnv(db);
    const limiter = new HourlyEditRateLimiter(100, 100);
    const session = await testSession(env);
    const postJson = postAs(session.human);
    const rollbackLimiter = new RateLimiter(2, 0.01);
    const opts = {
      circumferenceM: CIRC_M,
      limiter,
      rollbackLimiter,
      compactionThreshold: 2,
      now: () => 1_700_000_000_000,
    };
    const { chunk } = chunkAndRegionForPos(SAFE_POS, CIRC_M);

    // Submit 3 ops to cross threshold=2 and trigger automatic snapshot compaction
    for (let i = 1; i <= 3; i++) {
      const r = await handleSharedEdits(
        postJson(
          'https://arcward.app/_/w/amber-hollow/edits',
          makeBuildOp({
            entityId: `pillar-${i}`,
            clientOpId: `op-pillar-${i}`,
            authorId: 'explorer-ada',
          }),
        ),
        env,
        opts,
      );
      expect(r.status).toBe(201);
      const j = (await r.json()) as {
        needsCompaction: boolean;
        compacted?: boolean;
        snapshotHash?: string;
      };
      if (i === 3) {
        expect(j.needsCompaction).toBe(true);
        expect(j.compacted).toBe(true);
        expect(j.snapshotHash).toMatch(/^[0-9a-f]{8}$/);
      }
    }

    // Also place 1 edit on a second ring by the same author
    const secondRing = await handleSharedEdits(
      postJson(
        'https://arcward.app/_/w/cobalt-arch/edits',
        makeDigOp({ clientOpId: 'op-cobalt-1', authorId: 'explorer-ada' }),
      ),
      env,
      opts,
    );
    expect(secondRing.status).toBe(201);

    // GET chunk on amber-hollow returns the compacted snapshot + 0 trailing ops
    const snapRes = await handleSharedEdits(
      new Request(
        `https://arcward.app/_/w/amber-hollow/edits/${chunk.chunkX}/${chunk.chunkY}/${chunk.chunkZ}?since=0`,
      ),
      env,
      opts,
    );
    const snapJson = (await snapRes.json()) as {
      snapshot: { opCount: number; snapshotHash: string } | null;
      ops: unknown[];
    };
    expect(snapJson.snapshot).not.toBeNull();
    expect(snapJson.snapshot?.opCount).toBe(3);
    expect(snapJson.ops).toHaveLength(0);

    // Public unauthenticated rollback is rejected (403 forbidden) and leaves edits & snapshot intact (#2584)
    const anonRbRes = await handleSharedEdits(
      postJson('https://arcward.app/_/w/amber-hollow/edits/rollback', {
        authorId: 'explorer-ada',
      }),
      env,
      opts,
    );
    expect(anonRbRes.status).toBe(403);
    expect(await anonRbRes.json()).toMatchObject({ ok: false, code: 'forbidden' });

    const routedAnonRb = await route(
      postJson('https://arcward.app/_/w/amber-hollow/edits/rollback', {
        authorId: 'explorer-ada',
      }),
      makeEnv(db, 'prod'),
    );
    expect(routedAnonRb.status).toBe(403);
    expect(await routedAnonRb.json()).toMatchObject({ ok: false, code: 'forbidden' });

    // amber-hollow snapshot and ops remain untouched after anonymous rollback attempt
    const intactAfterAnon = await handleSharedEdits(
      new Request(
        `https://arcward.app/_/w/amber-hollow/edits/${chunk.chunkX}/${chunk.chunkY}/${chunk.chunkZ}?since=0`,
      ),
      env,
      opts,
    );
    const intactJson = (await intactAfterAnon.json()) as {
      snapshot: { opCount: number } | null;
      ops: unknown[];
    };
    expect(intactJson.snapshot?.opCount).toBe(3);

    // Authoritative ring-scoped rollback behind /admin hides amber-hollow edits & invalidates snapshot
    const rbRes = await handleAdminSharedEditsRollback(
      postJson('https://arcward.app/admin/api/world/rollback-edits', {
        authorId: session.playerId,
        ringKey: 'amber-hollow',
      }),
      env,
    );
    expect(rbRes.status).toBe(200);
    const rbJson = (await rbRes.json()) as {
      ok: boolean;
      ringKey: string;
      hiddenCount: number;
      invalidatedChunks: number;
    };
    expect(rbJson).toMatchObject({
      ok: true,
      ringKey: 'amber-hollow',
      hiddenCount: 3,
      invalidatedChunks: 1,
    });

    // amber-hollow chunk is now empty with null snapshot
    const afterRb = await handleSharedEdits(
      new Request(
        `https://arcward.app/_/w/amber-hollow/edits/${chunk.chunkX}/${chunk.chunkY}/${chunk.chunkZ}?since=0`,
      ),
      env,
      opts,
    );
    const afterRbJson = (await afterRb.json()) as { snapshot: unknown; ops: unknown[] };
    expect(afterRbJson.snapshot).toBeNull();
    expect(afterRbJson.ops).toHaveLength(0);

    // cobalt-arch edit still exists until global admin rollback
    const cobaltBefore = await handleSharedEdits(
      new Request(
        `https://arcward.app/_/w/cobalt-arch/edits/${chunk.chunkX}/${chunk.chunkY}/${chunk.chunkZ}?since=0`,
      ),
      env,
      opts,
    );
    expect(((await cobaltBefore.json()) as { ops: unknown[] }).ops).toHaveLength(1);

    // Admin global rollback hides remaining cobalt-arch edit
    const adminRb = await handleAdminSharedEditsRollback(
      postJson('https://arcward.app/admin/api/world/rollback-edits', {
        authorId: session.playerId,
      }),
      env,
    );
    expect(adminRb.status).toBe(200);
    expect(adminRb.headers.get('Cache-Control')).toBe('no-store');
    expect(await adminRb.json()).toMatchObject({
      ok: true,
      authorId: session.playerId,
      hiddenCount: 1,
      invalidatedChunks: 0,
    });
  });

  it('rejects malformed methods, media types, oversized bodies, invalid params, and unauthed admin calls', async () => {
    const { db } = makeSqliteD1();
    const devEnv = makeEnv(db, 'dev');
    const session = await testSession(devEnv);
    const postJson = postAs(session.human);
    const prodEnv = makeEnv(db, 'prod');

    // Wrong methods -> 405
    expect(
      (await handleSharedEdits(new Request('https://arcward.app/_/w/amber-hollow/edits'), devEnv))
        .status,
    ).toBe(405);
    expect(
      (
        await handleSharedEdits(
          new Request('https://arcward.app/_/w/amber-hollow/edits/0/0/0', { method: 'POST' }),
          devEnv,
        )
      ).status,
    ).toBe(405);
    expect(
      (
        await handleSharedEdits(
          new Request('https://arcward.app/_/w/amber-hollow/edits/rollback'),
          devEnv,
        )
      ).status,
    ).toBe(405);

    // Non-JSON Content-Type -> 415
    expect(
      (
        await handleSharedEdits(
          postJson('https://arcward.app/_/w/amber-hollow/edits', '{}', 'text/plain'),
          devEnv,
        )
      ).status,
    ).toBe(415);

    // Oversized body (>16 KiB) -> 413
    expect(
      (
        await handleSharedEdits(
          postJson('https://arcward.app/_/w/amber-hollow/edits', 'x'.repeat(20_000)),
          devEnv,
        )
      ).status,
    ).toBe(413);

    // Invalid JSON / invalid ringKey / invalid chunk coords / invalid query params -> 400
    expect(
      (
        await handleSharedEdits(
          postJson('https://arcward.app/_/w/amber-hollow/edits', '{not-json'),
          devEnv,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleSharedEdits(
          postJson('https://arcward.app/_/w/bad%20ring/edits', makeDigOp()),
          devEnv,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleSharedEdits(
          new Request('https://arcward.app/_/w/amber-hollow/edits/1.5/0/0'),
          devEnv,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleSharedEdits(
          new Request('https://arcward.app/_/w/amber-hollow/edits/0/0/0?since=-1'),
          devEnv,
        )
      ).status,
    ).toBe(400);

    // Admin endpoint hidden (404) in prod without Cloudflare Access JWT, with X-Robots-Tag: noindex (#4763)
    const unauthedAdmin = await handleAdmin(
      postJson('https://arcward.app/admin/api/world/rollback-edits', { authorId: 'explorer-ada' }),
      prodEnv,
    );
    expect(unauthedAdmin.status).toBe(404);
    expect(unauthedAdmin.headers.get('X-Robots-Tag')).toBe('noindex');

    // Admin rollback-edits requires Content-Type: application/json (415) (#4763)
    const nonJsonRb = await handleAdminSharedEditsRollback(
      new Request('https://arcward.app/admin/api/world/rollback-edits', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain' },
        body: JSON.stringify({ authorId: 'explorer-ada' }),
      }),
      devEnv,
    );
    expect(nonJsonRb.status).toBe(415);

    // Secondary IP bucket blocks rotated authorIds from the same CF-Connecting-IP (#4763)
    const editIpLimiter = new HourlyEditRateLimiter(2, 2);
    for (let i = 1; i <= 3; i++) {
      const ipRes = await handleSharedEdits(
        new Request('https://arcward.app/_/w/amber-hollow/edits', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '198.51.100.77',
          },
          body: JSON.stringify(
            makeDigOp({ clientOpId: `ip-rot-${i}`, authorId: `rot-author-${i}` }),
          ),
        }),
        devEnv,
        { ipLimiter: editIpLimiter },
      );
      expect(ipRes.status).toBe(i <= 2 ? 201 : 429);
    }

    // Stream read failure and bad URL map to 400 (#4763)
    const brokenEditsReq = new Request('https://arcward.app/_/w/amber-hollow/edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: new ReadableStream<Uint8Array>({
        pull() {
          throw new Error('stream aborted');
        },
      }),
      duplex: 'half',
    } as RequestInit);
    expect((await handleSharedEdits(brokenEditsReq, devEnv)).status).toBe(400);
    expect((await handleSharedEdits({ url: '::bad::' } as Request, devEnv)).status).toBe(400);

    // Full router dispatches both shared-edits and admin rollback-edits cleanly in dev
    const routedPost = await route(
      postJson('https://arcward.app/_/w/amber-hollow/edits', makeDigOp({ clientOpId: 'routed-1' })),
      devEnv,
    );
    expect(routedPost.status).toBe(201);
    const routedAdmin = await route(
      postJson('https://arcward.app/admin/api/world/rollback-edits', {
        authorId: session.playerId,
        ringKey: 'amber-hollow',
      }),
      devEnv,
    );
    expect(routedAdmin.status).toBe(200);
    expect(routedAdmin.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(routedAdmin.headers.get('Cache-Control')).toBe('no-store');
    expect(await routedAdmin.json()).toMatchObject({
      ok: true,
      authorId: session.playerId,
      ringKey: 'amber-hollow',
      hiddenCount: 1,
    });
  });

  it('reports verified viewerAuthorId on chunk GET from signed cookies across two jars without minting or leaking signatures (#5571)', async () => {
    const { db } = makeSqliteD1();
    const env = makeEnv(db);
    const mintReq = () => new Request('https://arcward.app/w/amber-hollow');
    const idA = await resolveServerIdentity(mintReq(), env);
    const idB = await resolveServerIdentity(mintReq(), env);
    expect(idA.ok && idA.setCookie).toBeTruthy();
    expect(idB.ok && idB.setCookie).toBeTruthy();
    if (!idA.ok || !idA.setCookie || !idB.ok || !idB.setCookie) return;

    const cookiePairA = idA.setCookie.split(';')[0] ?? '';
    const cookiePairB = idB.setCookie.split(';')[0] ?? '';
    const sigA = cookiePairA.split('.')[1] ?? '';
    const sigB = cookiePairB.split('.')[1] ?? '';
    expect(sigA).toMatch(/^[0-9a-f]{64}$/);
    expect(sigB).toMatch(/^[0-9a-f]{64}$/);
    expect(idA.playerId).not.toBe(idB.playerId);

    const chunkUrl = 'https://arcward.app/_/w/amber-hollow/edits/1/0/0?since=0';

    // Jar A gets its verified playerId with no Set-Cookie and zero signature leakage.
    const resA = await handleSharedEdits(
      new Request(chunkUrl, { headers: { Cookie: cookiePairA } }),
      env,
    );
    expect(resA.status).toBe(200);
    expect(resA.headers.get('Cache-Control')).toBe('no-store');
    expect(resA.headers.get('Vary')).toBe('Cookie');
    expect(resA.headers.get('Set-Cookie')).toBeNull();
    const textA = await resA.text();
    expect(textA).not.toContain(sigA);
    expect(textA).not.toContain('arcward_id=');
    expect((JSON.parse(textA) as { viewerAuthorId: string | null }).viewerAuthorId).toBe(
      idA.playerId,
    );

    // Jar B gets its distinct verified playerId with zero signature leakage.
    const resB = await handleSharedEdits(
      new Request(chunkUrl, { headers: { Cookie: cookiePairB } }),
      env,
    );
    expect(resB.status).toBe(200);
    expect(resB.headers.get('Set-Cookie')).toBeNull();
    const textB = await resB.text();
    expect(textB).not.toContain(sigB);
    expect((JSON.parse(textB) as { viewerAuthorId: string | null }).viewerAuthorId).toBe(
      idB.playerId,
    );

    // Anonymous, unrelated-cookie, tampered-signature, and spoofed query-string GETs return null without minting.
    for (const req of [
      new Request(chunkUrl),
      new Request(chunkUrl, { headers: { Cookie: 'theme=dark; other_arcward_id=ignored' } }),
      new Request(chunkUrl, {
        headers: { Cookie: `arcward_id=${idA.playerId}.${'0'.repeat(64)}` },
      }),
      new Request(`${chunkUrl}&viewerAuthorId=${idA.playerId}&viewerId=${idB.playerId}`),
    ]) {
      const res = await handleSharedEdits(req, env);
      expect(res.status).toBe(200);
      expect(res.headers.get('Set-Cookie')).toBeNull();
      expect(((await res.json()) as { viewerAuthorId: string | null }).viewerAuthorId).toBeNull();
    }
  });

  it('serves bounded region delta reads across adjacent chunks, enforces hideAgents/rollback/validation, and uses idx_shared_edit_ops_region (#6138)', async () => {
    const { db, raw } = makeSqliteD1();
    const env = makeEnv(db);
    const session = await testSession(env);
    const postHuman = postAs(session.human);
    const postAgent = postAs(session.agent);
    const opts = { circumferenceM: CIRC_M, now: () => 1_700_000_000_000 };

    const posA = { ts0: 4, s: 48, u: 120, h: 12 }; // chunkX=3, rs=0, ru=0
    const posB = { ts0: 4, s: 80, u: 120, h: 12 }; // adjacent chunkX=4, rs=0, ru=0
    const posOtherRegion = { ts0: 140, s: 16, u: 120, h: 12 }; // rs=1, ru=0

    expect(
      (
        await handleSharedEdits(
          postHuman(
            'https://arcward.app/_/w/amber-hollow/edits',
            makeDigOp({
              clientOpId: 'reg-1',
              entityId: 'dig-a',
              payload: { pos: posA, radiusM: 1, strength: 0.7 },
            }),
          ),
          env,
          opts,
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await handleSharedEdits(
          postAgent(
            'https://arcward.app/_/w/amber-hollow/edits',
            makeBuildOp({
              clientOpId: 'reg-2',
              entityId: 'wall-agent-b',
              authorId: session.agentId,
              authorKind: 'agent',
              payload: { pos: posB, partKind: 'wall', material: 'stone', yawDeg: 0 },
            }),
          ),
          env,
          opts,
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await handleSharedEdits(
          postHuman(
            'https://arcward.app/_/w/amber-hollow/edits',
            makeDigOp({
              clientOpId: 'reg-3',
              entityId: 'dig-b',
              payload: { pos: posB, radiusM: 1, strength: 0.5 },
            }),
          ),
          env,
          opts,
        )
      ).status,
    ).toBe(201);
    expect(
      (
        await handleSharedEdits(
          postHuman(
            'https://arcward.app/_/w/amber-hollow/edits',
            makeDigOp({
              clientOpId: 'reg-other',
              entityId: 'dig-other',
              payload: { pos: posOtherRegion, radiusM: 1, strength: 0.5 },
            }),
          ),
          env,
          opts,
        )
      ).status,
    ).toBe(201);

    const { rs, ru, chunk: chunkA } = chunkAndRegionForPos(posA, CIRC_M);
    const { chunk: chunkB } = chunkAndRegionForPos(posB, CIRC_M);
    expect(chunkB.chunkX).toBe(chunkA.chunkX + 1);

    // Bounded pagination: limit=2 returns first two ops + hasMore=true, then cursor page finishes cleanly.
    const page1 = await handleSharedEdits(
      new Request(`https://arcward.app/_/w/amber-hollow/edits/region/${rs}/${ru}?since=0&limit=2`, {
        headers: { Cookie: session.human.Cookie },
      }),
      env,
    );
    expect(page1.status).toBe(200);
    expect(page1.headers.get('Cache-Control')).toBe('no-store');
    expect(page1.headers.get('Vary')).toBe('Cookie');
    const json1 = (await page1.json()) as {
      ringKey: string;
      region: { rs: number; ru: number; edgeM: number; chunkEdgeM: number };
      since: number;
      nextSeq: number;
      hasMore: boolean;
      chunks: { chunkX: number; chunkY: number; chunkZ: number }[];
      ops: { entityId: string; seq: number }[];
      viewerAuthorId: string | null;
    };
    expect(json1.ringKey).toBe('amber-hollow');
    expect(json1.region).toEqual({ rs, ru, edgeM: 2048, chunkEdgeM: 32 });
    expect(json1.since).toBe(0);
    expect(json1.hasMore).toBe(true);
    expect(json1.ops.map((o) => o.entityId)).toEqual(['dig-a', 'wall-agent-b']);
    expect(json1.chunks).toEqual([chunkA, chunkB]);
    expect(json1.nextSeq).toBe(json1.ops[1]?.seq);
    expect(json1.viewerAuthorId).toBe(session.playerId);

    const page2 = await handleSharedEdits(
      new Request(
        `https://arcward.app/_/w/amber-hollow/edits/region/${rs}/${ru}?since=${json1.nextSeq}&limit=2`,
      ),
      env,
    );
    expect(page2.status).toBe(200);
    const json2 = (await page2.json()) as {
      hasMore: boolean;
      chunks: { chunkX: number; chunkY: number; chunkZ: number }[];
      ops: { entityId: string; seq: number }[];
      nextSeq: number;
      viewerAuthorId: string | null;
    };
    expect(json2.hasMore).toBe(false);
    expect(json2.ops.map((o) => o.entityId)).toEqual(['dig-b']);
    expect(json2.chunks).toEqual([chunkB]);
    expect(json2.viewerAuthorId).toBeNull();

    // hideAgents=1 filters out agent op and preserves human ops only.
    const humanOnly = await handleSharedEdits(
      new Request(
        `https://arcward.app/_/w/amber-hollow/edits/region/${rs}/${ru}?since=0&hideAgents=1`,
      ),
      env,
    );
    expect(humanOnly.status).toBe(200);
    const humanJson = (await humanOnly.json()) as { ops: { entityId: string }[] };
    expect(humanJson.ops.map((o) => o.entityId)).toEqual(['dig-a', 'dig-b']);

    // Validation & method errors on region delta read route.
    expect(
      (
        await handleSharedEdits(
          new Request(`https://arcward.app/_/w/amber-hollow/edits/region/${rs}/${ru}`, {
            method: 'POST',
          }),
          env,
        )
      ).status,
    ).toBe(405);
    expect(
      (
        await handleSharedEdits(
          new Request('https://arcward.app/_/w/amber-hollow/edits/region/1.5/0'),
          env,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleSharedEdits(
          new Request(`https://arcward.app/_/w/amber-hollow/edits/region/${rs}/${ru}?since=-1`),
          env,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleSharedEdits(
          new Request(`https://arcward.app/_/w/amber-hollow/edits/region/${rs}/${ru}?limit=abc`),
          env,
        )
      ).status,
    ).toBe(400);

    // Moderator rollback hides rolled-back edits from region delta reads.
    const rb = await handleAdminSharedEditsRollback(
      postAs({})('https://arcward.app/admin/api/world/rollback-edits', {
        authorId: session.agentId,
        ringKey: 'amber-hollow',
      }),
      env,
    );
    expect(rb.status).toBe(200);
    const afterRb = await handleSharedEdits(
      new Request(`https://arcward.app/_/w/amber-hollow/edits/region/${rs}/${ru}?since=0`),
      env,
    );
    expect(
      ((await afterRb.json()) as { ops: { entityId: string }[] }).ops.map((o) => o.entityId),
    ).toEqual(['dig-a', 'dig-b']);

    // Verify SQLite uses idx_shared_edit_ops_region without temp B-tree sorting.
    const plan = raw
      .prepare(
        `EXPLAIN QUERY PLAN SELECT seq FROM shared_edit_ops
         WHERE ring_key = ?1 AND rs = ?2 AND ru = ?3 AND hidden = 0 AND seq > ?4
         ORDER BY seq ASC LIMIT ?5`,
      )
      .all('amber-hollow', rs, ru, 0, 201) as { detail: string }[];
    expect(plan.map((r) => r.detail).join(' ')).toContain('idx_shared_edit_ops_region');
  });
});
