// End-to-end, in the real Worker (workerd + local D1): two players in one shared world.
// Client B reports client A's build, a moderator removes it through the admin API, and after
// syncing, client B no longer sees it while A's other build and B's own build stay
// (task launch-player-reports, #5898).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cookieFrom } from '../identity/fixtures.ts';
import { startTestWorker, type TestWorker } from '../test/worker.ts';

let w: TestWorker;
beforeAll(async () => {
  w = await startTestWorker();
});
afterAll(async () => {
  await w?.dispose();
});

const RING = 'report-e2e-ring';
const pos = { ts0: 6, s: 64, u: 96, h: 16 };

interface ChunkBody {
  nextSeq: number;
  ops: { action: string; entityId: string; authorId: string }[];
}

class Client {
  cookie = '';
  cursor = 0;
  readonly seen = new Map<string, string>();
  readonly ip: string;
  constructor(ip: string) {
    this.ip = ip;
  }

  headers(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      'CF-Connecting-IP': this.ip,
      ...(this.cookie ? { Cookie: this.cookie } : {}),
    };
  }

  async build(
    entityId: string,
    dx: number,
  ): Promise<{ chunkX: number; chunkY: number; chunkZ: number }> {
    const res = await w.fetch(`/_/w/${RING}/edits`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({
        kind: 'build',
        action: 'place',
        entityId,
        clientOpId: `op-${entityId}`,
        simTimeS: 10,
        payload: { pos: { ...pos, s: pos.s + dx }, partKind: 'wall', material: 'stone', yawDeg: 0 },
      }),
    });
    expect(res.status).toBe(201);
    if (!this.cookie) this.cookie = cookieFrom(res);
    return (
      (await res.json()) as { op: { chunk: { chunkX: number; chunkY: number; chunkZ: number } } }
    ).op.chunk;
  }

  /** Delta sync the way the game does: from the last cursor, applying removes. */
  async sync(chunk: { chunkX: number; chunkY: number; chunkZ: number }): Promise<string[]> {
    const res = await w.fetch(
      `/_/w/${RING}/edits/${chunk.chunkX}/${chunk.chunkY}/${chunk.chunkZ}?since=${this.cursor}`,
      { headers: this.headers() },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as ChunkBody;
    for (const op of body.ops) {
      if (op.action === 'place') this.seen.set(op.entityId, op.authorId);
      else if (op.action === 'remove') this.seen.delete(op.entityId);
    }
    this.cursor = body.nextSeq;
    return [...this.seen.keys()].sort();
  }
}

describe('player reports end to end', () => {
  it('B reports A’s build, a moderator removes it, B stops seeing it, everything else stays', async () => {
    const a = new Client('192.0.2.201');
    const b = new Client('192.0.2.202');
    const chunk = await a.build('a-wall-rude', 4);
    const chunk2 = await a.build('a-wall-fine', 6);
    const chunk3 = await b.build('b-wall', 8);
    expect(chunk2).toEqual(chunk);
    expect(chunk3).toEqual(chunk);
    expect(await b.sync(chunk)).toEqual(['a-wall-fine', 'a-wall-rude', 'b-wall']);
    expect(await a.sync(chunk)).toEqual(['a-wall-fine', 'a-wall-rude', 'b-wall']);

    // B reports, claiming to be someone else in the body: the server records B.
    const reportRes = await w.fetch('/_/report', {
      method: 'POST',
      headers: b.headers(),
      body: JSON.stringify({
        kind: 'build',
        ringKey: RING,
        targetId: 'a-wall-rude',
        reason: 'offensive',
        note: 'spells a rude word',
        reporterId: 'p_00000000000000000000000000000000',
      }),
    });
    expect(reportRes.status).toBe(201);
    const bId = b.cookie.slice('arcward_id='.length).split('.')[0];
    expect(w.query('SELECT reporter_id FROM player_reports')).toEqual([{ reporter_id: bId }]);
    const again = await w.fetch('/_/report', {
      method: 'POST',
      headers: b.headers(),
      body: JSON.stringify({
        kind: 'build',
        ringKey: RING,
        targetId: 'a-wall-rude',
        reason: 'spam',
      }),
    });
    expect(again.status).toBe(200);

    // The moderator sees it in the queue with a preview, and removes it.
    const queue = (await (await w.fetch('/admin/api/player-reports')).json()) as {
      groups: {
        targetId: string;
        reportCount: number;
        preview: { authorId: string; visible: boolean };
      }[];
    };
    const aId = a.cookie.slice('arcward_id='.length).split('.')[0];
    expect(queue.groups).toHaveLength(1);
    expect(queue.groups[0]).toMatchObject({
      targetId: 'a-wall-rude',
      reportCount: 1,
      preview: { authorId: aId, visible: true },
    });
    const removeRes = await w.fetch('/admin/api/player-reports/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'remove',
        kind: 'build',
        ringKey: RING,
        targetId: 'a-wall-rude',
      }),
    });
    expect(removeRes.status).toBe(200);
    expect(await removeRes.json()).toMatchObject({ ok: true, reportsClosed: 1 });

    // After syncing, B no longer sees the reported wall; A's other wall and B's wall stay.
    expect(await b.sync(chunk)).toEqual(['a-wall-fine', 'b-wall']);
    expect(await a.sync(chunk)).toEqual(['a-wall-fine', 'b-wall']);
    // A third player joining now never sees it at all.
    const c = new Client('192.0.2.203');
    expect(await c.sync(chunk)).toEqual(['a-wall-fine', 'b-wall']);
    expect(w.query('SELECT action, actor FROM moderation_actions')).toEqual([
      { action: 'remove', actor: 'local dev' },
    ]);
  });
});
