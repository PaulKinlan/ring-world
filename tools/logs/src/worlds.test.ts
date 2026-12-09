import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ArgError, parseArgs } from './args.ts';
import { tablesFor } from './follow.ts';
import { RemoteError, remoteUrl, runRemote } from './remote.ts';
import { runOnce } from './run.ts';
import {
  formatWorldSummary,
  parseWorldSummary,
  queryLocalWorlds,
  type WorldSummary,
} from './worlds.ts';

const NOW = 1_800_000_000_000;
const ENV = { ARCWARD_ACCESS_CLIENT_ID: 'id.access', ARCWARD_ACCESS_CLIENT_SECRET: 's3cret' };
const args = (...argv: string[]) => parseArgs(argv, {}, NOW);

const SAMPLE_SUMMARY: WorldSummary = {
  totalWorldOps: 14,
  totalSharedEdits: 9,
  totalSnapshots: 3,
  hiddenOpsCount: 2,
  activeRings24h: 2,
  actorCounts: {
    humanOps: 11,
    agentOps: 12,
    distinctHumans: 3,
    distinctAgents: 2,
  },
  topAgents: [
    {
      authorId: 'agent:claude-builder',
      worldOps: 5,
      sharedEdits: 4,
      totalOps: 9,
      lastActivityMs: NOW - 60_000,
    },
    {
      authorId: 'agent:gemini-scout',
      worldOps: 3,
      sharedEdits: 0,
      totalOps: 3,
      lastActivityMs: NOW - 300_000,
    },
  ],
  topRings: [
    {
      ringKey: 'terran-prime',
      worldOpCount: 10,
      editOpCount: 7,
      regionCount: 4,
      lastActivityMs: NOW - 60_000,
      hasAgentActivity: true,
    },
    {
      ringKey: 'lunar-outpost',
      worldOpCount: 4,
      editOpCount: 2,
      regionCount: 1,
      lastActivityMs: NOW - 7_200_000,
      hasAgentActivity: false,
    },
  ],
};

function fake(status: number, body: unknown) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fn = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
  };
  return { fn, calls };
}

describe('pnpm logs worlds (args & remote)', () => {
  it('parses worlds subcommand flags and constructs /admin/api/world/summary URL', () => {
    const a = args('worlds', '--remote');
    expect(a.command).toBe('worlds');
    expect(remoteUrl(a)).toBe('https://arcward.app/admin/api/world/summary');

    const preview = args('worlds', '--remote', '--preview', '--json');
    expect(preview.json).toBe(true);
    expect(remoteUrl(preview)).toBe('https://arcward.app/admin/api/world/summary?db=preview');

    const custom = args('worlds', '--remote', '--url', 'http://localhost:8787/');
    expect(remoteUrl(custom)).toBe('http://localhost:8787/admin/api/world/summary');

    expect(() => args('worlds', '--follow')).toThrow(ArgError);
    expect(tablesFor('worlds')).toEqual([]);
  });

  it('fetches /admin/api/world/summary with Cloudflare Access headers and formats plain text or JSON', async () => {
    const f = fake(200, SAMPLE_SUMMARY);
    const out = await runRemote(args('worlds', '--remote'), ENV, f.fn);
    expect(f.calls[0]?.url).toBe('https://arcward.app/admin/api/world/summary');
    expect(f.calls[0]?.init.headers).toEqual({
      'CF-Access-Client-Id': 'id.access',
      'CF-Access-Client-Secret': 's3cret',
    });
    expect(out).toContain('Shared worlds: 14 world ops, 9 shared edits, 3 snapshots');
    expect(out).toContain('Actors: 11 human ops (3 humans)');
    expect(out).toContain('12 AI agent ops (2 agents)');
    expect(out).toContain('terran-prime');
    expect(out).toContain('lunar-outpost');
    expect(out).toContain('agent:claude-builder');

    const jsonOut = await runRemote(args('worlds', '--remote', '--json'), ENV, f.fn);
    expect(JSON.parse(jsonOut)).toEqual(SAMPLE_SUMMARY);
  });

  it('handles 401, 403, 404, missing credentials, and malformed payloads with RemoteError', async () => {
    await expect(
      runRemote(args('worlds', '--remote'), {}, fake(200, SAMPLE_SUMMARY).fn),
    ).rejects.toThrow(/ARCWARD_ACCESS_CLIENT_ID/);
    await expect(
      runRemote(args('worlds', '--remote'), ENV, fake(401, { error: 'unauthorized' }).fn),
    ).rejects.toThrow(RemoteError);
    await expect(
      runRemote(args('worlds', '--remote'), ENV, fake(403, { error: 'forbidden' }).fn),
    ).rejects.toThrow(RemoteError);
    await expect(
      runRemote(args('worlds', '--remote'), ENV, fake(404, { error: 'not found' }).fn),
    ).rejects.toThrow(/404: not found/);
    await expect(
      runRemote(args('worlds', '--remote'), ENV, fake(200, { unexpected: true }).fn),
    ).rejects.toThrow(/unexpected world summary payload/);
  });

  it('validates and formats empty summaries cleanly', () => {
    expect(parseWorldSummary({})).toBeNull();
    expect(parseWorldSummary({ totalWorldOps: -1 })).toBeNull();

    const empty: WorldSummary = {
      totalWorldOps: 0,
      totalSharedEdits: 0,
      totalSnapshots: 0,
      hiddenOpsCount: 0,
      activeRings24h: 0,
      actorCounts: { humanOps: 0, agentOps: 0, distinctHumans: 0, distinctAgents: 0 },
      topAgents: [],
      topRings: [],
    };
    const text = formatWorldSummary(empty);
    expect(text).toContain('No active shared worlds yet.');
    expect(text).not.toContain('Top active AI agents:');
  });
});

describe('pnpm logs worlds (local SQLite)', () => {
  it('returns zero totals cleanly on an empty database without shared-world tables', () => {
    const db = new DatabaseSync(':memory:');
    try {
      const summary = queryLocalWorlds(db, NOW);
      expect(summary).toEqual({
        totalWorldOps: 0,
        totalSharedEdits: 0,
        totalSnapshots: 0,
        hiddenOpsCount: 0,
        activeRings24h: 0,
        actorCounts: { humanOps: 0, agentOps: 0, distinctHumans: 0, distinctAgents: 0 },
        topAgents: [],
        topRings: [],
      });
      const jsonOut = runOnce(db, args('worlds', '--json'));
      expect(JSON.parse(jsonOut)).toEqual(summary);
      expect(runOnce(db, args('worlds'))).toContain('No active shared worlds yet.');
    } finally {
      db.close();
    }
  });

  it('aggregates local world_ops, shared_edit_ops, and shared_chunk_snapshots accurately', () => {
    const db = new DatabaseSync(':memory:');
    try {
      db.exec(`
        CREATE TABLE world_ops (
          id TEXT PRIMARY KEY,
          ring_key TEXT NOT NULL,
          rs INTEGER NOT NULL,
          ru INTEGER NOT NULL,
          author_id TEXT NOT NULL,
          author_kind TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          hidden INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE shared_edit_ops (
          id TEXT PRIMARY KEY,
          ring_key TEXT NOT NULL,
          rs INTEGER NOT NULL,
          ru INTEGER NOT NULL,
          author_id TEXT NOT NULL,
          author_kind TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          hidden INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE shared_chunk_snapshots (
          ring_key TEXT NOT NULL,
          rs INTEGER NOT NULL,
          ru INTEGER NOT NULL
        );
      `);
      db.prepare(
        `INSERT INTO world_ops (id, ring_key, rs, ru, author_id, author_kind, created_at, hidden)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('w1', 'ring-alpha', 0, 0, 'human:alice', 'human', NOW - 10_000, 0);
      db.prepare(
        `INSERT INTO world_ops (id, ring_key, rs, ru, author_id, author_kind, created_at, hidden)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('w2', 'ring-alpha', 1, 0, 'agent:scout', 'agent', NOW - 5_000, 0);
      db.prepare(
        `INSERT INTO world_ops (id, ring_key, rs, ru, author_id, author_kind, created_at, hidden)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('w3', 'ring-alpha', 1, 0, 'agent:scout', 'agent', NOW - 4_000, 1);

      db.prepare(
        `INSERT INTO shared_edit_ops (id, ring_key, rs, ru, author_id, author_kind, created_at, hidden)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('e1', 'ring-alpha', 1, 0, 'agent:scout', 'agent', NOW - 2_000, 0);
      db.prepare(
        `INSERT INTO shared_edit_ops (id, ring_key, rs, ru, author_id, author_kind, created_at, hidden)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run('e2', 'ring-old', 3, 2, 'human:alice', 'human', NOW - 100_000_000, 0);

      db.prepare('INSERT INTO shared_chunk_snapshots (ring_key, rs, ru) VALUES (?, ?, ?)').run(
        'ring-alpha',
        0,
        0,
      );

      const summary = queryLocalWorlds(db, NOW);
      expect(summary.totalWorldOps).toBe(2);
      expect(summary.totalSharedEdits).toBe(2);
      expect(summary.totalSnapshots).toBe(1);
      expect(summary.hiddenOpsCount).toBe(1);
      expect(summary.activeRings24h).toBe(1);
      expect(summary.actorCounts).toEqual({
        humanOps: 2,
        agentOps: 2,
        distinctHumans: 1,
        distinctAgents: 1,
      });
      expect(summary.topRings[0]).toEqual({
        ringKey: 'ring-alpha',
        worldOpCount: 2,
        editOpCount: 1,
        regionCount: 2,
        lastActivityMs: NOW - 2_000,
        hasAgentActivity: true,
      });
      expect(summary.topAgents[0]).toEqual({
        authorId: 'agent:scout',
        worldOps: 1,
        sharedEdits: 1,
        totalOps: 2,
        lastActivityMs: NOW - 2_000,
      });
    } finally {
      db.close();
    }
  });
});
