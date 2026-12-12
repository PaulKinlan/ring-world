import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { handleAdmin } from './admin.ts';
import {
  type AdminActivityResponse,
  buildActivityAgentCliJoinCommand,
  buildActivityVisitUrl,
  buildAdminMilestoneBreakdown,
  classifyActivityHabitat,
  classifyAdminActivityMilestone,
  extractAgentProvider,
  handleAdminActivity,
  isValidAdminRingKey,
  resolveActivityWorldMetadata,
} from './admin-activity.ts';

const here = dirname(fileURLToPath(import.meta.url));
const sharedWorldSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-world.sql'),
  'utf8',
);
const sharedEditsSql = readFileSync(
  join(here, '..', '..', 'migrations', '2026-12-09-shared-edits.sql'),
  'utf8',
);

function makeSqliteD1(opts: { worldTable?: boolean; editsTable?: boolean } = {}): {
  db: D1Database;
  raw: DatabaseSync;
} {
  const raw = new DatabaseSync(':memory:');
  if (opts.worldTable !== false) raw.exec(sharedWorldSql);
  if (opts.editsTable !== false) raw.exec(sharedEditsSql);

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

function seedActivity(raw: DatabaseSync, now: number): void {
  const insertWorldOp = raw.prepare(
    `INSERT INTO world_ops
       (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertEditOp = raw.prepare(
    `INSERT INTO shared_edit_ops
       (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  insertWorldOp.run(
    'amber-hollow',
    0,
    0,
    'cairn',
    'place',
    'cairn-1',
    'op-1',
    'explorer:paul',
    'human',
    12.5,
    now - 3_000,
    0,
    JSON.stringify({ motif: 'overlook' }),
  );
  insertWorldOp.run(
    'island-three-banded',
    1,
    0,
    'echo-stone',
    'place',
    'echo-1',
    'op-2',
    'agent:claude:scout-1',
    'agent',
    24.0,
    now - 2_000,
    0,
    JSON.stringify({ tone: 'beacon' }),
  );
  // Hidden row must be ignored everywhere.
  insertWorldOp.run(
    'amber-hollow',
    0,
    0,
    'cairn',
    'place',
    'cairn-hidden',
    'op-hidden',
    'agent:bad:spammer',
    'agent',
    30.0,
    now - 500,
    1,
    '{}',
  );

  insertEditOp.run(
    'island-three-banded',
    0,
    0,
    0,
    1,
    0,
    'build',
    'place',
    'edit-1',
    'ed-1',
    'agent:gemini:builder-1',
    'agent',
    45.0,
    now - 1_000,
    0,
    JSON.stringify({ partId: 'beacon-mount' }),
  );
  insertEditOp.run(
    'amber-hollow',
    2,
    0,
    0,
    0,
    0,
    'dig',
    'carve',
    'edit-2',
    'ed-2',
    'explorer:ada',
    'human',
    50.0,
    now - 4_000,
    0,
    '{}',
  );
  // Hidden edit row must be ignored.
  insertEditOp.run(
    'island-three-banded',
    0,
    0,
    0,
    1,
    0,
    'build',
    'place',
    'edit-hidden',
    'ed-hidden',
    'agent:bad:spammer',
    'agent',
    55.0,
    now - 200,
    1,
    JSON.stringify({ partId: 'wall' }),
  );
}

describe('Admin Live AI-Agent & Multiplayer Activity Observatory (/admin/api/activity)', () => {
  it('merges shared_edit_ops and world_ops (hidden=0), ranks newest first, and computes Human vs AI Agent counts', async () => {
    const { db, raw } = makeSqliteD1();
    const now = 1_765_000_000_000;
    seedActivity(raw, now);

    const res = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity'),
      makeEnv(db),
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    const body = (await res.json()) as AdminActivityResponse;
    expect(body.scope).toBe('global');
    expect(body.ringKey).toBeNull();
    expect(body.authorFilter).toBe('all');
    expect(body.summary).toEqual({
      totalOps: 4,
      humanOps: 2,
      agentOps: 2,
      sharedEditsCount: 2,
      worldOpsCount: 2,
      distinctHumans: 2,
      distinctAgents: 2,
      activeWorldsCount: 2,
    });

    expect(body.activeWorlds.map((w) => w.ringKey)).toEqual([
      'island-three-banded',
      'amber-hollow',
    ]);
    expect(body.activeWorlds[0]).toMatchObject({
      ringKey: 'island-three-banded',
      totalOps: 2,
      humanOps: 0,
      agentOps: 2,
      sharedEdits: 1,
      worldOps: 1,
      visitUrl: '/w/island-three-banded?flags=shared-edits',
    });

    expect(body.entries).toHaveLength(4);
    expect(body.entries[0]).toMatchObject({
      source: 'shared_edit',
      ringKey: 'island-three-banded',
      authorId: 'agent:gemini:builder-1',
      authorType: 'agent',
      summary: 'build place (beacon-mount)',
      visitUrl: '/w/island-three-banded?flags=shared-edits',
    });
    expect(body.entries[1]).toMatchObject({
      source: 'world_op',
      ringKey: 'island-three-banded',
      authorId: 'agent:claude:scout-1',
      authorType: 'agent',
      summary: 'echo-stone place (beacon)',
    });
    expect(body.entries[2]).toMatchObject({
      source: 'world_op',
      ringKey: 'amber-hollow',
      authorId: 'explorer:paul',
      authorType: 'human',
      summary: 'cairn place (overlook)',
    });
    expect(body.entries[3]).toMatchObject({
      source: 'shared_edit',
      ringKey: 'amber-hollow',
      authorId: 'explorer:ada',
      authorType: 'human',
      summary: 'dig carve',
    });
  });

  it('filters by ring, author=agent|human, and limit=1..100 cleanly', async () => {
    const { db, raw } = makeSqliteD1();
    seedActivity(raw, 1_765_000_000_000);

    const agentRes = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity?author=agent&limit=1'),
      makeEnv(db),
    );
    expect(agentRes.status).toBe(200);
    const agentBody = (await agentRes.json()) as AdminActivityResponse;
    expect(agentBody.authorFilter).toBe('agent');
    expect(agentBody.limit).toBe(1);
    expect(agentBody.entries).toHaveLength(1);
    expect(agentBody.entries[0]?.authorType).toBe('agent');
    expect(agentBody.activeWorlds.map((w) => w.ringKey)).toEqual(['island-three-banded']);

    const ringHumanRes = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity?ring=amber-hollow&author=human'),
      makeEnv(db),
    );
    expect(ringHumanRes.status).toBe(200);
    const ringHumanBody = (await ringHumanRes.json()) as AdminActivityResponse;
    expect(ringHumanBody.scope).toBe('ring');
    expect(ringHumanBody.ringKey).toBe('amber-hollow');
    expect(ringHumanBody.summary.totalOps).toBe(2);
    expect(ringHumanBody.summary.humanOps).toBe(2);
    expect(ringHumanBody.summary.agentOps).toBe(0);
    expect(ringHumanBody.entries.every((e) => e.authorType === 'human')).toBe(true);
    expect(ringHumanBody.entries.every((e) => e.ringKey === 'amber-hollow')).toBe(true);
  });

  it('degrades gracefully when D1 is absent or one/both tables do not exist yet', async () => {
    const noDbRes = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity'),
      makeEnv(undefined),
    );
    expect(noDbRes.status).toBe(200);
    const noDbBody = (await noDbRes.json()) as AdminActivityResponse;
    expect(noDbBody.summary.totalOps).toBe(0);
    expect(noDbBody.entries).toEqual([]);
    expect(noDbBody.activeWorlds).toEqual([]);

    const { db: emptyTablesDb } = makeSqliteD1({ worldTable: false, editsTable: false });
    const missingBothRes = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity'),
      makeEnv(emptyTablesDb),
    );
    expect(missingBothRes.status).toBe(200);
    const missingBothBody = (await missingBothRes.json()) as AdminActivityResponse;
    expect(missingBothBody.summary.totalOps).toBe(0);
    expect(missingBothBody.entries).toEqual([]);

    // Partial migration: only world_ops exists, shared_edit_ops missing
    const { db: partialDb, raw: partialRaw } = makeSqliteD1({
      worldTable: true,
      editsTable: false,
    });
    partialRaw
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
        'explorer:paul',
        'human',
        5,
        1_765_000_000_000,
        0,
        '{}',
      );

    const partialRes = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity'),
      makeEnv(partialDb),
    );
    expect(partialRes.status).toBe(200);
    const partialBody = (await partialRes.json()) as AdminActivityResponse;
    expect(partialBody.summary.totalOps).toBe(1);
    expect(partialBody.summary.worldOpsCount).toBe(1);
    expect(partialBody.summary.sharedEditsCount).toBe(0);
    expect(partialBody.entries).toHaveLength(1);
  });

  it('rejects invalid query params, invalid HTTP methods, and enforces Cloudflare Access via handleAdmin', async () => {
    const { db } = makeSqliteD1();
    const envDev = makeEnv(db, 'dev');

    expect(
      (
        await handleAdminActivity(
          new Request('https://arcward.app/admin/api/activity', { method: 'POST' }),
          envDev,
        )
      ).status,
    ).toBe(405);
    expect(
      (
        await handleAdminActivity(
          new Request('https://arcward.app/admin/api/activity?author=bot'),
          envDev,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleAdminActivity(
          new Request('https://arcward.app/admin/api/activity?limit=101'),
          envDev,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleAdminActivity(
          new Request('https://arcward.app/admin/api/activity?limit=0'),
          envDev,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await handleAdminActivity(
          new Request('https://arcward.app/admin/api/activity?ring=../evil'),
          envDev,
        )
      ).status,
    ).toBe(400);

    // HEAD supported cleanly
    const headRes = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity', { method: 'HEAD' }),
      envDev,
    );
    expect(headRes.status).toBe(200);

    // Through handleAdmin: 404 in prod without Cloudflare Access JWT, 200 in dev with noindex/no-store
    const prodUnauth = await handleAdmin(
      new Request('https://arcward.app/admin/api/activity'),
      makeEnv(db, 'prod'),
    );
    expect(prodUnauth.status).toBe(404);

    const devOk = await handleAdmin(new Request('https://arcward.app/admin/api/activity'), envDev);
    expect(devOk.status).toBe(200);
    expect(devOk.headers.get('X-Robots-Tag')).toBe('noindex');
    expect(devOk.headers.get('Cache-Control')).toBe('no-store');
  });

  it('validates Visit World deep links strictly', () => {
    expect(buildActivityVisitUrl('amber-hollow')).toBe('/w/amber-hollow?flags=shared-edits');
    expect(buildActivityVisitUrl('island-three-banded')).toBe(
      '/w/island-three-banded?flags=shared-edits',
    );
    expect(buildActivityVisitUrl('javascript:alert(1)')).toBeNull();
    expect(buildActivityVisitUrl('../etc/passwd')).toBeNull();
  });

  it('computes World Generator & Habitat breakdowns and Agent/MCP Explorer summary accurately', async () => {
    const { db, raw } = makeSqliteD1();
    const now = 1_765_000_000_000;
    seedActivity(raw, now);

    // Add an Option A O'Neill cylinder world & a payload-hinted volcanic world + MCP Explorer agent
    raw
      .prepare(
        `INSERT INTO world_ops
           (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'island-three',
        0,
        0,
        'cairn',
        'place',
        'cairn-cyl',
        'op-cyl-1',
        'agent:mcp-explorer:scout-7',
        'agent',
        60,
        now - 500,
        0,
        JSON.stringify({ motif: 'ridge' }),
      );
    raw
      .prepare(
        `INSERT INTO shared_edit_ops
           (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        'caldera-ridge',
        0,
        0,
        0,
        0,
        0,
        'build',
        'place',
        'edit-volc',
        'ed-volc-1',
        'agent:mcp-explorer:scout-7',
        'agent',
        65,
        now - 250,
        0,
        JSON.stringify({ partId: 'sensor-post', generator: 'volcanic-caldera-v1', ends: 'rim' }),
      );

    const res = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity'),
      makeEnv(db),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminActivityResponse;

    // World rows enriched with generator + habitat classification
    const byRing = new Map(body.activeWorlds.map((w) => [w.ringKey, w]));
    expect(byRing.get('island-three-banded')).toMatchObject({
      generator: 'oneill-banded-v1',
      habitatType: 'oneill-option-b',
      habitatLabel: "O'Neill Option B",
    });
    expect(byRing.get('island-three')).toMatchObject({
      generator: 'oneill-habitat-v1',
      habitatType: 'oneill-option-a',
      habitatLabel: "O'Neill Option A",
    });
    expect(byRing.get('amber-hollow')).toMatchObject({
      habitatType: 'open',
      habitatLabel: 'Open Ring',
    });
    expect(byRing.get('caldera-ridge')).toMatchObject({
      generator: 'volcanic-caldera-v1',
      habitatType: 'open',
      habitatLabel: 'Open Ring',
    });

    // Habitat breakdown groups open vs O'Neill Option A vs O'Neill Option B
    const habByType = new Map(body.habitatBreakdown.map((h) => [h.habitatType, h]));
    expect(habByType.get('open')).toMatchObject({
      habitatLabel: 'Open Ring',
      worldsCount: 2,
      totalOps: 3,
      humanOps: 2,
      agentOps: 1,
    });
    expect(habByType.get('oneill-option-b')).toMatchObject({
      habitatLabel: "O'Neill Option B",
      worldsCount: 1,
      totalOps: 2,
      agentOps: 2,
    });
    expect(habByType.get('oneill-option-a')).toMatchObject({
      habitatLabel: "O'Neill Option A",
      worldsCount: 1,
      totalOps: 1,
      agentOps: 1,
    });

    // Generator breakdown includes explicit payload-hinted + preset generators
    const genById = new Map(body.generatorBreakdown.map((g) => [g.generator, g]));
    expect(genById.get('oneill-banded-v1')).toMatchObject({ worldsCount: 1, totalOps: 2 });
    expect(genById.get('oneill-habitat-v1')).toMatchObject({ worldsCount: 1, totalOps: 1 });
    expect(genById.get('volcanic-caldera-v1')).toMatchObject({ worldsCount: 1, totalOps: 1 });

    // Agent & MCP Explorer summary aggregates providers & top agents accurately
    expect(body.agentSummary.totalAgentOps).toBe(4);
    expect(body.agentSummary.distinctAgents).toBe(3);
    expect(body.agentSummary.agentActiveWorlds).toBe(3);
    expect(body.agentSummary.agentSharePct).toBeCloseTo(66.7, 1);
    expect(body.agentSummary.providers.map((p) => p.provider)).toContain('mcp-explorer');
    expect(body.agentSummary.providers.find((p) => p.provider === 'mcp-explorer')).toMatchObject({
      distinctAgents: 1,
      totalOps: 2,
      sharedEdits: 1,
      worldOps: 1,
    });
    expect(body.agentSummary.topAgents[0]).toMatchObject({
      authorId: 'agent:mcp-explorer:scout-7',
      provider: 'mcp-explorer',
      totalOps: 2,
      worldsCount: 2,
    });
    // `?author=human&limit=1` must NOT leak into global `generatorBreakdown` hints
    // (agent op on `caldera-ridge` carries the `volcanic-caldera-v1` payload hint), and `?limit=1`
    // must still enrich `activeWorlds` beyond the truncated `entries` window.
    const filteredRes = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity?author=human&limit=1'),
      makeEnv(db),
    );
    expect(filteredRes.status).toBe(200);
    const filteredBody = (await filteredRes.json()) as AdminActivityResponse;
    expect(filteredBody.entries).toHaveLength(1);
    expect(
      filteredBody.generatorBreakdown.find((g) => g.generator === 'volcanic-caldera-v1'),
    ).toMatchObject({ worldsCount: 1, totalOps: 1 });

    const limitedRes = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity?limit=1'),
      makeEnv(db),
    );
    expect(limitedRes.status).toBe(200);
    const limitedBody = (await limitedRes.json()) as AdminActivityResponse;
    expect(limitedBody.entries).toHaveLength(1);
    expect(limitedBody.activeWorlds.find((w) => w.ringKey === 'caldera-ridge')).toMatchObject({
      generator: 'volcanic-caldera-v1',
      habitatType: 'open',
      habitatLabel: 'Open Ring',
    });
  });

  it('resolves generator/habitat metadata and agent providers safely with defaults', () => {
    expect(resolveActivityWorldMetadata('island-three-banded')).toMatchObject({
      generator: 'oneill-banded-v1',
      habitatType: 'oneill-option-b',
      habitatLabel: "O'Neill Option B",
    });
    expect(resolveActivityWorldMetadata('deep-cylinder')).toMatchObject({
      generator: 'oneill-habitat-v1',
      habitatType: 'oneill-option-a',
      habitatLabel: "O'Neill Option A",
    });
    expect(resolveActivityWorldMetadata('salt-flats-expedition')).toMatchObject({
      generator: 'salt-flats-v1',
      habitatType: 'open',
      habitatLabel: 'Open Ring',
    });
    expect(resolveActivityWorldMetadata('unrecognized-world-xyz')).toMatchObject({
      habitatType: 'open',
      habitatLabel: 'Open Ring',
    });
    expect(classifyActivityHabitat('caps', 6, 'volcanic-caldera-v1')).toEqual({
      habitatType: 'oneill-option-b',
      habitatLabel: "O'Neill Option B",
    });
    expect(classifyActivityHabitat('caps', 1, 'volcanic-caldera-v1')).toEqual({
      habitatType: 'oneill-option-a',
      habitatLabel: "O'Neill Option A",
    });
    expect(extractAgentProvider('agent:claude:scout-1')).toBe('claude');
    expect(extractAgentProvider('agent:mcp-explorer:cli')).toBe('mcp-explorer');
    expect(extractAgentProvider('')).toBe('unknown');

    // Ring-key validation strictly rejects path traversal (`..`) and colons (`:`) (#3023).
    expect(isValidAdminRingKey('island-three-banded')).toBe(true);
    expect(isValidAdminRingKey('ring_v1.alpha')).toBe(true);
    expect(isValidAdminRingKey('ring..escape')).toBe(false);
    expect(isValidAdminRingKey('ring:colon')).toBe(false);
    expect(buildActivityVisitUrl('ring..escape')).toBeNull();
    expect(buildActivityVisitUrl('ring:colon')).toBeNull();
  });

  it('rejects .. and : ring query parameters with 400 (#3023)', async () => {
    const { db } = makeSqliteD1();
    const resDots = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity?ring=ring..escape'),
      makeEnv(db),
    );
    expect(resDots.status).toBe(400);
    const resColon = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity?ring=ring:colon'),
      makeEnv(db),
    );
    expect(resColon.status).toBe(400);
  });

  it('computes M3/M4/M5/M6 milestoneBreakdown and strict AI Agent CLI Join commands (rejecting .. & :)', async () => {
    expect(
      buildActivityAgentCliJoinCommand(
        {
          ringKey: 'island-three-banded',
          generator: 'oneill-banded-v1',
          habitatType: 'oneill-option-b',
        },
        'https://preview.arcward.app/',
      ),
    ).toBe(
      'node tools/mcp-explorer/src/cli.ts explore --url https://preview.arcward.app/mcp --ring island-three-banded --agent explorer --steps 6 --leave-beacon --generator oneill-banded-v1 --ends caps --bands 6 --avoid-windows',
    );
    expect(buildActivityAgentCliJoinCommand({ ringKey: '../evil' })).toBeNull();
    expect(buildActivityAgentCliJoinCommand({ ringKey: 'ring..escape' })).toBeNull();
    expect(buildActivityAgentCliJoinCommand({ ringKey: 'ring:colon' })).toBeNull();
    expect(buildActivityAgentCliJoinCommand({ ringKey: 'amber; rm -rf /' })).toBeNull();

    expect(
      classifyAdminActivityMilestone({
        kind: 'fauna',
        action: 'call',
        summary: 'fauna ecology sky-heron migration',
      }),
    ).toBe('m3-living-world');
    expect(
      classifyAdminActivityMilestone({
        kind: 'transit',
        action: 'repair',
        summary: 'transit relay online',
      }),
    ).toBe('m4-shared-transit');
    expect(
      classifyAdminActivityMilestone({
        kind: 'build',
        action: 'place',
        summary: 'build place (hearth)',
      }),
    ).toBe('m5-survival-building');
    expect(
      classifyAdminActivityMilestone({
        kind: 'orbital',
        action: 'launch',
        summary: 'system-space orbital launch via mcp',
      }),
    ).toBe('m6-orbital-mcp');

    const { db, raw } = makeSqliteD1();
    const now = 1_765_000_000_000;
    seedActivity(raw, now);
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
        'fauna',
        'call',
        'f-1',
        'op-f1',
        'explorer:paul',
        'human',
        70,
        now - 300,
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
        'island-three-banded',
        1,
        0,
        'orbital',
        'launch',
        'o-1',
        'op-o1',
        'agent:gemini:pilot-1',
        'agent',
        80,
        now - 100,
        0,
        '{}',
      );

    const res = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity'),
      makeEnv(db),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminActivityResponse;
    expect(body.milestoneBreakdown.map((m) => m.milestone)).toEqual([
      'm3-living-world',
      'm4-shared-transit',
      'm5-survival-building',
      'm6-orbital-mcp',
    ]);
    expect(buildAdminMilestoneBreakdown(body.entries)).toEqual(body.milestoneBreakdown);
    const islandRow = body.activeWorlds.find((w) => w.ringKey === 'island-three-banded');
    expect(islandRow?.agentCliJoinCommand).toBe(
      'node tools/mcp-explorer/src/cli.ts explore --url https://arcward.app/mcp --ring island-three-banded --agent explorer --steps 6 --leave-beacon --generator oneill-banded-v1 --ends caps --bands 6 --avoid-windows',
    );
  });

  it('bounds hint queries with SQL LIMIT instead of reading unbounded payload_json rows (#4762)', async () => {
    const { db, raw } = makeSqliteD1();
    const now = 1_765_000_000_000;
    const insertEditOp = raw.prepare(
      `INSERT INTO shared_edit_ops
         (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
       VALUES (?, 0, 0, 0, 0, 0, 'dig', 'carve', ?, ?, 'explorer:paul', 'human', 1, ?, 0, ?)`,
    );
    for (let i = 0; i < 650; i++) {
      insertEditOp.run(
        'amber-hollow',
        `d-${i}`,
        `op-h-${i}`,
        now - i,
        i === 0 ? '{"generator":"oneill-banded-v1"}' : '{"radiusM":1.5}',
      );
    }

    const hintSqlCalls: { sql: string; rowCount: number }[] = [];
    const spyingDb = {
      prepare(sql: string) {
        const stmt = db.prepare(sql);
        const wrapStmt = (inner: D1PreparedStatement): D1PreparedStatement =>
          ({
            bind(...args: unknown[]) {
              return wrapStmt(inner.bind(...args));
            },
            first<T>() {
              return inner.first<T>();
            },
            async all<T>() {
              const out = await inner.all<T>();
              if (sql.includes('payload_json') && sql.includes('ORDER BY created_at DESC')) {
                hintSqlCalls.push({ sql, rowCount: out.results.length });
              }
              return out;
            },
            run() {
              return inner.run();
            },
          }) as unknown as D1PreparedStatement;
        return wrapStmt(stmt);
      },
    } as unknown as D1Database;

    const res = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity?limit=10'),
      makeEnv(spyingDb),
    );
    expect(res.status).toBe(200);
    const hintQueries = hintSqlCalls.filter((c) => c.sql.includes('SELECT ring_key, payload_json'));
    expect(hintQueries).toHaveLength(2);
    for (const q of hintQueries) {
      expect(q.sql).toMatch(/\bLIMIT\s+\?/i);
      expect(q.rowCount).toBeLessThanOrEqual(500);
    }
  });

  it('classifies mixed-case Agent: author_id rows as agent regardless of author_kind (#5277)', async () => {
    const { db, raw } = makeSqliteD1();
    const now = 1_765_000_000_000;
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
        'cairn-mixed-agent',
        'op-mixed-agent',
        'Agent:claude:mixed',
        'human',
        12.5,
        now,
        0,
        '{}',
      );
    const res = await handleAdminActivity(
      new Request('https://arcward.app/admin/api/activity?author=agent'),
      makeEnv(db),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as AdminActivityResponse;
    expect(body.entries).toEqual([
      expect.objectContaining({
        authorId: 'Agent:claude:mixed',
        authorType: 'agent',
      }),
    ]);
  });
});
