import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { route } from '../router.ts';
import { compactChunkSnapshot } from '../shared-edits/store.ts';
import { startTestWorker, type TestWorker } from '../test/worker.ts';
import { handleAdmin } from './admin.ts';
import {
  type AdminWorldSummaryResponse,
  classifySharedDirectoryMilestone,
  handleAdminWorldSummary,
  handleSharedDirectory,
  parseSharedWorldLocationPath,
  resolveSharedDirectoryBands,
  resolveSharedDirectoryOptionBPairCount,
  resolveSharedWorldHabitat,
  type SharedDirectoryResponse,
} from './shared-directory.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sharedWorldSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-world.sql'),
  'utf8',
);
const sharedEditsSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-edits.sql'),
  'utf8',
);

function makeSqliteD1(): { db: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec(sharedWorldSql);
  raw.exec(sharedEditsSql);

  const makeStatement = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
    ({
      bind(...values: unknown[]) {
        return makeStatement(sql, values as SQLInputValue[]);
      },
      async first<T>() {
        const row = raw.prepare(sql).get(...params) as T | undefined;
        return row ?? null;
      },
      async all<T>() {
        const results = raw.prepare(sql).all(...params) as T[];
        return { results, success: true, meta: { changes: 0 } };
      },
      async run() {
        const info = raw.prepare(sql).run(...params);
        return { results: [], success: true, meta: { changes: Number(info.changes ?? 0) } };
      },
    }) as unknown as D1PreparedStatement;

  const db = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
  } as unknown as D1Database;

  return { db, raw };
}

function makeEnv(db?: D1Database, envMode: Env['ENV'] = 'dev'): Env {
  return {
    ASSETS: {} as Fetcher,
    OBS_DB: db as D1Database,
    ISOLATION_MODE: 'enforce',
    ENV: envMode,
  };
}

describe('Shared-Worlds Directory (/_/w/directory) & Admin World Summary (/admin/api/world/summary)', () => {
  it('aggregates active /w/ worlds with zero PII, excludes hidden rows, enforces limit/methods, and handles unbound DB', async () => {
    const { db, raw } = makeSqliteD1();
    const now = 1_700_000_000_000;

    // Seed amber-hollow: 2 visible world_ops (region 0,0 and 1,0) + 1 visible agent edit in region (0,0) + 1 hidden op
    raw
      .prepare(
        `INSERT INTO world_ops
           (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'amber-hollow',
        0,
        0,
        'cairn',
        'place',
        'c1',
        'op1',
        'secret-human-ada',
        'human',
        10,
        now - 10_000,
        0,
        '{}',
      );
    raw
      .prepare(
        `INSERT INTO world_ops
           (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'amber-hollow',
        1,
        0,
        'echo-stone',
        'place',
        'e1',
        'op2',
        'secret-human-bob',
        'human',
        12,
        now - 5_000,
        0,
        '{}',
      );
    raw
      .prepare(
        `INSERT INTO world_ops
           (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'hidden-ring',
        0,
        0,
        'cairn',
        'place',
        'c-hidden',
        'op-hidden',
        'secret-griefer',
        'human',
        15,
        now - 1_000,
        1,
        '{}',
      );

    raw
      .prepare(
        `INSERT INTO shared_edit_ops
           (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'amber-hollow',
        1,
        0,
        1,
        0,
        0,
        'build',
        'place',
        'wall-1',
        'ed1',
        'agent:gemini:builder-7',
        'agent',
        20,
        now - 2_000,
        0,
        '{}',
      );

    // Older ring (>48h old) with 1 human edit only
    raw
      .prepare(
        `INSERT INTO shared_edit_ops
           (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'cobalt-arch',
        2,
        0,
        0,
        0,
        0,
        'dig',
        'carve',
        'dig-1',
        'ed2',
        'secret-human-ada',
        'human',
        5,
        now - 200_000_000,
        0,
        '{}',
      );

    // Compact 1 chunk snapshot on amber-hollow so totalSnapshots === 1
    await compactChunkSnapshot(
      db,
      'amber-hollow',
      { chunkX: 1, chunkY: 0, chunkZ: 1 },
      { now: () => now },
    );

    const devEnv = makeEnv(db, 'dev');
    const prodEnv = makeEnv(db, 'prod');

    // 1. Public directory returns sorted aggregate counts, ZERO author IDs, and max-age=15
    const dirRes = await route(new Request('https://arcward.app/_/w/directory?limit=10'), devEnv);
    expect(dirRes.status).toBe(200);
    expect(dirRes.headers.get('Cache-Control')).toBe('public, max-age=15');
    const dirText = await dirRes.text();
    expect(dirText).not.toContain('secret-human-ada');
    expect(dirText).not.toContain('secret-human-bob');
    expect(dirText).not.toContain('agent:gemini:builder-7');
    expect(dirText).not.toContain('hidden-ring');
    const dirJson = JSON.parse(dirText) as SharedDirectoryResponse;
    expect(dirJson.totalActiveRings).toBe(2);
    expect(dirJson.registeredGeneratorsCount).toBeGreaterThanOrEqual(26);
    expect(dirJson.milestoneBreakdown).toEqual({
      m3World: 0,
      m4Multiplayer: 3,
      m5Survival: 1,
      m6Orbital: 0,
      other: 0,
    });
    expect(dirJson.worlds).toEqual([
      {
        ringKey: 'amber-hollow',
        worldOpCount: 2,
        editOpCount: 1,
        regionCount: 2, // Union of (0,0) and (1,0) — no double-counting!
        lastActivityMs: now - 2_000,
        hasAgentActivity: true,
        habitat: {
          ends: 'rim',
          bands: 1,
          generator: 'ring-v1',
          isCylinder: false,
          optionBPairCount: 0,
          stripLabel: 'Open Ring (continuous)',
        },
      },
      {
        ringKey: 'cobalt-arch',
        worldOpCount: 0,
        editOpCount: 1,
        regionCount: 1,
        lastActivityMs: now - 200_000_000,
        hasAgentActivity: false,
        habitat: {
          ends: 'rim',
          bands: 1,
          generator: 'ring-v1',
          isCylinder: false,
          optionBPairCount: 0,
          stripLabel: 'Open Ring (continuous)',
        },
      },
    ]);

    // 2. Limit slicing & invalid limit/method rejection & unbound DB graceful empty list
    const sliced = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory?limit=1'),
      devEnv,
    );
    const slicedJson = (await sliced.json()) as SharedDirectoryResponse;
    expect(slicedJson.worlds).toHaveLength(1);
    expect(slicedJson.totalActiveRings).toBe(2);

    expect(
      (
        await handleSharedDirectory(
          new Request('https://arcward.app/_/w/directory?limit=0'),
          devEnv,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleSharedDirectory(
          new Request('https://arcward.app/_/w/directory', { method: 'POST' }),
          devEnv,
        )
      ).status,
    ).toBe(405);

    const unboundRes = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory'),
      makeEnv(undefined, 'dev'),
    );
    expect(unboundRes.status).toBe(200);
    const unboundBody = (await unboundRes.json()) as SharedDirectoryResponse;
    expect(unboundBody.worlds).toEqual([]);
    expect(unboundBody.totalActiveRings).toBe(0);
    expect(unboundBody.limit).toBe(20);
    expect(unboundBody.registeredGeneratorsCount).toBeGreaterThanOrEqual(26);
    expect(unboundBody.milestoneBreakdown).toEqual({
      m3World: 0,
      m4Multiplayer: 0,
      m5Survival: 0,
      m6Orbital: 0,
      other: 0,
    });

    // 3. Admin summary blocked (404) in prod without Cloudflare Access JWT
    const unauthed = await handleAdmin(
      new Request('https://arcward.app/admin/api/world/summary'),
      prodEnv,
    );
    expect(unauthed.status).toBe(404);

    // 4. Admin summary returns exact operational metrics in dev with noindex + no-store
    const adminRes = await handleAdminWorldSummary(
      new Request('https://arcward.app/admin/api/world/summary'),
      devEnv,
      now,
    );
    expect(adminRes.status).toBe(200);
    expect(adminRes.headers.get('Cache-Control')).toBe('no-store');
    const summary = (await adminRes.json()) as AdminWorldSummaryResponse;
    expect(summary.totalWorldOps).toBe(2);
    expect(summary.totalSharedEdits).toBe(2);
    expect(summary.totalSnapshots).toBe(1);
    expect(summary.hiddenOpsCount).toBe(1);
    expect(summary.activeRings24h).toBe(1); // Only amber-hollow was active in last 24h!
    expect(summary.actorCounts).toEqual({
      humanOps: 3,
      agentOps: 1,
      distinctHumans: 2,
      distinctAgents: 1,
    });
    expect(summary.topAgents).toEqual([
      {
        authorId: 'agent:gemini:builder-7',
        worldOps: 0,
        sharedEdits: 1,
        totalOps: 1,
        lastActivityMs: now - 2_000,
      },
    ]);

    // Full route() dispatches /admin/api/world/summary with X-Robots-Tag: noindex
    const routedAdmin = await route(
      new Request('https://arcward.app/admin/api/world/summary'),
      devEnv,
    );
    expect(routedAdmin.status).toBe(200);
    expect(routedAdmin.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(routedAdmin.headers.get('Cache-Control')).toBe('no-store');
  });
});

describe('Shared-Worlds Directory & Admin Summary live workerd + D1 E2E', () => {
  let w: TestWorker;
  beforeAll(async () => {
    w = await startTestWorker();
  });
  afterAll(async () => {
    await w?.dispose();
  });

  it('serves live /_/w/directory and /admin/api/world/summary over real D1 in workerd', async () => {
    // Seed 1 cairn + 1 agent shared edit on amber-hollow with signed sessions
    const session = await testSession(w);
    const cairnRes = await w.fetch('/_/w/amber-hollow/ops', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...session.human },
      body: JSON.stringify({
        rs: 0,
        ru: 0,
        kind: 'cairn',
        action: 'place',
        entityId: 'dir-e2e-cairn',
        clientOpId: 'dir-e2e-op-1',
        authorId: 'dir-e2e-human',
        authorKind: 'human',
        simTimeS: 5,
        payload: {
          cairnKind: 'trail',
          pos: { ts0: 4, s: 10, u: 10, h: 12 },
          phrase: { direction: 'spinward', subject: 'overlook', distance: '200m', glyph: 'arch' },
        },
      }),
    });
    expect(cairnRes.status).toBe(201);

    const editRes = await w.fetch('/_/w/amber-hollow/edits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...session.agent },
      body: JSON.stringify({
        kind: 'build',
        action: 'place',
        entityId: 'dir-e2e-pillar',
        clientOpId: 'dir-e2e-ed-1',
        authorId: 'agent:claude:dir-scout',
        authorKind: 'agent',
        simTimeS: 8,
        payload: {
          pos: { ts0: 5, s: 20, u: 60, h: 10 },
          partKind: 'pillar',
          material: 'stone',
          yawDeg: 0,
        },
      }),
    });
    expect(editRes.status).toBe(201);

    // 1. Public directory returns amber-hollow with zero author PII & max-age=15
    const dirRes = await w.fetch('/_/w/directory?limit=5');
    expect(dirRes.status).toBe(200);
    expect(dirRes.headers.get('cache-control')).toBe('public, max-age=15');
    expect(dirRes.headers.get('cross-origin-opener-policy')).toBeTruthy();
    const dirText = await dirRes.text();
    expect(dirText).not.toContain('dir-e2e-human');
    expect(dirText).not.toContain('agent:claude:dir-scout');
    expect(dirText).not.toContain(session.playerId);
    expect(dirText).not.toContain(session.agentId);
    const dirJson = JSON.parse(dirText) as SharedDirectoryResponse;
    expect(dirJson.worlds[0]).toMatchObject({
      ringKey: 'amber-hollow',
      worldOpCount: 1,
      editOpCount: 1,
      hasAgentActivity: true,
    });

    // 2. Admin world summary returns operational totals + topAgents with noindex
    const sumRes = await w.fetch('/admin/api/world/summary');
    expect(sumRes.status).toBe(200);
    expect(sumRes.headers.get('x-robots-tag')).toBe('noindex');
    const sumJson = (await sumRes.json()) as AdminWorldSummaryResponse;
    expect(sumJson.totalWorldOps).toBe(1);
    expect(sumJson.totalSharedEdits).toBe(1);
    expect(sumJson.activeRings24h).toBe(1);
    expect(sumJson.actorCounts).toMatchObject({ humanOps: 1, agentOps: 1 });
    expect(sumJson.topAgents[0]?.authorId).toBe(session.agentId);
  });
});

describe('Shared-Worlds Directory & Admin Summary D1 fail-closed regressions (#2654)', () => {
  it('returns Cache-Control: no-store for unbound DB on GET and HEAD /_/w/directory', async () => {
    const unboundEnv = makeEnv(undefined, 'dev');
    const getRes = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory'),
      unboundEnv,
    );
    expect(getRes.status).toBe(200);
    expect(getRes.headers.get('Cache-Control')).toBe('no-store');
    const getBody = (await getRes.json()) as SharedDirectoryResponse;
    expect(getBody.worlds).toEqual([]);
    expect(getBody.totalActiveRings).toBe(0);
    expect(getBody.limit).toBe(20);
    expect(getBody.registeredGeneratorsCount).toBeGreaterThanOrEqual(26);

    const headRes = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory', { method: 'HEAD' }),
      unboundEnv,
    );
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('Cache-Control')).toBe('no-store');
  });

  it('degrades gracefully ONLY for missing-table errors while failing closed on real D1 outages', async () => {
    // 1. Missing table (older DB with world_ops only, missing shared_edit_ops) still degrades cleanly.
    const raw = new DatabaseSync(':memory:');
    raw.exec(sharedWorldSql);
    raw
      .prepare(
        `INSERT INTO world_ops
           (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'legacy-ring',
        0,
        0,
        'cairn',
        'place',
        'c1',
        'op1',
        'human-1',
        'human',
        1,
        1000,
        0,
        '{}',
      );

    const makeLegacyStmt = (sql: string, params: SQLInputValue[] = []): D1PreparedStatement =>
      ({
        bind(...values: unknown[]) {
          return makeLegacyStmt(sql, values as SQLInputValue[]);
        },
        async all<T>() {
          const results = raw.prepare(sql).all(...params) as T[];
          return { results, success: true, meta: { changes: 0 } };
        },
      }) as unknown as D1PreparedStatement;
    const legacyDb = { prepare: (sql: string) => makeLegacyStmt(sql) } as unknown as D1Database;
    const legacyEnv = makeEnv(legacyDb, 'dev');

    const legacyDir = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory'),
      legacyEnv,
    );
    expect(legacyDir.status).toBe(200);
    expect(legacyDir.headers.get('Cache-Control')).toBe('public, max-age=15');
    const legacyBody = (await legacyDir.json()) as SharedDirectoryResponse;
    expect(legacyBody.totalActiveRings).toBe(1);
    expect(legacyBody.worlds[0]?.ringKey).toBe('legacy-ring');

    const legacyAdmin = await handleAdminWorldSummary(
      new Request('https://arcward.app/admin/api/world/summary'),
      legacyEnv,
      2000,
    );
    expect(legacyAdmin.status).toBe(200);
    expect(((await legacyAdmin.json()) as AdminWorldSummaryResponse).totalWorldOps).toBe(1);

    // 2. Real D1 outage (timeout / locked DB) fails closed: 503 no-store on /_/w/directory, 500 on /admin/api/world/summary.
    const brokenDb = {
      prepare() {
        return {
          bind() {
            return this;
          },
          async all() {
            throw new Error('D1_ERROR: database is locked (transient outage)');
          },
        };
      },
    } as unknown as D1Database;
    const brokenEnv = makeEnv(brokenDb, 'dev');

    const getBroken = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory'),
      brokenEnv,
    );
    expect(getBroken.status).toBe(503);
    expect(getBroken.headers.get('Cache-Control')).toBe('no-store');
    expect(await getBroken.json()).toEqual({ error: 'service_unavailable' });

    const headBroken = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory', { method: 'HEAD' }),
      brokenEnv,
    );
    expect(headBroken.status).toBe(503);
    expect(headBroken.headers.get('Cache-Control')).toBe('no-store');

    await expect(
      handleAdminWorldSummary(
        new Request('https://arcward.app/admin/api/world/summary'),
        brokenEnv,
        2000,
      ),
    ).rejects.toThrow(/database is locked/);

    const routedAdminBroken = await handleAdmin(
      new Request('https://arcward.app/admin/api/world/summary'),
      brokenEnv,
    );
    expect(routedAdminBroken.status).toBe(500);
    expect(routedAdminBroken.headers.get('Cache-Control')).toBe('no-store');
    expect(routedAdminBroken.headers.get('X-Robots-Tag')).toBe('noindex');
  });
});

describe('Shared-Worlds Directory v3 — 26+ generators, defaulted Option B 3L+3W & M3-M6 milestone breakdown', () => {
  it('normalizes even 6, odd 3, and defaulted oneill-banded-v1 to 3L+3W while preserving explicit bands: 1 Option A & open rings', () => {
    expect(resolveSharedDirectoryBands('caps', undefined, 'oneill-banded-v1')).toBe(6);
    expect(resolveSharedDirectoryOptionBPairCount('caps', undefined, 'oneill-banded-v1')).toBe(3);
    expect(resolveSharedDirectoryOptionBPairCount('caps', 6, 'oneill-banded-v1')).toBe(3);
    expect(resolveSharedDirectoryOptionBPairCount('caps', 3, 'oneill-banded-v1')).toBe(3);

    expect(resolveSharedDirectoryBands('caps', 1, 'oneill-banded-v1')).toBe(1);
    expect(resolveSharedDirectoryOptionBPairCount('caps', 1, 'oneill-banded-v1')).toBe(0);
    expect(resolveSharedDirectoryBands('rim', 6, 'oneill-banded-v1')).toBe(1);
    expect(resolveSharedDirectoryOptionBPairCount('rim', 6, 'oneill-banded-v1')).toBe(0);

    expect(resolveSharedWorldHabitat('island-three-banded')).toEqual({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      isCylinder: true,
      optionBPairCount: 3,
      stripLabel: 'Option B (3L+3W)',
    });
    expect(resolveSharedWorldHabitat('island-three')).toEqual({
      ends: 'caps',
      bands: 1,
      generator: 'oneill-habitat-v1',
      isCylinder: true,
      optionBPairCount: 0,
      stripLabel: 'Cylinder (continuous)',
    });
    expect(resolveSharedWorldHabitat('bioluminescent-fjords-01')).toEqual({
      ends: 'rim',
      bands: 1,
      generator: 'bioluminescent-fjords-v1',
      isCylinder: false,
      optionBPairCount: 0,
      stripLabel: 'Open Ring (continuous)',
    });
    expect(resolveSharedWorldHabitat('redwood-calderas-v1')).toEqual({
      ends: 'rim',
      bands: 1,
      generator: 'redwood-calderas-v1',
      isCylinder: false,
      optionBPairCount: 0,
      stripLabel: 'Open Ring (continuous)',
    });
  });

  it('classifies M3-M6 milestones and reports them identically across /_/w/directory (zero PII) & /admin/api/world/summary', async () => {
    expect(classifySharedDirectoryMilestone('sculpt', 'raise')).toBe('m3World');
    expect(classifySharedDirectoryMilestone('cairn', 'place')).toBe('m4Multiplayer');
    expect(classifySharedDirectoryMilestone('dig', 'carve')).toBe('m5Survival');
    expect(classifySharedDirectoryMilestone('orbital', 'launch')).toBe('m6Orbital');

    const { db, raw } = makeSqliteD1();
    const now = 1_760_000_000_000;
    const insertOp = raw.prepare(
      `INSERT INTO world_ops
         (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '{}')`,
    );
    insertOp.run(
      'island-three-banded',
      0,
      0,
      'cairn',
      'place',
      'c1',
      'op-m4',
      'secret-user-1',
      'human',
      1,
      now - 4000,
    );
    insertOp.run(
      'bioluminescent-fjords-01',
      0,
      0,
      'orbital',
      'launch',
      'gate-1',
      'op-m6',
      'agent:claude:orbital-1',
      'agent',
      2,
      now - 3000,
    );

    insertOp.run(
      'redwood-calderas-v1',
      0,
      0,
      'cave',
      'discover',
      'cave-1',
      'op-m3',
      'secret-user-2',
      'human',
      3,
      now - 2000,
    );

    const insertEdit = raw.prepare(
      `INSERT INTO shared_edit_ops
         (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
       VALUES (?, 0, 0, 0, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, 0, '{}')`,
    );
    insertEdit.run(
      'island-three-banded',
      'dig',
      'carve',
      'shelter-1',
      'ed-m5',
      'agent:claude:orbital-1',
      'agent',
      4,
      now - 1000,
    );

    const env = makeEnv(db, 'dev');
    const dirRes = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory?limit=10'),
      env,
    );
    expect(dirRes.status).toBe(200);
    const dirText = await dirRes.text();
    expect(dirText).not.toContain('secret-user-1');
    expect(dirText).not.toContain('secret-user-2');
    expect(dirText).not.toContain('agent:claude:orbital-1');
    const dirJson = JSON.parse(dirText) as SharedDirectoryResponse;
    expect(dirJson.registeredGeneratorsCount).toBeGreaterThanOrEqual(26);
    expect(dirJson.milestoneBreakdown).toEqual({
      m3World: 1,
      m4Multiplayer: 1,
      m5Survival: 1,
      m6Orbital: 1,
      other: 0,
    });
    expect(dirJson.worlds[0]?.ringKey).toBe('island-three-banded');
    expect(dirJson.worlds[0]?.habitat.stripLabel).toBe('Option B (3L+3W)');
    expect(dirJson.worlds[1]?.habitat.generator).toBe('redwood-calderas-v1');
    expect(dirJson.worlds[2]?.habitat.generator).toBe('bioluminescent-fjords-v1');

    const sumRes = await handleAdminWorldSummary(
      new Request('https://arcward.app/admin/api/world/summary'),
      env,
      now,
    );
    expect(sumRes.status).toBe(200);
    const sumJson = (await sumRes.json()) as AdminWorldSummaryResponse;
    expect(sumJson.registeredGeneratorsCount).toBeGreaterThanOrEqual(26);
    expect(sumJson.milestoneBreakdown).toEqual(dirJson.milestoneBreakdown);
  });

  it('normalizes case/whitespace Option B generators, preserves signed negative /w/ coords, and emits nosniff headers', async () => {
    expect(resolveSharedDirectoryBands('caps', undefined, ' ONEILL-BANDED-V1 ')).toBe(6);
    expect(resolveSharedDirectoryOptionBPairCount('caps', undefined, 'Oneill-Banded-V1')).toBe(3);

    // Canonical signed negative decimal /w/ URLs preserved cleanly with habitat metadata.
    const signed = parseSharedWorldLocationPath('/w/delvor-furraszen/ba-bil/-2.5,1');
    expect(signed).toMatchObject({
      ringKey: 'delvor-furraszen',
      sector: 'ba-bil',
      coords: '-2.5,1',
      canonicalPath: '/w/delvor-furraszen/ba-bil/-2.5,1',
      habitat: { ends: 'rim', bands: 1, generator: 'ring-v1' },
    });

    const signedBanded = parseSharedWorldLocationPath(
      '/w/island-three-banded/tavu-mirel/-127.501,-11.763?flags=live-presence',
    );
    expect(signedBanded).toMatchObject({
      ringKey: 'island-three-banded',
      sector: 'tavu-mirel',
      coords: '-127.501,-11.763',
      canonicalPath: '/w/island-three-banded/tavu-mirel/-127.501,-11.763',
      habitat: {
        ends: 'caps',
        bands: 6,
        generator: 'oneill-banded-v1',
        optionBPairCount: 3,
        stripLabel: 'Option B (3L+3W)',
      },
    });

    // Traversal, double-dash, overlong coords, non-/w/ paths, and extra segments rejected cleanly.
    expect(parseSharedWorldLocationPath('/r/delvor-furraszen/ba-bil/-2.5,1')).toBeNull();
    expect(parseSharedWorldLocationPath('/w/../etc/passwd')).toBeNull();
    expect(parseSharedWorldLocationPath('/w/amber-hollow/ba-bil/--1,2')).toBeNull();
    expect(parseSharedWorldLocationPath(`/w/amber-hollow/ba-bil/${'1'.repeat(49)}`)).toBeNull();
    expect(parseSharedWorldLocationPath('/w/amber-hollow/ba-bil/1,2/extra')).toBeNull();

    // Directory & admin summary HEAD/GET/400/405 responses all carry X-Content-Type-Options: nosniff.
    const unboundEnv = makeEnv(undefined, 'dev');
    const dirGet = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory'),
      unboundEnv,
    );
    expect(dirGet.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const dirHead = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory', { method: 'HEAD' }),
      unboundEnv,
    );
    expect(dirHead.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const dirBad = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory?limit=0'),
      unboundEnv,
    );
    expect(dirBad.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const dir405 = await handleSharedDirectory(
      new Request('https://arcward.app/_/w/directory', { method: 'POST' }),
      unboundEnv,
    );
    expect(dir405.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const adminHead = await handleAdminWorldSummary(
      new Request('https://arcward.app/admin/api/world/summary', { method: 'HEAD' }),
      unboundEnv,
    );
    expect(adminHead.status).toBe(200);
    expect(adminHead.headers.get('Cache-Control')).toBe('no-store');
    expect(adminHead.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });
});
