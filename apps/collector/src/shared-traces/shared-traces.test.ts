// Unit tests for shared-world expedition traces (#5986): validation, publish bounds and
// authorship, idempotent retry and dedup, caps, author removal, reports, moderation of the
// underlying cairns, expiry, and ring isolation. Real SQL on an in-memory SQLite database
// migrated with the collector's own migrations.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { HourlyQuotaLimiter } from '../lib/rate-limit.ts';
import { handleSharedTraces, isSharedTracesPath } from '../routes/shared-traces.ts';
import {
  hideTraceByModeration,
  hideTracesByAuthor,
  publishTrace,
  queryRegionTraces,
  removeTrace,
  reportTrace,
  traceDistanceM,
} from './store.ts';
import { checkTraceInput, TRACE_AUTHOR_ACTIVE_CAP, TRACE_RETENTION_MS } from './validate.ts';

const here = dirname(fileURLToPath(import.meta.url));
const migration = (name: string): string =>
  readFileSync(join(here, '..', '..', 'migrations', name), 'utf8');

const C = 262_144;
const RING = 'amber-hollow';
const A = 'p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'p_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const NOW = 1_800_000_000_000;

function makeDb(beforeStatement?: (sql: string) => Promise<void>): {
  db: D1Database;
  sqlite: DatabaseSync;
} {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(migration('2026-12-09-shared-world.sql'));
  sqlite.exec(migration('2026-12-13-player-reports.sql'));
  sqlite.exec(migration('2026-12-14-shared-traces.sql'));
  sqlite.exec(migration('2026-12-14-trace-moderation.sql'));
  sqlite.exec(migration('2026-12-16-trace-report-networks.sql'));
  const wrap = (sql: string, params: unknown[]): D1PreparedStatement =>
    ({
      bind: (...next: unknown[]) => wrap(sql, next),
      async first<T>() {
        await beforeStatement?.(sql);
        return (sqlite.prepare(sql).get(...(params as never[])) as T | undefined) ?? null;
      },
      async all<T>() {
        return {
          results: sqlite.prepare(sql).all(...(params as never[])) as T[],
          success: true,
          meta: {},
        };
      },
      async run() {
        await beforeStatement?.(sql);
        const info = sqlite.prepare(sql).run(...(params as never[]));
        return { results: [], success: true, meta: { changes: Number(info.changes) } };
      },
    }) as unknown as D1PreparedStatement;
  return { db: { prepare: (sql: string) => wrap(sql, []) } as unknown as D1Database, sqlite };
}

let opSeq = 0;
function placeCairn(
  sqlite: DatabaseSync,
  id: string,
  author: string,
  ts0: number,
  u: number,
  ring = RING,
): void {
  const absS = ts0 * 64;
  sqlite
    .prepare(
      `INSERT INTO world_ops (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id,
         author_kind, sim_time_s, created_at, payload_json)
       VALUES (?, ?, ?, 'cairn', 'place', ?, ?, ?, 'human', 1, ?, ?)`,
    )
    .run(
      ring,
      Math.floor(absS / 2048),
      Math.floor(u / 2048),
      id,
      `op-${++opSeq}`,
      author,
      NOW,
      JSON.stringify({
        cairnKind: 'trail',
        pos: { ts0, s: 0, u, h: 10 },
        phrase: { direction: 'spinward', subject: 'overlook', distance: '200m', glyph: 'arch' },
      }),
    );
}

function removeCairn(sqlite: DatabaseSync, id: string, author: string): void {
  sqlite
    .prepare(
      `INSERT INTO world_ops (ring_key, rs, ru, kind, action, entity_id, client_op_id, author_id,
         author_kind, sim_time_s, created_at, payload_json)
       VALUES (?, 0, 0, 'cairn', 'remove', ?, ?, ?, 'human', 2, ?, '{}')`,
    )
    .run(RING, id, `op-${++opSeq}`, author, NOW);
}

function input(traceId: string, markers: string[], objectiveTs0 = 112, authorId = A) {
  const checked = checkTraceInput({
    traceId,
    markers,
    objective: { kind: 'overlook', pos: { ts0: objectiveTs0, s: 0, u: 40, h: 30 } },
    authorId,
    authorKind: 'human',
  });
  if (!checked.ok) throw new Error(checked.error);
  return checked.value;
}

function seed(sqlite: DatabaseSync): void {
  // Three of A's cairns ~640 m apart, spinward of the origin (region 3:0), and one of B's.
  placeCairn(sqlite, 'cairn-a1', A, 100, 0);
  placeCairn(sqlite, 'cairn-a2', A, 104, 20);
  placeCairn(sqlite, 'cairn-a3', A, 108, 40);
  placeCairn(sqlite, 'cairn-b1', B, 106, 10);
}

const opts = { circumferenceM: C, now: NOW };

describe('shared-world expedition traces', () => {
  it('validates the closed-vocabulary input', () => {
    expect(checkTraceInput({ traceId: 'short', markers: ['a', 'b'] }).ok).toBe(false);
    const base = {
      traceId: 'trace-0001',
      objective: { kind: 'overlook', pos: { ts0: 1, s: 0, u: 0, h: 0 } },
      authorId: A,
      authorKind: 'human',
    };
    expect(checkTraceInput({ ...base, markers: ['only-one'] }).ok).toBe(false);
    expect(checkTraceInput({ ...base, markers: ['a1', 'a1'] }).ok).toBe(false);
    expect(
      checkTraceInput({
        ...base,
        markers: ['a1', 'a2'],
        objective: { kind: 'party', pos: base.objective.pos },
      }).ok,
    ).toBe(false);
    expect(
      checkTraceInput({ ...base, markers: ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'] }).ok,
    ).toBe(false);
    expect(
      checkTraceInput({ ...base, markers: ['a1', 'a2'], note: 'free text is ignored' }).ok,
    ).toBe(true);
    expect(
      traceDistanceM({ ts0: 0, s: 10, u: 0, h: 0 }, { ts0: C / 64 - 1, s: 54, u: 0, h: 0 }, C),
    ).toBe(20);
  });

  it('publishes only the author’s own live cairns within bounds, idempotently', async () => {
    const { db, sqlite } = makeDb();
    seed(sqlite);
    const ok = await publishTrace(
      db,
      RING,
      input('trace-0001', ['cairn-a1', 'cairn-a2', 'cairn-a3']),
      opts,
    );
    expect(ok).toMatchObject({ ok: true, duplicate: false });
    if (!ok.ok) throw new Error('publish failed');
    expect(ok.trace).toMatchObject({
      rs: 3,
      ru: 0,
      mine: true,
      missingMarkers: 0,
      authorKind: 'human',
    });
    expect(ok.trace.markers.map((m) => m.entityId)).toEqual(['cairn-a1', 'cairn-a2', 'cairn-a3']);
    expect(ok.trace.expiresAt).toBe(NOW + TRACE_RETENTION_MS);
    expect(ok.trace.lengthM).toBeGreaterThan(700); // 512 m of markers + 256 m to the objective
    // A retry after a dropped connection replays the same id: no second trace.
    const replay = await publishTrace(
      db,
      RING,
      input('trace-0001', ['cairn-a1', 'cairn-a2', 'cairn-a3']),
      opts,
    );
    expect(replay).toMatchObject({ ok: true, duplicate: true });
    // The same content under a new id is deduplicated too.
    const dup = await publishTrace(
      db,
      RING,
      input('trace-0002', ['cairn-a1', 'cairn-a2', 'cairn-a3']),
      opts,
    );
    expect(dup).toMatchObject({ ok: true, duplicate: true, trace: { traceId: 'trace-0001' } });
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM shared_traces').get()).toEqual({ n: 1 });
    // Someone else's cairn, a missing cairn, a leg that is too long, a stolen id.
    expect(
      await publishTrace(db, RING, input('trace-0003', ['cairn-a1', 'cairn-b1']), opts),
    ).toMatchObject({
      ok: false,
      status: 403,
      code: 'not_author',
    });
    expect(
      await publishTrace(db, RING, input('trace-0004', ['cairn-a1', 'nope']), opts),
    ).toMatchObject({
      status: 404,
      code: 'marker_missing',
    });
    placeCairn(sqlite, 'cairn-far', A, 200, 0);
    expect(
      await publishTrace(db, RING, input('trace-0005', ['cairn-a1', 'cairn-far']), opts),
    ).toMatchObject({
      status: 400,
    });
    expect(
      await publishTrace(db, RING, input('trace-0006', ['cairn-a1', 'cairn-a2'], 300), opts),
    ).toMatchObject({
      status: 400,
    });
    expect(
      await publishTrace(db, RING, input('trace-0001', ['cairn-a1', 'cairn-a2'], 112, B), opts),
    ).toMatchObject({ status: 409, code: 'conflict' });
  });

  it('caps active traces per author', async () => {
    const { db, sqlite } = makeDb();
    seed(sqlite);
    for (let i = 0; i < TRACE_AUTHOR_ACTIVE_CAP; i++) {
      placeCairn(sqlite, `cap-${i}`, A, 100 + i, 100);
      const r = await publishTrace(
        db,
        RING,
        input(`trace-cap-${i}`, ['cairn-a1', `cap-${i}`]),
        opts,
      );
      expect(r.ok).toBe(true);
    }
    expect(
      await publishTrace(db, RING, input('trace-cap-x', ['cairn-a2', 'cairn-a3']), opts),
    ).toMatchObject({
      status: 409,
      code: 'author_cap',
    });
  });

  it('counts a report that overtakes another just before its trace update', async () => {
    let overtake = false;
    const { db, sqlite } = makeDb(async (sql) => {
      if (!overtake || !/UPDATE shared_traces SET/i.test(sql)) return;
      overtake = false;
      await reportTrace(db, RING, 'trace-0001', 'p_cccccccccccccccccccccccccccccccc', 'spam', NOW, {
        networkHash: 'network2',
      });
    });
    seed(sqlite);
    await publishTrace(db, RING, input('trace-0001', ['cairn-a1', 'cairn-a2']), opts);
    await reportTrace(db, RING, 'trace-0001', B, 'spam', NOW, { networkHash: 'network1' });
    overtake = true;
    const result = await reportTrace(
      db,
      RING,
      'trace-0001',
      'p_dddddddddddddddddddddddddddddddd',
      'spam',
      NOW,
      {
        networkHash: 'network3',
      },
    );
    expect(sqlite.prepare('SELECT report_count, hidden, rev FROM shared_traces').get()).toEqual({
      report_count: 3,
      hidden: 1,
      rev: 2, // Only the request that hid the trace advances the publication revision.
    });
    expect(result).toMatchObject({ hiddenGlobally: true });
  });

  it('serves a moderation-filtered snapshot: removal, reports, cairn moderation, expiry, rings', async () => {
    const { db, sqlite } = makeDb();
    seed(sqlite);
    await publishTrace(db, RING, input('trace-0001', ['cairn-a1', 'cairn-a2', 'cairn-a3']), opts);
    const read = (viewerId: string | null, now = NOW, ring = RING) =>
      queryRegionTraces(db, ring, 3, 0, { viewerId, now, circumferenceM: C });
    const forB = await read(B);
    expect(forB).toHaveLength(1);
    expect(forB[0]).toMatchObject({ mine: false, traceId: 'trace-0001' });
    expect(JSON.stringify(forB)).not.toContain(A); // the author id is never sent
    // Another ring and an anonymous reader.
    expect(await read(B, NOW, 'cold-meridian')).toEqual([]);
    expect(await read(null)).toHaveLength(1);
    // The author removes a cairn: the trace degrades, it does not dead-end.
    removeCairn(sqlite, 'cairn-a2', A);
    const degraded = await read(B);
    expect(degraded[0]?.markers.map((m) => m.entityId)).toEqual(['cairn-a1', 'cairn-a3']);
    expect(degraded[0]?.missingMarkers).toBe(1);
    // A moderator hides the author's cairns: nothing left to follow, so the trace is left out.
    sqlite.prepare('UPDATE world_ops SET hidden = 1 WHERE author_id = ?').run(A);
    expect(await read(B)).toEqual([]);
    sqlite.prepare('UPDATE world_ops SET hidden = 0 WHERE author_id = ?').run(A);
    // Three identities sharing a network only hide the trace for themselves.
    const report = (id: string, networkHash: string) =>
      reportTrace(db, RING, 'trace-0001', id, 'spam', NOW, { networkHash });
    const r1 = await report(B, 'network1');
    expect(r1).toMatchObject({ ok: true, reported: true, hiddenGlobally: false });
    expect(await read(B)).toEqual([]);
    expect(await read('p_cccccccccccccccccccccccccccccccc')).toHaveLength(1);
    expect(await report(B, 'network2')).toMatchObject({
      duplicate: true,
    });
    for (const id of ['p_cccccccccccccccccccccccccccccccc', 'p_dddddddddddddddddddddddddddddddd']) {
      expect(await report(id, 'network1')).toMatchObject({ hiddenGlobally: false });
      expect(await read(id)).toEqual([]);
    }
    expect(await read(null)).toHaveLength(1);
    expect(await report('p_eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', 'network3')).toMatchObject({
      hiddenGlobally: false,
    });
    expect(await report('p_ffffffffffffffffffffffffffffffff', 'network2')).toMatchObject({
      hiddenGlobally: true,
    });
    expect(await read(null)).toEqual([]);
    // Expiry and author removal.
    const { db: db2, sqlite: s2 } = makeDb();
    seed(s2);
    await publishTrace(db2, RING, input('trace-0009', ['cairn-a1', 'cairn-a2']), opts);
    const later = (now: number) =>
      queryRegionTraces(db2, RING, 3, 0, { viewerId: B, now, circumferenceM: C });
    expect(await later(NOW + TRACE_RETENTION_MS + 1)).toEqual([]);
    expect(await removeTrace(db2, RING, 'trace-0009', B)).toMatchObject({
      status: 403,
      code: 'not_author',
    });
    expect(await removeTrace(db2, RING, 'trace-0009', A)).toEqual({ ok: true, removed: true });
    expect(await removeTrace(db2, RING, 'trace-0009', A)).toEqual({ ok: true, removed: false });
    expect(await later(NOW)).toEqual([]);
  });

  it('routes requests and fails closed on the rate limit', async () => {
    const { db } = makeDb();
    const env = { ENV: 'dev', OBS_DB: db } as unknown as Env;
    expect(isSharedTracesPath('/_/w/amber-hollow/traces')).toBe(true);
    expect(isSharedTracesPath('/_/w/amber-hollow/traces/3/0')).toBe(true);
    expect(isSharedTracesPath('/_/w/amber-hollow/echo-stones')).toBe(false);
    const get = await handleSharedTraces(
      new Request('http://localhost/_/w/amber-hollow/traces/3/0'),
      env,
      {
        circumferenceM: C,
      },
    );
    expect(get.status).toBe(200);
    expect(get.headers.get('cache-control')).toBe('no-store');
    expect(await get.json()).toMatchObject({ ringKey: 'amber-hollow', rs: 3, ru: 0, traces: [] });
    const bad = await handleSharedTraces(
      new Request('http://localhost/_/w/amber-hollow/traces/x/0'),
      env,
    );
    expect(bad.status).toBe(400);
    const put = await handleSharedTraces(
      new Request('http://localhost/_/w/amber-hollow/traces', { method: 'PUT' }),
      env,
    );
    expect(put.status).toBe(405);
    // One write per hour from this IP: the second request is refused before its body is read.
    const limiterOpts = {
      writeLimiter: new HourlyQuotaLimiter(1, 1),
      writeIpLimiter: new HourlyQuotaLimiter(1, 1),
      now: () => NOW,
    };
    const post = () =>
      handleSharedTraces(
        new Request('http://localhost/_/w/amber-hollow/traces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.7' },
          body: '{}',
        }),
        env,
        limiterOpts,
      );
    const first = await post();
    const second = await post();
    expect(first.status).toBe(400); // allowed through, then rejected as invalid input
    expect(second.status).toBe(429);
    expect(await second.json()).toMatchObject({ ok: false, code: 'rate_limited' });
  });

  it('mirrors trace reports into player_reports, backfills existing reports, and bumps rev on moderation hide', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(migration('2026-12-09-shared-world.sql'));
    sqlite.exec(migration('2026-12-13-player-reports.sql'));
    sqlite.exec(migration('2026-12-14-shared-traces.sql'));
    sqlite
      .prepare(
        `INSERT INTO shared_trace_reports (ring_key, trace_id, reporter_id, reason, created_at)
         VALUES ('amber-hollow', 'trace-legacy-1', ?, 'spam', 500)`,
      )
      .run(B);
    // Applying the rebuild migration preserves legacy rows cleanly and backfills shared_trace_reports.
    sqlite.exec(migration('2026-12-14-trace-moderation.sql'));
    const backfilled = sqlite
      .prepare(
        'SELECT target_kind, ring_key, target_id, reporter_id, reason, status FROM player_reports',
      )
      .all();
    expect(backfilled).toEqual([
      {
        target_kind: 'trace',
        ring_key: 'amber-hollow',
        target_id: 'trace-legacy-1',
        reporter_id: B,
        reason: 'spam',
        status: 'open',
      },
    ]);

    const { db, sqlite: s2 } = makeDb();
    for (const [id, ts0, u] of [
      ['cairn-m1', 100, 0],
      ['cairn-m2', 104, 0],
    ] as const) {
      placeCairn(s2, id, A, ts0, u);
    }
    await publishTrace(
      db,
      RING,
      {
        traceId: 'trace-mod-01',
        markers: ['cairn-m1', 'cairn-m2'],
        objective: { kind: 'overlook', pos: { ts0: 108, s: 0, u: 0, h: 10 } },
        authorId: A,
        authorKind: 'human',
      },
      { circumferenceM: C, now: NOW },
    );
    await reportTrace(db, RING, 'trace-mod-01', B, 'griefing', NOW + 10);
    const queued = s2
      .prepare('SELECT target_kind, target_id, reporter_id, reason FROM player_reports')
      .all();
    expect(queued).toEqual([
      { target_kind: 'trace', target_id: 'trace-mod-01', reporter_id: B, reason: 'griefing' },
    ]);

    const revBefore = (
      s2.prepare('SELECT rev FROM shared_traces WHERE trace_id = ?').get('trace-mod-01') as {
        rev: number;
      }
    ).rev;
    expect(await hideTraceByModeration(db, RING, 'trace-mod-01')).toEqual({ hiddenCount: 1 });
    expect(await hideTraceByModeration(db, RING, 'trace-mod-01')).toEqual({ hiddenCount: 0 });
    const rowAfter = s2
      .prepare('SELECT hidden, rev FROM shared_traces WHERE trace_id = ?')
      .get('trace-mod-01') as { hidden: number; rev: number };
    expect(rowAfter.hidden).toBe(1);
    expect(rowAfter.rev).toBeGreaterThan(revBefore);

    // Roll back another trace by author A.
    await publishTrace(
      db,
      RING,
      {
        traceId: 'trace-mod-02',
        markers: ['cairn-m1', 'cairn-m2'],
        objective: { kind: 'landmark', pos: { ts0: 109, s: 0, u: 0, h: 10 } },
        authorId: A,
        authorKind: 'human',
      },
      { circumferenceM: C, now: NOW + 20 },
    );
    expect(await hideTracesByAuthor(db, A)).toEqual({ hiddenCount: 1 });
    const hidden2 = s2
      .prepare('SELECT hidden, rev FROM shared_traces WHERE trace_id = ?')
      .get('trace-mod-02') as { hidden: number; rev: number };
    expect(hidden2.hidden).toBe(1);
    expect(hidden2.rev).toBeGreaterThan(rowAfter.rev);
  });
});
