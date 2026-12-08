// The admin dashboard and API in the real Worker (task admin-dashboard): open in dev,
// absent in production without a valid Access token.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { batch, crash, deprecation } from './test/samples.ts';
import { startTestWorker, type TestWorker } from './test/worker.ts';

let dev: TestWorker;
let prod: TestWorker;
beforeAll(async () => {
  [dev, prod] = await Promise.all([startTestWorker(), startTestWorker({ ENV: 'prod' })]);
  const post = (path: string, body: unknown, type = 'application/json') =>
    dev.fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': type },
      body: JSON.stringify(body),
    });
  await post(
    '/_/obs',
    batch(
      [
        { k: 'event', n: 'boot', th: 'main', t: 1000 },
        { k: 'event', n: 'loaf', th: 'main', t: 2000, d: { ms: 80, start: 1900 } },
        { k: 'span', n: 'frame', th: 'render', t0: 1500, d: 40 },
        { k: 'span', n: 'gen.tile', th: 'gen0', t0: 1910, d: 30 },
        {
          k: 'hist',
          n: 'frame',
          th: 'render',
          t: 3000,
          count: 300,
          p50: 9,
          p95: 21,
          p99: 30,
          max: 44,
        },
        { k: 'count', n: 'chunks', th: 'gen0', t: 3000, v: 12 },
        {
          k: 'error',
          t: 2500,
          msg: 'boom',
          stack: 'Error: boom\n    at f (http://x/a.js:1:1)',
          th: 'sim',
        },
      ],
      'sess-a',
    ),
  );
  await post('/_/obs', batch([{ k: 'event', n: 'boot', th: 'main', t: 1 }], 'sess-b'));
  await post('/_/reports', [crash, deprecation], 'application/reports+json');
});
afterAll(async () => {
  await Promise.all([dev?.dispose(), prod?.dispose()]);
});

const get = async (w: TestWorker, path: string, init?: RequestInit) => {
  const res = await w.fetch(path, init);
  const text = await res.text();
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {}
  // biome-ignore lint/suspicious/noExplicitAny: test reads loosely shaped JSON
  return { res, body: body as Record<string, any> };
};

describe('dev', () => {
  it('serves the page, not the game', async () => {
    const { res, body } = await get(dev, '/admin');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/html');
    expect(res.headers.get('x-robots-tag')).toBe('noindex');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('cross-origin-opener-policy')).toBeTruthy();
    expect(body).toContain('Arcward');
  });

  it('describes the API', async () => {
    const { body } = await get(dev, '/admin/api');
    expect(Object.keys(body.endpoints)).toContain('/admin/api/errors');
  });

  it('lists errors, reports, events, spans, perf and counts', async () => {
    expect((await get(dev, '/admin/api/errors')).body.rows).toMatchObject([
      { message: 'boom', count: 1, session: 'sess-a' },
    ]);
    const reports = (await get(dev, '/admin/api/reports?type=crash')).body;
    expect(reports.rows).toHaveLength(1);
    expect(reports.rows[0].body.reason).toBe('unresponsive');
    const events = (await get(dev, '/admin/api/events?session=sess-a&name=lo*')).body;
    expect(events.rows).toMatchObject([{ name: 'loaf', data: { ms: 80 } }]);
    expect((await get(dev, '/admin/api/spans?min_dur=35')).body.rows).toMatchObject([
      { name: 'frame' },
    ]);
    expect((await get(dev, '/admin/api/perf')).body.rows).toMatchObject([{ p95: 21 }]);
    expect((await get(dev, '/admin/api/counts')).body.rows).toMatchObject([{ value: 12 }]);
  });

  it('pages through rows that share a receive time without skipping any', async () => {
    // sess-a's two events were stored in one batch, with one received_at.
    const seen: string[] = [];
    let before = '';
    for (let i = 0; i < 5; i++) {
      const page = (await get(dev, `/admin/api/events?session=sess-a&limit=1${before}`)).body;
      seen.push(...page.rows.map((r: { name: string }) => r.name));
      if (!page.next) break;
      before = `&before=${encodeURIComponent(page.next.before)}`;
    }
    expect(seen.sort()).toEqual(['boot', 'loaf']);
  });

  it('pages one session in full', async () => {
    const first = (await get(dev, '/admin/api/sessions/sess-a?limit=1')).body;
    expect(first.truncated).toEqual(['events', 'spans']);
    expect(first.events).toHaveLength(1);
    const second = (
      await get(dev, `/admin/api/sessions/sess-a?limit=1&offset=${first.next.offset}`)
    ).body;
    expect(second.events).toHaveLength(1);
    expect(second.events[0].id).not.toBe(first.events[0].id);
    expect(second.next).toBeNull();
  });

  it('summarises frames and slow frames like pnpm logs', async () => {
    expect((await get(dev, '/admin/api/frames')).body.rows).toMatchObject([
      { name: 'frame', overBudget: 1 },
    ]);
    const slow = (await get(dev, '/admin/api/slow')).body;
    expect(slow.frames.map((f: { kind: string }) => f.kind).sort()).toEqual(['loaf', 'span']);
    const loaf = slow.frames.find((f: { kind: string }) => f.kind === 'loaf');
    expect(loaf.spans.map((s: { name: string }) => s.name)).toContain('gen.tile');
    expect(slow.hists).toMatchObject([{ p95: 21 }]);
  });

  it('lists sessions and one session in full', async () => {
    const s = (await get(dev, '/admin/api/sessions')).body;
    expect(s.rows.map((r: { session: string }) => r.session).sort()).toEqual(['sess-a', 'sess-b']);
    expect(s.rows.find((r: { session: string }) => r.session === 'sess-a')).toMatchObject({
      errors: 1,
      events: 2,
    });
    const one = (await get(dev, '/admin/api/sessions/sess-a')).body;
    expect(one.events).toHaveLength(2);
    expect(one.errors).toHaveLength(1);
    expect(one.spans).toHaveLength(2);
  });

  it('summarises the window', async () => {
    const { body } = await get(dev, '/admin/api/summary?since=1h');
    expect(body.totals).toMatchObject({ errors: 1, reports: 2, events: 3, sessions: 2 });
    expect((await get(dev, '/admin/api/summary?since=all')).body.since).toBe(0);
    expect(body.reportsByType.map((r: { type: string }) => r.type).sort()).toEqual([
      'crash',
      'deprecation',
    ]);
  });

  it('rejects bad input', async () => {
    expect((await get(dev, '/admin/api/errors?since=yesterday')).res.status).toBe(400);
    expect((await get(dev, `/admin/api/errors?since=${'9'.repeat(400)}s`)).res.status).toBe(400);
    expect((await get(dev, '/admin/api/errors?before=1700000000000,')).res.status).toBe(400);
    expect((await get(dev, '/admin/api/sessions/sess-a?offset=1e30')).res.status).toBe(400);
    expect((await get(dev, '/admin/api/errors?db=other')).res.status).toBe(400);
    expect((await get(dev, '/admin/api/errors?db=preview')).res.status).toBe(400);
    expect((await get(dev, '/admin/api/sessions/%E0%A4%A')).res.status).toBe(400);
    expect((await get(dev, '/admin/api/nope')).res.status).toBe(404);
    expect((await get(dev, '/admin/api/errors', { method: 'POST' })).res.status).toBe(405);
  });

  it('honours session detail limit up to 2000 (#504)', async () => {
    const { res, body } = await get(dev, '/admin/api/sessions/sess-a?limit=1500');
    expect(res.status).toBe(200);
    expect(body.limit).toBe(1500);
    const capped = await get(dev, '/admin/api/sessions/sess-a?limit=5000');
    expect(capped.res.status).toBe(200);
    expect(capped.body.limit).toBe(2000);
  });
});

describe('prod without Access', () => {
  it.each(['/admin', '/admin/', '/admin/api', '/admin/api/errors'])(
    '%s is absent',
    async (path) => {
      const { res, body } = await get(prod, path);
      expect(res.status).toBe(404);
      expect(JSON.stringify(body)).not.toContain('boom');
    },
  );

  it('ignores a forged token', async () => {
    const forged = 'eyJhbGciOiJSUzI1NiIsImtpZCI6IngifQ.eyJhdWQiOiJ4In0.c2ln';
    const { res } = await get(prod, '/admin/api/errors', {
      headers: { 'Cf-Access-Jwt-Assertion': forged },
    });
    expect(res.status).toBe(404);
  });

  it('still serves the game around it', async () => {
    const res = await prod.fetch('/administrator');
    await res.arrayBuffer();
    expect(res.status).toBe(200);
  });
});
