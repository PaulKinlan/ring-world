// POST /_/report (task launch-player-reports, #5898).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Env } from '../env.ts';
import { testSession } from '../identity/fixtures.ts';
import { HourlyQuotaLimiter } from '../lib/rate-limit.ts';
import {
  createReportsD1,
  insertBuildOp,
  insertTrace,
  type ReportsTestD1,
} from './player-reports.test-d1.ts';
import {
  checkPlayerReportInput,
  cleanReportNote,
  handlePlayerReport,
  PLAYER_REPORT_NOTE_MAX,
  type PlayerReportHandlerOptions,
} from './player-reports.ts';
import { handleSharedTraces } from './shared-traces.ts';

let d1: ReportsTestD1;
let env: Env;

beforeEach(() => {
  d1 = createReportsD1();
  env = { ENV: 'dev', OBS_DB: d1.db } as unknown as Env;
  insertBuildOp(d1, { entityId: 'wall-a', authorId: 'p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
});
afterEach(() => d1.close());

function post(
  body: unknown,
  headers: Record<string, string> = {},
  opts: PlayerReportHandlerOptions = {},
) {
  return handlePlayerReport(
    new Request('https://arcward.app/_/report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    env,
    opts,
  );
}

const build = { kind: 'build', ringKey: 'amber-hollow', targetId: 'wall-a', reason: 'offensive' };

describe('checkPlayerReportInput', () => {
  it('accepts the fixed reasons and kinds and caps the note', () => {
    expect(checkPlayerReportInput(build)).toMatchObject({ ok: true });
    expect(checkPlayerReportInput({ ...build, reason: 'boring' }).ok).toBe(false);
    expect(checkPlayerReportInput({ ...build, kind: 'chat' }).ok).toBe(false);
    expect(checkPlayerReportInput({ ...build, ringKey: '../x' }).ok).toBe(false);
    expect(checkPlayerReportInput({ ...build, targetId: '<script>' }).ok).toBe(false);
    expect(checkPlayerReportInput({ ...build, note: 7 }).ok).toBe(false);
    expect(
      checkPlayerReportInput({ ...build, note: 'x'.repeat(PLAYER_REPORT_NOTE_MAX + 1) }).ok,
    ).toBe(false);
    expect(checkPlayerReportInput([build]).ok).toBe(false);
    // A name report names a ring name, so it must be a valid ring key.
    expect(checkPlayerReportInput({ ...build, kind: 'name', targetId: 'Rude Name' }).ok).toBe(
      false,
    );
    expect(checkPlayerReportInput({ ...build, kind: 'name', targetId: 'rude-name' }).ok).toBe(true);
  });

  it('keeps notes as plain single-line text', () => {
    expect(cleanReportNote('  a\n\tb\u0000c  ')).toBe('a b c');
    expect(cleanReportNote(undefined)).toBe('');
  });
});

describe('POST /_/report', () => {
  it('stores the verified reporter and ignores any author or reporter in the body', async () => {
    const s = await testSession(env);
    const res = await post(
      { ...build, note: 'spells a slur', authorId: 'p_forged', reporterId: 'p_forged' },
      s.human,
    );
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toMatchObject({ ok: true, duplicate: false });
    const rows = d1.rows<{ reporter_id: string; note: string; status: string }>(
      'SELECT reporter_id, note, status FROM player_reports',
    );
    expect(rows).toEqual([{ reporter_id: s.playerId, note: 'spells a slur', status: 'open' }]);
  });

  it('mints an anonymous identity for a first-time reporter instead of trusting the body', async () => {
    const res = await post({ ...build, reporterId: 'p_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' });
    expect(res.status).toBe(201);
    const cookie = res.headers.get('Set-Cookie') ?? '';
    expect(cookie.startsWith('arcward_id=')).toBe(true);
    const [row] = d1.rows<{ reporter_id: string }>('SELECT reporter_id FROM player_reports');
    expect(row?.reporter_id).not.toBe('p_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb');
    expect(cookie).toContain(`arcward_id=${row?.reporter_id}.`);
  });

  it('rejects a forged identity cookie', async () => {
    const res = await post(build, { Cookie: 'arcward_id=p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.00' });
    expect(res.status).toBe(401);
    expect(d1.rows('SELECT * FROM player_reports')).toEqual([]);
  });

  it('dedupes the same reporter and target without spending quota', async () => {
    const s = await testSession(env);
    const limiter = new HourlyQuotaLimiter(2, 1);
    const first = await post(build, s.human, { limiter });
    const second = await post({ ...build, reason: 'spam' }, s.human, { limiter });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    const a = (await first.json()) as { reportId: number };
    expect(await second.json()).toMatchObject({ ok: true, duplicate: true, reportId: a.reportId });
    expect(d1.rows('SELECT * FROM player_reports')).toHaveLength(1);
    // The duplicate cost nothing: a second, different report is still allowed.
    const name = await post(
      { kind: 'name', ringKey: 'amber-hollow', targetId: 'amber-hollow', reason: 'offensive' },
      s.human,
      { limiter },
    );
    expect(name.status).toBe(201);
  });

  it('counts distinct reporters separately', async () => {
    const a = await testSession(env);
    const b = await testSession(env);
    expect((await post(build, a.human)).status).toBe(201);
    expect((await post(build, b.human)).status).toBe(201);
    expect(d1.rows('SELECT * FROM player_reports')).toHaveLength(2);
  });

  it('rate limits each reporter, and each IP across rotated identities', async () => {
    const s = await testSession(env);
    const limiter = new HourlyQuotaLimiter(1, 1);
    insertBuildOp(d1, { entityId: 'wall-b', authorId: 'p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    expect((await post(build, s.human, { limiter })).status).toBe(201);
    const limited = await post({ ...build, targetId: 'wall-b' }, s.human, { limiter });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: 'rate_limited' });
    expect(d1.rows('SELECT * FROM player_reports')).toHaveLength(1);

    const ipLimiter = new HourlyQuotaLimiter(1, 1);
    const ip = { 'CF-Connecting-IP': '198.51.100.7' };
    const x = await testSession(env);
    const y = await testSession(env);
    expect(
      (await post({ ...build, targetId: 'wall-b' }, { ...x.human, ...ip }, { ipLimiter })).status,
    ).toBe(201);
    expect(
      (await post({ ...build, targetId: 'wall-b' }, { ...y.human, ...ip }, { ipLimiter })).status,
    ).toBe(429);
  });

  it('answers 404 for a thing that does not exist and accepts any name', async () => {
    const s = await testSession(env);
    expect((await post({ ...build, targetId: 'no-such-wall' }, s.human)).status).toBe(404);
    expect(
      (await post({ ...build, kind: 'echo-stone', targetId: 'stone-1' }, s.human)).status,
    ).toBe(404);
    expect(
      (
        await post(
          { kind: 'name', ringKey: 'some-ring', targetId: 'some-ring', reason: 'other' },
          s.human,
        )
      ).status,
    ).toBe(201);
  });

  it('refuses other methods, content types, bad JSON and large bodies', async () => {
    const get = await handlePlayerReport(new Request('https://arcward.app/_/report'), env);
    expect(get.status).toBe(405);
    const s = await testSession(env);
    expect((await post(build, { ...s.human, 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await post('{nope', s.human)).status).toBe(400);
    expect((await post({ ...build, note: 'x'.repeat(4000) }, s.human)).status).toBe(413);
    expect((await post({ ...build, reason: 'meh' }, s.human)).status).toBe(400);
  });

  it('refuses a cross-site POST', async () => {
    const res = await post(build, { Origin: 'https://evil.example' });
    expect(res.status).toBe(403);
  });

  it("accepts kind: 'trace', keeps shared_trace_reports in sync, and deduplicates across endpoints", async () => {
    insertTrace(d1, { traceId: 'trace-rep-01', authorId: 'p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' });
    insertTrace(d1, {
      traceId: 'trace-removed',
      authorId: 'p_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      removed: 1,
    });
    expect(checkPlayerReportInput({ ...build, kind: 'trace', targetId: 'bad!' }).ok).toBe(false);
    expect(checkPlayerReportInput({ ...build, kind: 'trace', targetId: 'trace-rep-01' }).ok).toBe(
      true,
    );

    const r1 = await testSession(env);
    const r2 = await testSession(env);
    const r3 = await testSession(env);
    expect(
      (await post({ ...build, kind: 'trace', targetId: 'trace-missing' }, r1.human)).status,
    ).toBe(404);
    expect(
      (await post({ ...build, kind: 'trace', targetId: 'trace-removed' }, r1.human)).status,
    ).toBe(404);

    // Reporter 1 reports via POST /_/report -> stored in both player_reports and shared_trace_reports.
    const first = await post(
      { ...build, kind: 'trace', targetId: 'trace-rep-01', reason: 'griefing', note: 'bad route' },
      { ...r1.human, 'CF-Connecting-IP': '192.0.2.1' },
    );
    expect(first.status).toBe(201);
    expect(d1.rows('SELECT target_kind, target_id, note FROM player_reports')).toEqual([
      { target_kind: 'trace', target_id: 'trace-rep-01', note: 'bad route' },
    ]);
    expect(d1.rows('SELECT trace_id, reporter_id FROM shared_trace_reports')).toEqual([
      { trace_id: 'trace-rep-01', reporter_id: r1.playerId },
    ]);

    // Same reporter reporting via the trace endpoint is treated as a duplicate with no extra count.
    const traceEndpointRepeat = await handleSharedTraces(
      new Request('https://arcward.app/_/w/amber-hollow/traces/trace-rep-01/report', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...r1.human },
        body: JSON.stringify({ reason: 'spam' }),
      }),
      env,
    );
    expect(traceEndpointRepeat.status).toBe(200);
    expect(await traceEndpointRepeat.json()).toMatchObject({
      ok: true,
      duplicate: true,
      hiddenGlobally: false,
    });

    // Same /24 across both routes: three identities, only one network.
    const target = { ...build, kind: 'trace', targetId: 'trace-rep-01' };
    expect((await post(target, { ...r2.human, 'CF-Connecting-IP': '192.0.2.2' })).status).toBe(201);
    const direct = (ip: string) =>
      handleSharedTraces(
        new Request('https://arcward.app/_/w/amber-hollow/traces/trace-rep-01/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
          body: JSON.stringify({ reason: 'spam' }),
        }),
        env,
      );
    expect(await (await direct('192.0.2.3')).json()).toMatchObject({
      reported: true,
      hiddenGlobally: false,
    });
    expect((await post(target, { ...r3.human, 'CF-Connecting-IP': '2001:db8:1::1' })).status).toBe(
      201,
    );
    expect(await (await direct('2001:0db8:0001:ffff::2')).json()).toMatchObject({
      reported: true,
      hiddenGlobally: false,
    });
    expect(await (await direct('2001:db8:2::1')).json()).toMatchObject({
      reported: true,
      hiddenGlobally: true,
    });
    expect(
      d1.rows<{ hidden: number; report_count: number; rev: number }>(
        'SELECT hidden, report_count, rev FROM shared_traces WHERE trace_id = ?',
        'trace-rep-01',
      ),
    ).toEqual([{ hidden: 1, report_count: 6, rev: 2 }]);
  });
});
