// Live `workerd` + local D1 two-profile test for shared-world expedition traces (#5986).
// Profile A places cairns and publishes a trace, then goes away. A fresh profile B, with no
// cookie and no contact with A, discovers the trace and has everything needed to follow it.
// Then: author removal while B is offline, a removed cairn, and moderator rollback, all seen by
// B on reconnect; plus ring isolation and authorship checks.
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

const RING = 'amber-hollow';
let opN = 0;

function cairnOp(entityId: string, ts0: number, u: number, action: 'place' | 'remove' = 'place') {
  const absS = ts0 * 64;
  return JSON.stringify({
    rs: Math.floor(absS / 2048),
    ru: Math.floor(u / 2048),
    kind: 'cairn',
    action,
    entityId,
    clientOpId: `trace-e2e-op-${++opN}`,
    authorId: 'ignored-by-server',
    authorKind: 'human',
    simTimeS: 10 + opN,
    payload:
      action === 'place'
        ? {
            cairnKind: 'trail',
            pos: { ts0, s: 0, u, h: 20 },
            phrase: { direction: 'spinward', subject: 'overlook', distance: '200m', glyph: 'arch' },
          }
        : {},
  });
}

async function post(path: string, body: string, cookie?: string): Promise<Response> {
  return w.fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body,
  });
}

interface Snapshot {
  traces: {
    traceId: string;
    mine: boolean;
    markers: { entityId: string; pos: { ts0: number } }[];
    missingMarkers: number;
    objective: { kind: string };
  }[];
}

async function snapshot(ring = RING, cookie?: string): Promise<Snapshot> {
  const res = await w.fetch(
    `/_/w/${ring}/traces/3/0`,
    cookie ? { headers: { Cookie: cookie } } : {},
  );
  expect(res.status).toBe(200);
  expect(res.headers.get('cache-control')).toBe('no-store');
  if (!cookie) expect(res.headers.get('set-cookie')).toBeNull(); // an anonymous read mints nothing
  return (await res.json()) as Snapshot;
}

describe('shared-world expedition traces in live workerd + D1 (#5986)', () => {
  it('lets a fresh profile discover and follow a trace while its author is offline', async () => {
    // Profile A places three cairns ~256 m apart in region 3:0.
    const first = await post(`/_/w/${RING}/ops`, cairnOp('trace-e2e-a1', 100, 0));
    expect(first.status).toBe(201);
    const cookieA = cookieFrom(first);
    const authorA = ((await first.json()) as { op: { authorId: string } }).op.authorId;
    for (const [id, ts0, u] of [
      ['trace-e2e-a2', 104, 20],
      ['trace-e2e-a3', 108, 40],
    ] as const) {
      expect((await post(`/_/w/${RING}/ops`, cairnOp(id, ts0, u), cookieA)).status).toBe(201);
    }
    // Profile C places a cairn of its own.
    const cRes = await post(`/_/w/${RING}/ops`, cairnOp('trace-e2e-c1', 106, 10));
    expect(cRes.status).toBe(201);

    const traceBody = (traceId: string, markers: string[]) =>
      JSON.stringify({
        traceId,
        markers,
        objective: { kind: 'overlook', pos: { ts0: 112, s: 0, u: 60, h: 40 } },
      });
    // Someone else's cairn cannot be part of A's trace; nothing is stored.
    const stolen = await post(
      `/_/w/${RING}/traces`,
      traceBody('trace-e2e-x', ['trace-e2e-a1', 'trace-e2e-c1']),
      cookieA,
    );
    expect(stolen.status).toBe(403);
    expect(await stolen.json()).toMatchObject({ ok: false, code: 'not_author' });

    const published = await post(
      `/_/w/${RING}/traces`,
      traceBody('trace-e2e-0001', ['trace-e2e-a1', 'trace-e2e-a2', 'trace-e2e-a3']),
      cookieA,
    );
    expect(published.status).toBe(201);
    // A retry after an interrupted publish replays the id and gets the same trace back.
    const retried = await post(
      `/_/w/${RING}/traces`,
      traceBody('trace-e2e-0001', ['trace-e2e-a1', 'trace-e2e-a2', 'trace-e2e-a3']),
      cookieA,
    );
    expect(retried.status).toBe(200);
    expect(await retried.json()).toMatchObject({ ok: true, duplicate: true });
    expect(w.query('SELECT trace_id FROM shared_traces WHERE ring_key = ?', RING)).toEqual([
      { trace_id: 'trace-e2e-0001' },
    ]);

    // A goes away. B, a fresh profile with no cookie, discovers the trace.
    const seenByB = await snapshot();
    expect(seenByB.traces).toHaveLength(1);
    const trace = seenByB.traces[0];
    expect(trace?.mine).toBe(false);
    expect(trace?.markers.map((m) => m.entityId)).toEqual([
      'trace-e2e-a1',
      'trace-e2e-a2',
      'trace-e2e-a3',
    ]);
    expect(trace?.markers.map((m) => m.pos.ts0)).toEqual([100, 104, 108]);
    expect(trace?.objective.kind).toBe('overlook');
    expect(JSON.stringify(seenByB)).not.toContain(authorA);
    // The same region of another ring is empty.
    expect((await snapshot('cold-meridian')).traces).toEqual([]);
    // The author sees it as theirs.
    expect((await snapshot(RING, cookieA)).traces[0]?.mine).toBe(true);

    // While B is offline, A removes the trace; B's next snapshot no longer has it.
    const del = await w.fetch(`/_/w/${RING}/traces/trace-e2e-0001`, {
      method: 'DELETE',
      headers: { Cookie: cookieA },
    });
    expect(del.status).toBe(200);
    expect(await del.json()).toEqual({ ok: true, removed: true });
    expect((await snapshot()).traces).toEqual([]);

    // A second trace; A removes one of its cairns: the trace degrades instead of dead-ending.
    expect(
      (
        await post(
          `/_/w/${RING}/traces`,
          traceBody('trace-e2e-0002', ['trace-e2e-a1', 'trace-e2e-a3']),
          cookieA,
        )
      ).status,
    ).toBe(201);
    expect(
      (await post(`/_/w/${RING}/ops`, cairnOp('trace-e2e-a3', 108, 40, 'remove'), cookieA)).status,
    ).toBe(201);
    const degraded = await snapshot();
    expect(degraded.traces[0]?.markers.map((m) => m.entityId)).toEqual(['trace-e2e-a1']);
    expect(degraded.traces[0]?.missingMarkers).toBe(1);

    // A moderator rolls back author A: their cairns are hidden, so the trace drops out on reconnect.
    const rb = await w.fetch('/admin/api/world/rollback', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ authorId: authorA, ringKey: RING }),
    });
    expect(rb.status).toBe(200);
    expect((await snapshot()).traces).toEqual([]);

    // Author C publishes a trace; reporter D reports it via the trace endpoint, moderator sees it
    // in /admin/api/player-reports and removes it, and a fresh anonymous reader no longer sees it.
    const cookieC = cookieFrom(cRes);
    expect((await post(`/_/w/${RING}/ops`, cairnOp('trace-e2e-c2', 108, 12), cookieC)).status).toBe(
      201,
    );
    expect(
      (
        await post(
          `/_/w/${RING}/traces`,
          traceBody('trace-e2e-0003', ['trace-e2e-c1', 'trace-e2e-c2']),
          cookieC,
        )
      ).status,
    ).toBe(201);
    const rep = await post(
      `/_/w/${RING}/traces/trace-e2e-0003/report`,
      JSON.stringify({ reason: 'griefing' }),
    );
    expect(rep.status).toBe(200);
    const queue = (await (await w.fetch('/admin/api/player-reports')).json()) as {
      groups: { kind: string; targetId: string; reportCount: number }[];
    };
    expect(queue.groups).toContainEqual(
      expect.objectContaining({ kind: 'trace', targetId: 'trace-e2e-0003', reportCount: 1 }),
    );
    const modRemove = await w.fetch('/admin/api/player-reports/action', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'remove',
        kind: 'trace',
        ringKey: RING,
        targetId: 'trace-e2e-0003',
      }),
    });
    expect(modRemove.status).toBe(200);
    expect(await modRemove.json()).toMatchObject({
      ok: true,
      reportsClosed: 1,
      detail: { hiddenCount: 1 },
    });
    expect((await snapshot()).traces).toEqual([]);
    expect(
      w.query<{ hidden: number }>(
        'SELECT hidden FROM shared_traces WHERE trace_id = ?',
        'trace-e2e-0003',
      ),
    ).toEqual([{ hidden: 1 }]);
  });
});
