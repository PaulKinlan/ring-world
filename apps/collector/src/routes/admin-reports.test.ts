// Moderator review of player reports (task launch-player-reports, #5898).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { queryChunkEdits } from '../shared-edits/store.ts';
import { handleAdmin } from './admin.ts';
import {
  applyModerationAction,
  handleAdminReports,
  listReportGroups,
  MODERATION_AUTHOR_ID,
} from './admin-reports.ts';
import { renderAdminReportsPage } from './admin-reports-page.ts';
import { handleEchoStones } from './echo-stones.ts';
import {
  createReportsD1,
  insertBuildOp,
  insertTrace,
  type ReportsTestD1,
} from './player-reports.test-d1.ts';
import { handleSharedDirectory } from './shared-directory.ts';
import { handleWorld } from './world.ts';

const A = 'p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'p_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const RING = 'amber-hollow';

let d1: ReportsTestD1;
let env: Env;
let clock = 1_000;

function report(kind: string, targetId: string, reporter: string, reason = 'offensive', note = '') {
  clock += 10;
  d1.rows(
    `INSERT INTO player_reports (target_kind, ring_key, target_id, reporter_id, reason, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    kind,
    RING,
    targetId,
    reporter,
    reason,
    note,
    clock,
  );
}

function stone(objectId: string, author: string): void {
  d1.rows(
    `INSERT INTO echo_stones (ring_key, object_id, rs, ru, author_id, author_kind, timbre, cadence,
       pos_json, normal_json, transcript, created_sim_s, created_at)
     VALUES (?, ?, 0, 0, ?, 'human', 'crystal', 'welcome', '{}', '{}', 'Welcome, traveller', 1, 1000)
     RETURNING seq`,
    RING,
    objectId,
    author,
  );
}

const visibleBuilds = (ring = RING) =>
  d1
    .rows<{ entity_id: string }>(
      `SELECT entity_id FROM shared_edit_ops o WHERE ring_key = ? AND kind = 'build' AND action = 'place'
         AND hidden = 0 ORDER BY entity_id`,
      ring,
    )
    .map((r) => r.entity_id);

beforeEach(() => {
  d1 = createReportsD1();
  env = { ENV: 'dev', OBS_DB: d1.db } as unknown as Env;
  insertBuildOp(d1, { entityId: 'wall-a1', authorId: A });
  insertBuildOp(d1, { entityId: 'wall-a2', authorId: A, chunk: [3, 3, 0] });
  insertBuildOp(d1, { entityId: 'wall-b1', authorId: B });
  insertBuildOp(d1, { entityId: 'wall-a-elsewhere', authorId: A, ringKey: 'blue-shelf' });
  stone('stone-a', A);
  stone('stone-b', B);
});
afterEach(() => d1.close());

describe('listReportGroups', () => {
  it('groups by thing, counts reasons, keeps notes as text and previews the thing', async () => {
    report('build', 'wall-a1', 'p_r1', 'offensive', '<b>slur</b>');
    report('build', 'wall-a1', 'p_r2', 'griefing');
    report('echo-stone', 'stone-b', 'p_r1', 'spam');
    report('name', RING, 'p_r3', 'offensive');
    const groups = await listReportGroups(d1.db);
    expect(groups.map((g) => [g.kind, g.targetId, g.reportCount])).toEqual([
      ['build', 'wall-a1', 2],
      ['name', RING, 1],
      ['echo-stone', 'stone-b', 1],
    ]);
    const [b, n, s] = groups;
    expect(b?.reasons).toEqual({ offensive: 1, griefing: 1 });
    expect(b?.notes).toEqual(['<b>slur</b>']);
    expect(b?.preview).toMatchObject({
      exists: true,
      visible: true,
      authorId: A,
      summary: 'stone wall',
    });
    expect(s?.preview).toMatchObject({
      authorId: B,
      summary: '"Welcome, traveller" (crystal, welcome)',
    });
    expect(n?.preview).toMatchObject({ visible: true });
  });
});

describe('applyModerationAction', () => {
  it('dismiss closes the reports, changes nothing in the world and logs who acted', async () => {
    report('build', 'wall-a1', 'p_r1');
    const r = await applyModerationAction(
      d1.db,
      'dismiss',
      { kind: 'build', ringKey: RING, targetId: 'wall-a1' },
      'paul@example.com',
      5,
    );
    expect(r).toMatchObject({ ok: true, reportsClosed: 1, authorId: A });
    expect(visibleBuilds()).toEqual(['wall-a1', 'wall-a2', 'wall-b1']);
    expect(d1.rows('SELECT status, resolved_by FROM player_reports')).toEqual([
      { status: 'dismissed', resolved_by: 'paul@example.com' },
    ]);
    expect(d1.rows('SELECT action, actor, author_id FROM moderation_actions')).toEqual([
      { action: 'dismiss', actor: 'paul@example.com', author_id: A },
    ]);
  });

  it("remove hides only that build, drops its snapshot and leaves the author's and others' builds", async () => {
    d1.rows(
      `INSERT INTO shared_chunk_snapshots VALUES (?, 1, 2, 0, 3, 2, 'h', NULL, '{}', 1) RETURNING ring_key`,
      RING,
    );
    report('build', 'wall-a1', 'p_r1');
    const r = await applyModerationAction(
      d1.db,
      'remove',
      { kind: 'build', ringKey: RING, targetId: 'wall-a1' },
      'paul@example.com',
      9,
    );
    expect(r).toMatchObject({
      ok: true,
      reportsClosed: 1,
      detail: { hiddenCount: 1, tombstoned: true },
    });
    expect(visibleBuilds()).toEqual(['wall-a2', 'wall-b1']);
    expect(visibleBuilds('blue-shelf')).toEqual(['wall-a-elsewhere']);
    expect(d1.rows('SELECT * FROM shared_chunk_snapshots')).toEqual([]);
    // A delta-syncing client gets the moderator's remove op after its cursor.
    const delta = await queryChunkEdits(
      d1.db,
      RING,
      { chunkX: 1, chunkY: 2, chunkZ: 0 },
      { since: 3 },
    );
    expect(delta.ops.map((o) => [o.action, o.entityId, o.authorId])).toEqual([
      ['remove', 'wall-a1', MODERATION_AUTHOR_ID],
    ]);
    // A fresh client sees B's wall and no trace of A's.
    const fresh = await queryChunkEdits(
      d1.db,
      RING,
      { chunkX: 1, chunkY: 2, chunkZ: 0 },
      { since: 0 },
    );
    expect(fresh.ops.filter((o) => o.action === 'place').map((o) => o.entityId)).toEqual([
      'wall-b1',
    ]);
    expect(d1.rows('SELECT status FROM player_reports')).toEqual([{ status: 'removed' }]);
    // Removing again is harmless.
    const again = await applyModerationAction(
      d1.db,
      'remove',
      { kind: 'build', ringKey: RING, targetId: 'wall-a1' },
      'paul@example.com',
      10,
    );
    expect(again).toMatchObject({
      ok: true,
      reportsClosed: 0,
      detail: { hiddenCount: 1, tombstoned: false },
    });
  });

  it('pages only removed stone IDs past a caught-up cursor, once per hide and region', async () => {
    const poll = async (removedSince: number, rs = 0) => {
      const response = await handleEchoStones(
        new Request(
          `https://arcward.app/_/w/${RING}/echo-stones/${rs}/0?since=2&limit=1&removedSince=${removedSince}`,
        ),
        env,
      );
      return response.json();
    };
    for (const targetId of ['stone-a', 'stone-a', 'stone-b']) {
      await applyModerationAction(
        d1.db,
        'remove',
        { kind: 'echo-stone', ringKey: RING, targetId },
        'paul',
        1,
      );
    }
    expect(await poll(0)).toMatchObject({
      stones: [],
      nextSeq: 2,
      removedIds: ['stone-a'],
      nextRemovedSeq: 1,
    });
    expect(await poll(1)).toMatchObject({ removedIds: ['stone-b'], nextRemovedSeq: 2 });
    expect(await poll(2)).toMatchObject({ removedIds: [], nextRemovedSeq: 2 });
    expect(await poll(0, 1)).toMatchObject({ removedIds: [], nextRemovedSeq: 0 });
  });

  it('remove hides one echo stone, or a name from public lists', async () => {
    await applyModerationAction(
      d1.db,
      'remove',
      { kind: 'echo-stone', ringKey: RING, targetId: 'stone-a' },
      'paul',
      1,
    );
    expect(d1.rows('SELECT object_id, hidden FROM echo_stones ORDER BY object_id')).toEqual([
      { object_id: 'stone-a', hidden: 1 },
      { object_id: 'stone-b', hidden: 0 },
    ]);
    await applyModerationAction(
      d1.db,
      'remove',
      { kind: 'name', ringKey: RING, targetId: RING },
      'paul',
      1,
    );
    expect(d1.rows('SELECT ring_key, name, hidden_by FROM moderation_hidden_names')).toEqual([
      { ring_key: RING, name: RING, hidden_by: 'paul' },
    ]);
  });

  it('a removed ring name leaves the public shared-world directory', async () => {
    const listed = async () => {
      const res = await handleSharedDirectory(
        new Request('https://arcward.app/_/w/directory'),
        env,
      );
      const body = (await res.json()) as { worlds: { ringKey: string }[] };
      return body.worlds.map((w) => w.ringKey).sort();
    };
    expect(await listed()).toEqual(['amber-hollow', 'blue-shelf']);
    await applyModerationAction(
      d1.db,
      'remove',
      { kind: 'name', ringKey: 'blue-shelf', targetId: 'blue-shelf' },
      'paul',
      1,
    );
    expect(await listed()).toEqual(['amber-hollow']);
  });

  it('rollback-author removes everything that author made, everywhere, and nothing else', async () => {
    for (const [kind, action] of [
      ['marking', 'stamp'],
      ['echo-stone', 'place'],
      ['craft-ghost', 'publish'],
    ] as const) {
      d1.rows(
        `INSERT INTO world_ops (ring_key,rs,ru,kind,action,entity_id,client_op_id,author_id,author_kind,sim_time_s,created_at,payload_json)
        VALUES (?,0,0,?,?,?,?,?,'human',1,1,'{"private":true}') RETURNING seq`,
        RING,
        kind,
        action,
        kind,
        kind,
        A,
      );
    }
    report('echo-stone', 'stone-a', 'p_r1');
    const r = await applyModerationAction(
      d1.db,
      'rollback-author',
      { kind: 'echo-stone', ringKey: RING, targetId: 'stone-a' },
      'paul',
      1,
    );
    expect(r).toMatchObject({
      ok: true,
      authorId: A,
      reportsClosed: 1,
      detail: { buildsRemoved: 3, echoStonesHidden: 1, worldOpsHidden: 3 },
    });
    const delta = await handleWorld(
      new Request(`https://arcward.app/_/w/${RING}/region/0/0?since=3`),
      env,
    );
    expect(await delta.json()).toMatchObject({
      nextSeq: 6,
      ops: [
        { kind: 'marking', action: 'erase', entityId: 'marking', payload: {} },
        { kind: 'echo-stone', action: 'remove', entityId: 'echo-stone' },
        { kind: 'craft-ghost', action: 'remove', entityId: 'craft-ghost' },
      ],
    });
    expect(d1.rows('SELECT object_id FROM echo_stone_removals')).toEqual([
      { object_id: 'stone-a' },
    ]);
    expect(visibleBuilds()).toEqual(['wall-b1']);
    expect(visibleBuilds('blue-shelf')).toEqual([]);
    expect(d1.rows('SELECT object_id FROM echo_stones WHERE hidden = 0')).toEqual([
      { object_id: 'stone-b' },
    ]);
    expect(d1.rows('SELECT status FROM player_reports')).toEqual([{ status: 'rolled-back' }]);
  });

  it('refuses rollback of a name and remove of a missing thing', async () => {
    expect(
      await applyModerationAction(
        d1.db,
        'rollback-author',
        { kind: 'name', ringKey: RING, targetId: RING },
        'paul',
      ),
    ).toMatchObject({ ok: false, status: 400 });
    expect(
      await applyModerationAction(
        d1.db,
        'remove',
        { kind: 'build', ringKey: RING, targetId: 'nope' },
        'paul',
      ),
    ).toMatchObject({ ok: false, status: 404 });
  });
});

describe('admin routes', () => {
  const call = (path: string, init?: RequestInit) =>
    handleAdmin(new Request(`https://arcward.app${path}`, init), env);

  it('lists reports and applies actions through /admin (Access-checked by handleAdmin)', async () => {
    report('build', 'wall-b1', 'p_r1');
    const list = await call('/admin/api/player-reports');
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    const body = (await list.json()) as { groups: { targetId: string }[] };
    expect(body.groups.map((g) => g.targetId)).toEqual(['wall-b1']);

    const act = await call('/admin/api/player-reports/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'remove', kind: 'build', ringKey: RING, targetId: 'wall-b1' }),
    });
    expect(act.status).toBe(200);
    expect(d1.rows('SELECT actor FROM moderation_actions')).toEqual([{ actor: 'local dev' }]);
    const after = (await (await call('/admin/api/player-reports?status=resolved')).json()) as {
      groups: { status: string }[];
      actions: { action: string }[];
    };
    expect(after.groups[0]?.status).toBe('removed');
    expect(after.actions[0]?.action).toBe('remove');
  });

  it('is absent without Cloudflare Access outside dev', async () => {
    const prod = { ...env, ENV: 'prod' } as Env;
    const res = await handleAdmin(
      new Request('https://arcward.app/admin/api/player-reports'),
      prod,
    );
    expect(res.status).toBe(404);
  });

  it('refuses bad action requests', async () => {
    const post = (body: unknown, headers: Record<string, string> = {}) =>
      handleAdminReports(
        new Request('https://arcward.app/admin/api/player-reports/action', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(body),
        }),
        env,
        'paul',
        'dev',
      );
    const ok = { action: 'dismiss', kind: 'build', ringKey: RING, targetId: 'wall-a1' };
    expect((await post({ ...ok, action: 'delete-everything' })).status).toBe(400);
    expect((await post({ ...ok, kind: 'chat' })).status).toBe(400);
    expect((await post(ok, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(ok, { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect(d1.rows('SELECT * FROM moderation_actions')).toEqual([]);
  });

  it('serves the review page with the script nonce and escapes who is signed in', async () => {
    const html = renderAdminReportsPage('<x>', 'prod', 'abc123');
    expect(html).toContain('nonce="abc123"');
    expect(html).toContain('&lt;x&gt;');
    expect(html).not.toContain('innerHTML');
    const page = await call('/admin/player-reports');
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toContain('text/html');
  });

  it('previews, removes, dismisses, and rolls back reported expedition traces', async () => {
    insertTrace(d1, { traceId: 'trace-a1', authorId: A, rev: 4 });
    insertTrace(d1, { traceId: 'trace-b1', authorId: B, rev: 5 });
    report('trace', 'trace-a1', 'p_r1', 'griefing', 'loops off cliff');
    report('trace', 'trace-b1', 'p_r2', 'spam');

    const listed = await call('/admin/api/player-reports');
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as {
      groups: {
        kind: string;
        targetId: string;
        notes: string[];
        preview: { exists: boolean; visible: boolean; authorId?: string; summary: string };
      }[];
    };
    const traceA = body.groups.find((g) => g.kind === 'trace' && g.targetId === 'trace-a1');
    expect(traceA?.notes).toEqual(['loops off cliff']);
    expect(traceA?.preview).toMatchObject({
      exists: true,
      visible: true,
      authorId: A,
      summary: '2-marker overlook trace (420 m)',
    });

    // Dismissing leaves trace-b1 visible and closes its report.
    const dismissed = await call('/admin/api/player-reports/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'dismiss',
        kind: 'trace',
        ringKey: RING,
        targetId: 'trace-b1',
      }),
    });
    expect(dismissed.status).toBe(200);
    expect(d1.rows('SELECT hidden, rev FROM shared_traces WHERE trace_id = ?', 'trace-b1')).toEqual(
      [{ hidden: 0, rev: 5 }],
    );

    // Removing trace-a1 sets hidden = 1, bumps rev, and leaves trace-b1 intact.
    const removed = await call('/admin/api/player-reports/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'remove',
        kind: 'trace',
        ringKey: RING,
        targetId: 'trace-a1',
      }),
    });
    expect(removed.status).toBe(200);
    expect(await removed.json()).toMatchObject({
      ok: true,
      reportsClosed: 1,
      detail: { hiddenCount: 1 },
    });
    const rowA = d1.rows<{ hidden: number; rev: number }>(
      'SELECT hidden, rev FROM shared_traces WHERE trace_id = ?',
      'trace-a1',
    )[0];
    expect(rowA?.hidden).toBe(1);
    expect(rowA?.rev).toBeGreaterThan(5);

    // Removing a missing trace returns 404.
    expect(
      await applyModerationAction(
        d1.db,
        'remove',
        { kind: 'trace', ringKey: RING, targetId: 'trace-nope' },
        'paul',
      ),
    ).toMatchObject({ ok: false, status: 404 });

    // Rollback-author from a trace report hides all traces, builds, world ops, and echo stones of author A.
    insertTrace(d1, { traceId: 'trace-a2', authorId: A, rev: 7 });
    report('trace', 'trace-a2', 'p_r3', 'offensive');
    const rb = await applyModerationAction(
      d1.db,
      'rollback-author',
      { kind: 'trace', ringKey: RING, targetId: 'trace-a2' },
      'paul',
      99,
    );
    expect(rb).toMatchObject({
      ok: true,
      authorId: A,
      reportsClosed: 1,
      detail: { buildsRemoved: 3, echoStonesHidden: 1, tracesHidden: 1 },
    });
    expect(d1.rows('SELECT trace_id FROM shared_traces WHERE hidden = 0')).toEqual([
      { trace_id: 'trace-b1' },
    ]);
  });
});
