import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  type ActivityReport,
  filterActivityReport,
  formatActivityReport,
  isValidActivityRingKey,
  parseActivityReport,
  queryLocalActivity,
} from './activity.ts';
import {
  buildActivityJoinSpec,
  buildMilestoneBreakdown,
  classifyActivityMilestone,
  formatActivityMarkdown,
  isStrictObservatoryRingKey,
} from './activity-digest.ts';
import { ArgError, parseArgs } from './args.ts';
import { tablesFor } from './follow.ts';
import { RemoteError, remoteUrl, runRemote } from './remote.ts';
import { runOnce } from './run.ts';

const NOW = 1_800_000_000_000;
const ENV = { ARCWARD_ACCESS_CLIENT_ID: 'id.access', ARCWARD_ACCESS_CLIENT_SECRET: 's3cret' };
const args = (...argv: string[]) => parseArgs(argv, {}, NOW);

const SAMPLE_REPORT: ActivityReport = {
  db: 'prod',
  scope: 'global',
  ringKey: null,
  authorFilter: 'all',
  limit: 25,
  summary: {
    totalOps: 4,
    humanOps: 2,
    agentOps: 2,
    sharedEditsCount: 2,
    worldOpsCount: 2,
    distinctHumans: 2,
    distinctAgents: 2,
    activeWorldsCount: 2,
  },
  activeWorlds: [
    {
      ringKey: 'island-three-banded',
      totalOps: 2,
      humanOps: 0,
      agentOps: 2,
      sharedEdits: 1,
      worldOps: 1,
      lastActivityMs: NOW - 1_000,
      visitUrl: '/w/island-three-banded?flags=shared-edits',
    },
    {
      ringKey: 'amber-hollow',
      totalOps: 2,
      humanOps: 2,
      agentOps: 0,
      sharedEdits: 1,
      worldOps: 1,
      lastActivityMs: NOW - 3_000,
      visitUrl: '/w/amber-hollow?flags=shared-edits',
    },
  ],
  entries: [
    {
      source: 'shared_edit',
      seq: 11,
      ringKey: 'island-three-banded',
      region: { rs: 1, ru: 0 },
      kind: 'build',
      action: 'place',
      entityId: 'edit-1',
      authorId: 'agent:gemini:builder-1',
      authorType: 'agent',
      createdAt: NOW - 1_000,
      simTimeS: 45,
      summary: 'build place (beacon-mount)',
      visitUrl: '/w/island-three-banded?flags=shared-edits',
    },
    {
      source: 'world_op',
      seq: 5,
      ringKey: 'amber-hollow',
      region: { rs: 0, ru: 0 },
      kind: 'cairn',
      action: 'place',
      entityId: 'cairn-1',
      authorId: 'explorer:paul',
      authorType: 'human',
      createdAt: NOW - 3_000,
      simTimeS: 12.5,
      summary: 'cairn place (overlook)',
      visitUrl: '/w/amber-hollow?flags=shared-edits',
    },
  ],
};

function fakeFetch(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { fn, calls };
}

function makeLocalDb(opts: { worldTable?: boolean; editsTable?: boolean } = {}): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  if (opts.worldTable !== false) {
    db.exec(`
      CREATE TABLE world_ops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        ring_key TEXT NOT NULL,
        rs INTEGER NOT NULL,
        ru INTEGER NOT NULL,
        kind TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        client_op_id TEXT NOT NULL,
        author_id TEXT NOT NULL,
        author_kind TEXT NOT NULL,
        sim_time_s REAL NOT NULL,
        created_at INTEGER NOT NULL,
        hidden INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL
      );
    `);
  }
  if (opts.editsTable !== false) {
    db.exec(`
      CREATE TABLE shared_edit_ops (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        ring_key TEXT NOT NULL,
        chunk_x INTEGER NOT NULL,
        chunk_y INTEGER NOT NULL,
        chunk_z INTEGER NOT NULL,
        rs INTEGER NOT NULL,
        ru INTEGER NOT NULL,
        kind TEXT NOT NULL,
        action TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        client_op_id TEXT NOT NULL,
        author_id TEXT NOT NULL,
        author_kind TEXT NOT NULL,
        sim_time_s REAL NOT NULL,
        created_at INTEGER NOT NULL,
        hidden INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL
      );
    `);
  }
  return db;
}

describe('pnpm logs activity (args & remote)', () => {
  it('parses activity flags and builds /admin/api/activity URL accurately', () => {
    const basic = args('activity', '--remote');
    expect(basic.command).toBe('activity');
    expect(remoteUrl(basic)).toBe('https://arcward.app/admin/api/activity?limit=50');

    const full = args(
      'activity',
      '--remote',
      '--preview',
      '--ring',
      'island-three-banded',
      '--author',
      'agent',
      '--limit',
      '20',
    );
    expect(full.ring).toBe('island-three-banded');
    expect(full.author).toBe('agent');
    expect(full.limit).toBe(20);
    expect(remoteUrl(full)).toBe(
      'https://arcward.app/admin/api/activity?limit=20&db=preview&ring=island-three-banded&author=agent',
    );
    expect(tablesFor('activity')).toEqual([]);
  });

  it('rejects invalid --author, invalid --ring (including .. and :), --limit > 100, and --follow', () => {
    expect(() => args('activity', '--author', 'bot')).toThrow(ArgError);
    expect(() => args('activity', '--ring', '../evil')).toThrow(ArgError);
    expect(() => args('activity', '--ring', 'ring..escape')).toThrow(ArgError);
    expect(() => args('activity', '--ring', 'ring:colon')).toThrow(ArgError);
    expect(isValidActivityRingKey('island-three-banded')).toBe(true);
    expect(isValidActivityRingKey('ring_v1.alpha')).toBe(true);
    expect(isValidActivityRingKey('ring..escape')).toBe(false);
    expect(isValidActivityRingKey('ring:colon')).toBe(false);
    expect(() => args('activity', '--limit', '101')).toThrow(ArgError);
    expect(() => args('activity', '--follow')).toThrow(ArgError);
  });

  it('fetches /admin/api/activity remotely with Access headers and formats text & JSON', async () => {
    const { fn, calls } = fakeFetch(200, SAMPLE_REPORT);
    const text = await runRemote(
      args(
        'activity',
        '--remote',
        '--ring',
        'island-three-banded',
        '--author',
        'all',
        '--limit',
        '25',
      ),
      ENV,
      fn,
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe(
      'https://arcward.app/admin/api/activity?limit=25&ring=island-three-banded&author=all',
    );
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers['CF-Access-Client-Id']).toBe('id.access');
    expect(headers['CF-Access-Client-Secret']).toBe('s3cret');

    expect(text).toContain('Shared world activity (all shared worlds, filter: all): 4 total ops');
    expect(text).toContain('2 human ops (2 humans) · 2 AI agent ops (2 AI agents)');
    expect(text).toContain('island-three-banded');
    expect(text).toContain('build place (beacon-mount)');
    expect(text).toContain('agent:gemini:builder-1');

    const rawJson = await runRemote(
      args('activity', '--remote', '--json'),
      ENV,
      fakeFetch(200, SAMPLE_REPORT).fn,
    );
    const parsed = JSON.parse(rawJson) as ActivityReport;
    expect(parsed.summary.totalOps).toBe(4);
    expect(parsed.entries).toHaveLength(2);
  });

  it('rejects malformed remote activity payloads with RemoteError', async () => {
    expect(parseActivityReport({ summary: null })).toBeNull();
    await expect(
      runRemote(args('activity', '--remote'), ENV, fakeFetch(200, { unexpected: true }).fn),
    ).rejects.toThrow(RemoteError);
  });
});

describe('pnpm logs activity (local SQLite & runOnce)', () => {
  it('queries shared_edit_ops + world_ops (hidden=0), honors ring/author/limit, and handles missing tables', () => {
    // Missing tables degrade cleanly to zeroed report
    const emptyDb = makeLocalDb({ worldTable: false, editsTable: false });
    const emptyReport = queryLocalActivity(emptyDb);
    expect(emptyReport.summary.totalOps).toBe(0);
    expect(emptyReport.activeWorlds).toEqual([]);
    expect(emptyReport.entries).toEqual([]);
    expect(formatActivityReport(emptyReport)).toContain(
      'No active shared worlds match this filter.',
    );
    expect(formatActivityReport(emptyReport)).toContain('No recent activity entries found.');

    const db = makeLocalDb();
    db.prepare(
      `INSERT INTO world_ops
         (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'amber-hollow',
      0,
      0,
      'cairn',
      'place',
      'c1',
      'op1',
      'explorer:paul',
      'human',
      12.5,
      NOW - 3_000,
      0,
      JSON.stringify({ motif: 'overlook' }),
    );
    // Hidden row must be excluded
    db.prepare(
      `INSERT INTO world_ops
         (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'amber-hollow',
      0,
      0,
      'cairn',
      'place',
      'c-hidden',
      'op-hidden',
      'agent:bad:spam',
      'agent',
      14.0,
      NOW - 100,
      1,
      '{}',
    );
    db.prepare(
      `INSERT INTO shared_edit_ops
         (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'island-three-banded',
      0,
      0,
      0,
      1,
      0,
      'build',
      'place',
      'e1',
      'ed1',
      'agent:claude:scout-1',
      'agent',
      45.0,
      NOW - 1_000,
      0,
      JSON.stringify({ partId: 'beacon-mount' }),
    );

    const allJson = runOnce(db, args('activity', '--json'));
    const all = JSON.parse(allJson) as ActivityReport;
    expect(all.summary).toEqual({
      totalOps: 2,
      humanOps: 1,
      agentOps: 1,
      sharedEditsCount: 1,
      worldOpsCount: 1,
      distinctHumans: 1,
      distinctAgents: 1,
      activeWorldsCount: 2,
    });
    expect(all.entries.map((e) => e.authorId)).toEqual(['agent:claude:scout-1', 'explorer:paul']);
    expect(all.activeWorlds.map((w) => w.visitUrl)).toEqual([
      '/w/island-three-banded?flags=shared-edits',
      '/w/amber-hollow?flags=shared-edits',
    ]);
    expect(all.entries.map((e) => e.visitUrl)).toEqual([
      '/w/island-three-banded?flags=shared-edits',
      '/w/amber-hollow?flags=shared-edits',
    ]);

    // Non-missing-table SQLite errors must propagate rather than silently returning an empty report.
    const brokenDb = new DatabaseSync(':memory:');
    brokenDb.exec('CREATE TABLE world_ops (id INTEGER PRIMARY KEY)');
    expect(() => queryLocalActivity(brokenDb)).toThrow(/no such column/i);

    const agentOnlyText = runOnce(
      db,
      args('activity', '--ring', 'island-three-banded', '--author', 'agent', '--limit', '1'),
    );
    expect(agentOnlyText).toContain('ring island-three-banded, filter: agent');
    expect(agentOnlyText).toContain('agent:claude:scout-1');
    expect(agentOnlyText).not.toContain('explorer:paul');
  });

  it('renders v2 generatorBreakdown, habitatBreakdown, and agentSummary while staying v1-compatible', async () => {
    const v2Payload: ActivityReport = {
      ...SAMPLE_REPORT,
      activeWorlds: [
        {
          ringKey: 'island-three-banded',
          generator: 'oneill-banded-v1',
          habitatType: 'oneill-option-b',
          habitatLabel: "O'Neill Option B",
          totalOps: 2,
          humanOps: 0,
          agentOps: 2,
          sharedEdits: 1,
          worldOps: 1,
          lastActivityMs: NOW - 1_000,
          visitUrl: '/w/island-three-banded?flags=shared-edits',
        },
        {
          ringKey: 'amber-hollow',
          generator: 'ring-v1',
          habitatType: 'open',
          habitatLabel: 'Open Ringworld',
          totalOps: 2,
          humanOps: 2,
          agentOps: 0,
          sharedEdits: 1,
          worldOps: 1,
          lastActivityMs: NOW - 3_000,
          visitUrl: '/w/amber-hollow?flags=shared-edits',
        },
      ],
      generatorBreakdown: [
        {
          generator: 'oneill-banded-v1',
          worldsCount: 1,
          totalOps: 2,
          humanOps: 0,
          agentOps: 2,
          sharedEdits: 1,
          worldOps: 1,
          lastActivityMs: NOW - 1_000,
        },
        {
          generator: 'ring-v1',
          worldsCount: 1,
          totalOps: 2,
          humanOps: 2,
          agentOps: 0,
          sharedEdits: 1,
          worldOps: 1,
          lastActivityMs: NOW - 3_000,
        },
      ],
      habitatBreakdown: [
        {
          habitatType: 'oneill-option-b',
          habitatLabel: "O'Neill Option B",
          worldsCount: 1,
          totalOps: 2,
          humanOps: 0,
          agentOps: 2,
          sharedEdits: 1,
          worldOps: 1,
          lastActivityMs: NOW - 1_000,
        },
        {
          habitatType: 'open',
          habitatLabel: 'Open Ringworld',
          worldsCount: 1,
          totalOps: 2,
          humanOps: 2,
          agentOps: 0,
          sharedEdits: 1,
          worldOps: 1,
          lastActivityMs: NOW - 3_000,
        },
      ],
      agentSummary: {
        totalAgentOps: 2,
        distinctAgents: 2,
        agentSharePct: 50,
        agentActiveWorlds: 1,
        providers: [
          {
            provider: 'gemini',
            distinctAgents: 1,
            totalOps: 1,
            sharedEdits: 1,
            worldOps: 0,
            lastActivityMs: NOW - 1_000,
          },
          {
            provider: 'claude',
            distinctAgents: 1,
            totalOps: 1,
            sharedEdits: 0,
            worldOps: 1,
            lastActivityMs: NOW - 2_000,
          },
        ],
        topAgents: [
          {
            authorId: 'agent:gemini:builder-1',
            provider: 'gemini',
            totalOps: 1,
            sharedEdits: 1,
            worldOps: 0,
            worldsCount: 1,
            lastActivityMs: NOW - 1_000,
          },
        ],
      },
    };

    const parsedV2 = parseActivityReport(v2Payload as unknown as Record<string, unknown>);
    expect(parsedV2).not.toBeNull();
    expect(parsedV2?.generatorBreakdown).toHaveLength(2);
    expect(parsedV2?.habitatBreakdown).toHaveLength(2);
    expect(parsedV2?.agentSummary?.agentSharePct).toBe(50);

    // Full v2 remote rendering includes AI/MCP summary, Habitat breakdown, and Generator breakdown
    const v2Text = await runRemote(args('activity', '--remote'), ENV, fakeFetch(200, v2Payload).fn);
    expect(v2Text).toContain(
      'AI & MCP Explorer summary: 50% of ops · 2 distinct agent(s) across 1 world(s)',
    );
    expect(v2Text).toContain('Agent & MCP providers:');
    expect(v2Text).toContain('Top active AI agents:');
    expect(v2Text).toContain('Habitat breakdown:');
    expect(v2Text).toContain("O'Neill Option B");
    expect(v2Text).toContain('Generator breakdown:');
    expect(v2Text).toContain('oneill-banded-v1');

    // v1 payload omitting v2 sections still renders cleanly without v2 headers
    const v1Text = formatActivityReport(SAMPLE_REPORT);
    expect(v1Text).not.toContain('AI & MCP Explorer summary:');
    expect(v1Text).not.toContain('Habitat breakdown:');
    expect(v1Text).not.toContain('Generator breakdown:');

    // Remote --generator & --habitat filters narrow v2 payloads accurately
    const filteredJson = await runRemote(
      args(
        'activity',
        '--remote',
        '--generator',
        'oneill-banded-v1',
        '--habitat',
        'oneill-option-b',
        '--json',
      ),
      ENV,
      fakeFetch(200, v2Payload).fn,
    );
    const filtered = JSON.parse(filteredJson) as ActivityReport;
    expect(filtered.activeWorlds.map((w) => w.ringKey)).toEqual(['island-three-banded']);
    expect(filtered.entries.map((e) => e.ringKey)).toEqual(['island-three-banded']);
    expect(filtered.generatorBreakdown?.map((g) => g.generator)).toEqual(['oneill-banded-v1']);
    expect(filtered.habitatBreakdown?.map((h) => h.habitatType)).toEqual(['oneill-option-b']);
    expect(filtered.summary.totalOps).toBe(2);

    // --since filter narrows remote entries cleanly
    const sinceFiltered = filterActivityReport(v2Payload, { since: NOW - 2_000 });
    expect(sinceFiltered.entries.map((e) => e.ringKey)).toEqual(['island-three-banded']);
    expect(sinceFiltered.activeWorlds.map((w) => w.ringKey)).toEqual(['island-three-banded']);
  });

  it('validates --generator and --habitat CLI flags and filters local SQLite activity', () => {
    const parsed = args(
      'activity',
      '--generator',
      'volcanic-caldera-v1',
      '--habitat',
      'open',
      '--since',
      '10m',
    );
    expect(parsed.generator).toBe('volcanic-caldera-v1');
    expect(parsed.habitat).toBe('open');
    expect(parsed.since).toBe(NOW - 600_000);

    expect(() => args('activity', '--generator', '../evil')).toThrow(ArgError);
    expect(() => args('activity', '--habitat', 'space-station')).toThrow(ArgError);

    const db = makeLocalDb();
    db.prepare(
      `INSERT INTO world_ops
         (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'island-three-banded',
      0,
      0,
      'cairn',
      'place',
      'c-b',
      'op-b',
      'agent:mcp-explorer:scout-1',
      'agent',
      12,
      NOW - 1_000,
      0,
      JSON.stringify({ motif: 'rim' }),
    );
    db.prepare(
      `INSERT INTO shared_edit_ops
         (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'caldera-ridge',
      0,
      0,
      0,
      0,
      0,
      'build',
      'place',
      'e-v',
      'ed-v',
      'explorer:ada',
      'human',
      18,
      NOW - 2_000,
      0,
      JSON.stringify({ partId: 'vent-mast', generator: 'volcanic-caldera-v1', ends: 'rim' }),
    );

    const localBanded = JSON.parse(
      runOnce(db, args('activity', '--habitat', 'oneill-option-b', '--json')),
    ) as ActivityReport;
    expect(localBanded.activeWorlds.map((w) => w.ringKey)).toEqual(['island-three-banded']);
    expect(localBanded.agentSummary?.providers[0]?.provider).toBe('mcp-explorer');
    expect(localBanded.habitatBreakdown?.[0]?.habitatType).toBe('oneill-option-b');

    const localVolcanic = JSON.parse(
      runOnce(db, args('activity', '--generator', 'volcanic-caldera-v1', '--json')),
    ) as ActivityReport;
    expect(localVolcanic.activeWorlds.map((w) => w.ringKey)).toEqual(['caldera-ridge']);
    expect(localVolcanic.entries.map((e) => e.authorId)).toEqual(['explorer:ada']);
  });

  it('classifies M3/M4/M5/M6 activity, builds strict-ring-key /w/ & CLI join commands, and renders --markdown & --join-cmd', async () => {
    expect(() => args('activity', '--markdown', '--json')).toThrow(ArgError);
    expect(() => args('errors', '--markdown')).toThrow(ArgError);
    expect(() => args('errors', '--join-cmd')).toThrow(ArgError);

    const parsedFlags = args('activity', '--markdown', '--join-cmd', '--remote');
    expect(parsedFlags.markdown).toBe(true);
    expect(parsedFlags.joinCmd).toBe(true);

    expect(isStrictObservatoryRingKey('island-three-banded')).toBe(true);
    expect(isStrictObservatoryRingKey('bad..slug')).toBe(false);
    expect(isStrictObservatoryRingKey('bad:colon')).toBe(false);
    expect(buildActivityJoinSpec({ ringKey: 'bad..slug' })).toBeNull();
    expect(buildActivityJoinSpec({ ringKey: 'bad:colon' })).toBeNull();

    const oneillJoin = buildActivityJoinSpec(
      {
        ringKey: 'island-three-banded',
        generator: 'oneill-banded-v1',
        habitatType: 'oneill-option-b',
      },
      'https://preview.arcward.app/',
    );
    expect(oneillJoin?.sharedUrl).toBe(
      'https://preview.arcward.app/w/island-three-banded?flags=shared-edits,live-presence&gen=oneill-banded-v1&ends=caps&bands=6',
    );
    expect(oneillJoin?.cliCommand).toBe(
      'node tools/mcp-explorer/src/cli.ts explore --url https://preview.arcward.app/mcp --ring island-three-banded --agent explorer --steps 6 --leave-beacon --generator oneill-banded-v1 --ends caps --bands 6 --avoid-windows',
    );

    const m3m4m5m6Report: ActivityReport = {
      ...SAMPLE_REPORT,
      activeWorlds: [
        {
          ringKey: 'island-three-banded',
          generator: 'oneill-banded-v1',
          habitatType: 'oneill-option-b',
          habitatLabel: "O'Neill Option B",
          totalOps: 2,
          humanOps: 0,
          agentOps: 2,
          sharedEdits: 1,
          worldOps: 1,
          lastActivityMs: NOW - 500,
          visitUrl: '/w/island-three-banded?flags=shared-edits',
        },
        {
          ringKey: 'sea-stacks-cove',
          generator: 'sea-stacks-v1',
          habitatType: 'open',
          habitatLabel: 'Open Ringworld',
          totalOps: 2,
          humanOps: 2,
          agentOps: 0,
          sharedEdits: 1,
          worldOps: 1,
          lastActivityMs: NOW - 2_000,
          visitUrl: '/w/sea-stacks-cove?flags=shared-edits',
        },
      ],
      entries: [
        {
          source: 'world_op',
          seq: 20,
          ringKey: 'sea-stacks-cove',
          region: { rs: 0, ru: 0 },
          kind: 'fauna',
          action: 'call',
          entityId: 'f-1',
          authorId: 'explorer:paul',
          authorType: 'human',
          createdAt: NOW - 2_000,
          simTimeS: 10,
          summary: 'fauna ecology sky-heron migration',
          visitUrl: '/w/sea-stacks-cove?flags=shared-edits',
        },
        {
          source: 'world_op',
          seq: 21,
          ringKey: 'sea-stacks-cove',
          region: { rs: 0, ru: 0 },
          kind: 'transit',
          action: 'repair',
          entityId: 't-1',
          authorId: 'explorer:paul',
          authorType: 'human',
          createdAt: NOW - 1_500,
          simTimeS: 15,
          summary: 'transit relay online',
          visitUrl: '/w/sea-stacks-cove?flags=shared-edits',
        },
        {
          source: 'shared_edit',
          seq: 22,
          ringKey: 'island-three-banded',
          region: { rs: 1, ru: 0 },
          kind: 'build',
          action: 'place',
          entityId: 'b-1',
          authorId: 'agent:claude:builder',
          authorType: 'agent',
          createdAt: NOW - 1_000,
          simTimeS: 20,
          summary: 'build shelter hearth enclosure',
          visitUrl: '/w/island-three-banded?flags=shared-edits',
        },
        {
          source: 'world_op',
          seq: 23,
          ringKey: 'island-three-banded',
          region: { rs: 1, ru: 0 },
          kind: 'orbital',
          action: 'launch',
          entityId: 'o-1',
          authorId: 'agent:gemini:pilot',
          authorType: 'agent',
          createdAt: NOW - 500,
          simTimeS: 30,
          summary: 'system-space orbital launch via mcp',
          visitUrl: '/w/island-three-banded?flags=shared-edits',
        },
      ],
    };

    expect(m3m4m5m6Report.entries.map((e) => classifyActivityMilestone(e))).toEqual([
      'm3-living-world',
      'm4-shared-transit',
      'm5-survival-building',
      'm6-orbital-mcp',
    ]);
    const breakdown = buildMilestoneBreakdown(m3m4m5m6Report.entries);
    expect(breakdown).toHaveLength(4);
    expect(breakdown.map((b) => b.sharePct)).toEqual([25, 25, 25, 25]);

    const md = formatActivityMarkdown(m3m4m5m6Report, {
      joinCmd: true,
      origin: 'https://arcward.app',
    });
    expect(md).toContain('# Arcward Shared-World Observatory Digest');
    expect(md).toContain('## M3/M4/M5/M6 Feature Activity Breakdown');
    expect(md).toContain('M3 Living World (fauna/ecology/caves)');
    expect(md).toContain('M4 Shared Worlds & Transit (/w/ & transit)');
    expect(md).toContain('M5 Survival, Building & Digging');
    expect(md).toContain('M6 System Space, Orbital & MCP');
    expect(md).toContain('## Human & AI Agent Join Commands');
    expect(md).toContain(
      'https://arcward.app/w/island-three-banded?flags=shared-edits,live-presence&gen=oneill-banded-v1&ends=caps&bands=6',
    );
    expect(md).toContain('--ends caps --bands 6 --avoid-windows');
    expect(md).toContain('https://arcward.app/w/sea-stacks-cove?flags=shared-edits,live-presence');

    // Remote --markdown --join-cmd and plain text --join-cmd both work cleanly.
    const remoteMd = await runRemote(
      args('activity', '--remote', '--markdown', '--join-cmd'),
      ENV,
      fakeFetch(200, m3m4m5m6Report).fn,
    );
    expect(remoteMd).toContain('## M3/M4/M5/M6 Feature Activity Breakdown');
    expect(remoteMd).toContain('```bash');

    const remoteJoinText = await runRemote(
      args('activity', '--remote', '--join-cmd'),
      ENV,
      fakeFetch(200, m3m4m5m6Report).fn,
    );
    expect(remoteJoinText).toContain('Shared /w/ join URLs & MCP Explorer CLI commands:');
    expect(remoteJoinText).toContain('node tools/mcp-explorer/src/cli.ts explore');

    // Local SQLite runOnce with --markdown --join-cmd also renders digest + join commands.
    const db = makeLocalDb();
    db.prepare(
      `INSERT INTO shared_edit_ops
         (ring_key, chunk_x, chunk_y, chunk_z, rs, ru, kind, action, entity_id, client_op_id, author_id, author_kind, sim_time_s, created_at, hidden, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      'island-three-banded',
      0,
      0,
      0,
      1,
      0,
      'build',
      'place',
      'e-md',
      'ed-md',
      'agent:claude:builder',
      'agent',
      15,
      NOW - 1_000,
      0,
      JSON.stringify({ partId: 'hearth' }),
    );
    const localMd = runOnce(db, args('activity', '--markdown', '--join-cmd'));
    expect(localMd).toContain('# Arcward Shared-World Observatory Digest');
    expect(localMd).toContain('M5 Survival, Building & Digging');
    expect(localMd).toContain(
      'https://arcward.app/w/island-three-banded?flags=shared-edits,live-presence',
    );
  });
});
