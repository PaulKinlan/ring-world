import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import {
  type ActivityReport,
  formatActivityReport,
  parseActivityReport,
  queryLocalActivity,
} from './activity.ts';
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

  it('rejects invalid --author, invalid --ring, --limit > 100, and --follow', () => {
    expect(() => args('activity', '--author', 'bot')).toThrow(ArgError);
    expect(() => args('activity', '--ring', '../evil')).toThrow(ArgError);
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

    const agentOnlyText = runOnce(
      db,
      args('activity', '--ring', 'island-three-banded', '--author', 'agent', '--limit', '1'),
    );
    expect(agentOnlyText).toContain('ring island-three-banded, filter: agent');
    expect(agentOnlyText).toContain('agent:claude:scout-1');
    expect(agentOnlyText).not.toContain('explorer:paul');
  });

  it('rejects .. and : in --ring keys and rethrows non-missing-table SQLite errors in safeAll', () => {
    expect(() => args('activity', '--ring', 'bad..ring')).toThrow(ArgError);
    expect(() => args('activity', '--ring', 'bad:ring')).toThrow(ArgError);

    const brokenDb = new DatabaseSync(':memory:');
    try {
      brokenDb.exec('CREATE TABLE world_ops (incomplete TEXT)');
      expect(() => queryLocalActivity(brokenDb)).toThrow(/no such column/i);
    } finally {
      brokenDb.close();
    }
  });
});
