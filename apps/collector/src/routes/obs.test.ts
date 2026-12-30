import { describe, expect, it, vi } from 'vitest';
import type { Env } from '../env.ts';
import { batch } from '../test/samples.ts';
import {
  analyticsIndex,
  D1_SPAN_SESSION_SAMPLE_RATE,
  gpuClass,
  handleObs,
  insertStatement,
  isAutomatedOrSoftwareGpuBatch,
  isSampledD1SpanSession,
  MAX_D1_SPANS_PER_BATCH,
  planBatch,
  ringClass,
  SLOW_SPAN_D1_MS,
} from './obs.ts';

const records = batch([
  { k: 'span', n: 'frame', th: 'render', t0: 1, d: 2 },
  { k: 'hist', n: 'frame', th: 'render', t: 1, count: 300, p50: 8, p95: 12, p99: 20, max: 31 },
  { k: 'count', n: 'chunks', th: 'gen0', t: 1, v: 5 },
  { k: 'event', n: 'boot', th: 'main', t: 1 },
  { k: 'error', th: 'sim', t: 1, msg: 'boom for me@example.com' },
]);

describe('planBatch', () => {
  it('stores everything in D1 in dev and preview', async () => {
    for (const env of ['dev', 'preview'] as const) {
      const plan = await planBatch(records, env, 1000);
      expect(plan.analytics).toEqual([]);
      expect(plan.rows.map((r) => r.table)).toEqual([
        'spans',
        'hists',
        'counts',
        'events',
        'errors',
      ]);
    }
  });

  it('sends hist, count, and span to Analytics Engine in prod and skips fast un-sampled spans in D1 (#6165)', async () => {
    let unsampledSession = 'unsampled-0';
    for (let i = 0; i < 100; i++) {
      if (!isSampledD1SpanSession(`unsampled-${i}`)) {
        unsampledSession = `unsampled-${i}`;
        break;
      }
    }
    const prodBatch = { ...records, ctx: { ...records.ctx, session: unsampledSession } };
    const plan = await planBatch(prodBatch, 'prod', 1000, undefined, {
      userAgent: 'Linux; Android 15',
    });
    expect(plan.rows.map((r) => r.table)).toEqual(['events', 'errors']);
    expect(plan.analytics).toEqual([
      {
        blobs: ['hist', 'frame', 'render', 'b1', 'apple', '', 'high', 'Android'],
        doubles: [8, 12, 20, 31, 300],
        indexes: ['frame'],
      },
      { blobs: ['count', 'chunks', 'gen0', 'b1', 'apple', ''], doubles: [5], indexes: ['chunks'] },
      {
        blobs: ['span', 'frame', 'render', 'b1', 'apple', ''],
        doubles: [2, 1],
        indexes: ['frame'],
      },
    ]);
  });

  it('recognizes software without raw adapter identity or a fallback-adapter event', () => {
    for (const n of ['gpu', 'perf.device']) {
      const b = batch(
        [{ k: 'event', n, th: 'render', t: 1, d: { vendor: 'unknown', isSoftware: true } }],
        'software',
      );
      b.ctx.gpu = 'unknown';
      expect(isAutomatedOrSoftwareGpuBatch(b)).toBe(true);
    }
    const b = batch(
      [
        {
          k: 'event',
          n: 'perf.device',
          th: 'main',
          t: 1,
          d: { vendor: 'unknown', isSoftware: false },
        },
      ],
      'real',
    );
    b.ctx.gpu = 'unknown';
    expect(isAutomatedOrSoftwareGpuBatch(b)).toBe(false);
    b.ctx.gpu = 'software';
    expect(isAutomatedOrSoftwareGpuBatch(b)).toBe(true);
  });

  it('drops D1 spans for automated/webdriver/software-GPU sessions while keeping AE, events, and errors (#6165)', async () => {
    let sampledSession = '';
    for (let i = 0; i < 500; i++) {
      if (isSampledD1SpanSession(`auto-${i}`)) {
        sampledSession = `auto-${i}`;
        break;
      }
    }
    expect(sampledSession).not.toBe('');

    const swGpuBatch = batch(
      [
        { k: 'span', n: 'frame', th: 'render', t0: 10, d: 42 },
        { k: 'event', n: 'boot', th: 'main', t: 10 },
        { k: 'error', th: 'main', t: 11, msg: 'boom' },
      ],
      sampledSession,
    );
    swGpuBatch.ctx.gpu = 'Google SwiftShader';
    expect(isAutomatedOrSoftwareGpuBatch(swGpuBatch)).toBe(true);
    const swPlan = await planBatch(swGpuBatch, 'prod', 1000);
    expect(swPlan.rows.map((r) => r.table)).toEqual(['events', 'errors']);
    expect(swPlan.analytics.map((p) => p.blobs[0])).toEqual(['span']);

    // Persistent automatedSessions memory: initial obs.start automated=true suppresses follow-up batch D1 spans.
    const aePoints: unknown[] = [];
    const insertedTables: string[] = [];
    const env = {
      ENV: 'prod',
      ISOLATION_MODE: 'enforce',
      OBS_DB: {
        prepare: vi.fn((sql: string) => ({
          bind: (..._args: unknown[]) => ({ sql }),
        })),
        batch: vi.fn(async (stmts: Array<{ sql: string }>) => {
          for (const s of stmts) insertedTables.push(s.sql);
          return [];
        }),
      } as unknown as D1Database,
      OBS_AE: {
        writeDataPoint: vi.fn((p: unknown) => aePoints.push(p)),
      } as unknown as AnalyticsEngineDataset,
    } as Env;

    const first = batch(
      [
        { k: 'event', n: 'obs.start', th: 'main', t: 1, d: { automated: true } },
        { k: 'span', n: 'frame', th: 'render', t0: 1, d: 35 },
      ],
      sampledSession,
    );
    await handleObs(
      new Request('https://arcward.app/_/obs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(first),
      }),
      env,
    );
    const followUp = batch(
      [{ k: 'span', n: 'frame', th: 'render', t0: 100, d: 45 }],
      sampledSession,
    );
    await handleObs(
      new Request('https://arcward.app/_/obs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(followUp),
      }),
      env,
    );
    expect(insertedTables.some((s) => s.includes('INSERT INTO spans'))).toBe(false);
    expect(insertedTables.some((s) => s.includes('INSERT INTO events'))).toBe(true);
    expect(aePoints).toHaveLength(2);
  });

  it('keeps slow spans, slow-frame child spans, and 1-in-20 sampled session spans in D1 while cutting >=85% across mixed traffic (#6165)', async () => {
    let unsampledSession = 'real-unsampled-0';
    let sampledSession = '';
    for (let i = 0; i < 500; i++) {
      const id = `real-mix-${i}`;
      if (!sampledSession && isSampledD1SpanSession(id)) sampledSession = id;
      if (unsampledSession === 'real-unsampled-0' && !isSampledD1SpanSession(id)) {
        unsampledSession = id;
      }
      if (sampledSession && unsampledSession !== 'real-unsampled-0') break;
    }

    // Slow frame window preserves fast child pass spans inside [t0, t0 + d] for /admin/api/slow,
    // while fast spans outside the slow window stay out of D1.
    const slowBatch = batch(
      [
        { k: 'span', n: 'frame', th: 'render', t0: 1000, d: 24 },
        { k: 'span', n: 'gpu.terrain', th: 'render', t0: 1002, d: 3.1 },
        { k: 'span', n: 'sim.tick', th: 'sim', t0: 2000, d: 0.4 },
        { k: 'span', n: 'gen.tile', th: 'gen0', t0: 2010, d: SLOW_SPAN_D1_MS },
      ],
      unsampledSession,
    );
    const slowPlan = await planBatch(slowBatch, 'prod', 5000);
    expect(
      slowPlan.rows
        .filter((r) => r.table === 'spans')
        .map((r) => r.values.name)
        .sort(),
    ).toEqual(['frame', 'gen.tile', 'gpu.terrain']);

    // Hist/count keep AE priority before spans, and D1 spans cap at MAX_D1_SPANS_PER_BATCH.
    const priorityBatch = batch(
      [
        ...Array.from({ length: 240 }, (_, i) => ({
          k: 'span' as const,
          n: `slow-${i}`,
          th: 'render' as const,
          t0: i * 50,
          d: SLOW_SPAN_D1_MS + 1,
        })),
        ...Array.from({ length: 40 }, (_, i) => ({
          k: 'count' as const,
          n: `c${i}`,
          th: 'main' as const,
          t: i,
          v: 1,
        })),
      ],
      sampledSession,
    );
    const priorityPlan = await planBatch(priorityBatch, 'prod', 6000);
    expect(priorityPlan.analytics).toHaveLength(250);
    expect(priorityPlan.analytics.filter((p) => p.blobs[0] === 'count')).toHaveLength(40);
    expect(priorityPlan.analytics.filter((p) => p.blobs[0] === 'span')).toHaveLength(210);
    expect(priorityPlan.rows.filter((r) => r.table === 'spans')).toHaveLength(
      MAX_D1_SPANS_PER_BATCH,
    );

    // Representative 100-session mixed workload (40 automated + 60 hardware players, 20 spans/session):
    // must reduce D1 `spans` rows written by >= 85% (4 billed rows per span -> huge D1 cost cut).
    expect(D1_SPAN_SESSION_SAMPLE_RATE).toBe(20);
    let totalSpans = 0;
    let writtenD1Spans = 0;
    for (let s = 0; s < 100; s++) {
      const automated = s < 40;
      const spans = Array.from({ length: 20 }, (_, i) => ({
        k: 'span' as const,
        n: i === 0 ? 'frame' : `pass.${i}`,
        th: 'render' as const,
        t0: i * 100,
        d: i === 0 && s % 25 === 0 ? 18 : 1.2,
      }));
      totalSpans += spans.length;
      const b = batch(
        automated
          ? [{ k: 'event', n: 'obs.start', th: 'main', t: 0, d: { automated: true } }, ...spans]
          : spans,
        `workload-sess-${s}`,
      );
      const p = await planBatch(b, 'prod', 7000);
      writtenD1Spans += p.rows.filter((r) => r.table === 'spans').length;
    }
    const reduction = 1 - writtenD1Spans / totalSpans;
    expect(reduction).toBeGreaterThanOrEqual(0.85);
  });

  it('scrubs error messages', async () => {
    const plan = await planBatch(records, 'dev', 1000);
    const err = plan.rows.find((r) => r.table === 'errors');
    expect(err?.values.message).toBe('boom for <email>');
  });
});

describe('planBatch privacy and limits', () => {
  it('preserves exact shareable world links while stripping secret query params on every row', async () => {
    const b = batch([
      { k: 'event', n: 'e', th: 'main', t: 1 },
      {
        k: 'error',
        th: 'main',
        t: 1,
        msg: 'm for me@example.com',
        stack: 'at f (https://h/r/amber-hollow?t=0.5&token=secret:1:2)',
      },
    ]);
    b.ctx.address = '/r/amber-hollow/tavu-mirel/1,2?t=0.5&class=great&token=secret';
    const plan = await planBatch(b, 'dev', 1);
    for (const row of plan.rows) {
      expect(row.values.address).toBe('/r/amber-hollow/tavu-mirel/1,2?t=0.5&class=great');
      expect(JSON.stringify(row.values)).not.toMatch(/secret|me@example\.com/);
    }
  });
  it('keeps event data valid JSON when it is too long', async () => {
    const plan = await planBatch(
      batch([{ k: 'event', n: 'e', th: 'main', t: 1, d: { s: 'x'.repeat(5000) } }]),
      'dev',
      1,
    );
    expect(JSON.parse(String(plan.rows[0]?.values.data_json))).toMatchObject({ truncated: true });
  });
  it('scrubs emails and secret query params inside event data_json (#504)', async () => {
    const plan = await planBatch(
      batch([
        {
          k: 'event',
          n: 'user.note',
          th: 'main',
          t: 1,
          d: {
            note: 'contact alice@example.com at https://arcward.app/r/amber-hollow?t=0.5&token=secret',
            url: 'https://arcward.app/r/amber-hollow?class=great&token=leak#frag',
            sourceFile: '/r/alice%40example.com/s3?token=secret',
            nested: [{ msg: 'bob@example.org', src: '/assets/app.js?key=hidden' }],
          },
        },
      ]),
      'dev',
      1,
    );
    const data = JSON.parse(String(plan.rows[0]?.values.data_json)) as Record<string, unknown>;
    expect(data.note).toBe('contact <email> at https://arcward.app/r/amber-hollow?t=0.5');
    expect(data.url).toBe('https://arcward.app/r/amber-hollow?class=great');
    expect(data.sourceFile).toBe('/r/<email>/s3?<query>');
    expect(data.nested).toEqual([{ msg: '<email>', src: '/assets/app.js?<query>' }]);
    expect(JSON.stringify(data)).not.toMatch(
      /alice(?:@|%40)example|bob@example|secret|leak|hidden|frag/,
    );
  });
  it('samples only one histogram per tokenless production batch without displacing AE points', async () => {
    const hist = {
      k: 'hist',
      th: 'render',
      t: 1,
      count: 60,
      p50: 2,
      p95: 5,
      p99: 7,
      max: 9,
    } as const;
    const body = JSON.stringify(
      batch([
        { ...hist, n: 'render.interval' },
        { ...hist, n: 'gpu.clouds' },
      ]),
    );
    for (const configured of [false, true]) {
      const prepare = vi.fn(() => ({ bind: vi.fn() }));
      const writeDataPoint = vi.fn();
      const env = {
        ENV: 'prod',
        CF_ACCOUNT_ID: 'acct',
        AE_API_TOKEN: configured ? 'token' : undefined,
        OBS_DB: { prepare, batch: vi.fn() },
        OBS_AE: { writeDataPoint },
      } as unknown as Env;
      const res = await handleObs(
        new Request('https://arcward.app/_/obs', { method: 'POST', body }),
        env,
      );
      expect(res.status).toBe(204);
      expect(writeDataPoint).toHaveBeenCalledTimes(2);
      expect(prepare).toHaveBeenCalledTimes(configured ? 0 : 1);
    }
  });

  it('sends hist and count past 250 per batch to D1 in prod instead of dropping them', async () => {
    const many = Array.from({ length: 260 }, (_, i) => ({
      k: 'count' as const,
      n: `c${i}`,
      th: 'main' as const,
      t: 1,
      v: i,
    }));
    const plan = await planBatch(
      batch([
        ...many,
        { k: 'hist', n: 'sim.tick', th: 'sim', t: 1, count: 1, p50: 2, p95: 2, p99: 2, max: 2 },
      ]),
      'prod',
      1,
      undefined,
      { d1HistIndex: many.length },
    );
    expect(plan.rows.filter((r) => r.table === 'hists')).toHaveLength(1);
    expect(plan.analytics).toHaveLength(250);
    expect(plan.rows.filter((r) => r.table === 'counts')).toHaveLength(10);
  });
  it('bounds Analytics Engine indexes to 96 bytes', async () => {
    expect(await analyticsIndex('frame')).toBe('frame');
    const long = await analyticsIndex('é'.repeat(60));
    expect(new TextEncoder().encode(long).byteLength).toBeLessThanOrEqual(96);
    expect(await analyticsIndex(null as never)).toBe('');
    expect(gpuClass(null as never)).toBe('unknown');
    expect(ringClass(null as never)).toBe('');
  });

  it('isolates source-map resolver & Analytics Engine throws and whitelists SQL identifiers in insertStatement', async () => {
    const throwingStore = {
      async get() {
        throw new Error('assets exploded');
      },
    };
    const plan = await planBatch(
      batch([{ k: 'error', th: 'sim', t: 1, msg: 'boom', stack: 'at f (/assets/a.js:1:2)' }]),
      'dev',
      100,
      throwingStore,
    );
    expect(plan.rows).toHaveLength(1);
    expect(plan.rows[0]?.table).toBe('errors');
    expect(plan.rows[0]?.values.resolved_stack).toBeNull();

    const fakeDb = {
      prepare: vi.fn(() => ({ bind: vi.fn(() => ({})) })),
    } as unknown as D1Database;
    expect(() =>
      insertStatement(fakeDb, { table: 'errors; DROP TABLE errors' as never, values: { id: '1' } }),
    ).toThrow(RangeError);
    expect(() => insertStatement(fakeDb, { table: 'events', values: { 'id; DROP': '1' } })).toThrow(
      RangeError,
    );
    expect(() => insertStatement(fakeDb, { table: 'events', values: {} })).toThrow(RangeError);

    // Throwing Analytics Engine writeDataPoint must not fail an otherwise valid /_/obs batch.
    const env = {
      ENV: 'prod',
      ISOLATION_MODE: 'enforce',
      OBS_DB: {
        prepare: vi.fn(() => ({ bind: vi.fn(() => ({})) })),
        batch: vi.fn(async () => []),
      } as unknown as D1Database,
      OBS_AE: {
        writeDataPoint: vi.fn(() => {
          throw new Error('ae down');
        }),
      } as unknown as AnalyticsEngineDataset,
    } as Env;
    const req = new Request('https://arcward.test/_/obs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(batch([{ k: 'count', n: 'c1', th: 'main', t: 1, v: 3 }])),
    });
    const res = await handleObs(req, env);
    expect(res.status).toBe(204);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Cache-Control')).toBe('no-store');

    // sendBeacon text/plain;charset=UTF-8 and omitted Content-Type are accepted alongside application/json.
    const beaconRes = await handleObs(
      new Request('https://arcward.test/_/obs', {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify(batch([{ k: 'count', n: 'c2', th: 'main', t: 2, v: 4 }])),
      }),
      env,
    );
    expect(beaconRes.status).toBe(204);

    const noCtRes = await handleObs(
      new Request('https://arcward.test/_/obs', {
        method: 'POST',
        body: JSON.stringify(batch([{ k: 'count', n: 'c3', th: 'main', t: 3, v: 5 }])),
      }),
      env,
    );
    expect(noCtRes.status).toBe(204);

    // Unsupported Content-Type (e.g. text/html, form-urlencoded) rejected with 415 + no-store + nosniff.
    const badCt = await handleObs(
      new Request('https://arcward.test/_/obs', {
        method: 'POST',
        headers: { 'Content-Type': 'text/html' },
        body: '{}',
      }),
      env,
    );
    expect(badCt.status).toBe(415);
    expect(badCt.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(badCt.headers.get('Cache-Control')).toBe('no-store');

    // Multibyte UTF-8 event payload (>4096 UTF-8 bytes despite <=4096 UTF-16 code units) is truncated cleanly.
    const utf8Plan = await planBatch(
      batch([{ k: 'event', n: 'utf8', th: 'main', t: 1, d: { s: '€'.repeat(1_500) } }]),
      'dev',
      1,
    );
    const utf8Data = JSON.parse(String(utf8Plan.rows[0]?.values.data_json)) as {
      truncated?: boolean;
      length?: number;
    };
    expect(utf8Data.truncated).toBe(true);
    expect(utf8Data.length).toBeGreaterThan(4096);

    // Prototype-polluting column identifiers are rejected by insertStatement.
    expect(() =>
      insertStatement(fakeDb, {
        table: 'events',
        values: Object.defineProperty({}, '__proto__', { value: 'x', enumerable: true }),
      }),
    ).toThrow(RangeError);
    expect(() =>
      insertStatement(fakeDb, { table: 'events', values: { constructor: 'x' } }),
    ).toThrow(RangeError);

    // Non-TooLarge stream read failures map cleanly to 400 instead of 500.
    const brokenStream = new ReadableStream<Uint8Array>({
      pull() {
        throw new Error('stream aborted');
      },
    });
    const brokenRes = await handleObs(
      new Request('https://arcward.app/_/obs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: brokenStream,
        duplex: 'half',
      } as RequestInit),
      env,
    );
    expect(brokenRes.status).toBe(400);
  });

  it('stores extended LoAF style/forcedStyle histograms & script attribution while scrubbing/compacting (#4796)', async () => {
    const b = batch([
      {
        k: 'hist',
        n: 'main.loaf.style',
        th: 'main',
        t: 10,
        count: 4,
        p50: 8,
        p95: 19,
        p99: 22,
        max: 24,
      },
      {
        k: 'hist',
        n: 'main.loaf.forcedStyle',
        th: 'main',
        t: 10,
        count: 2,
        p50: 5,
        p95: 11,
        p99: 11,
        max: 12,
      },
      {
        k: 'event',
        n: 'loaf',
        th: 'main',
        t: 2000,
        d: {
          start: 1900,
          ms: 92,
          styleDuration: 19,
          forcedStyleDuration: 7,
          scripts: [
            {
              src: 'https://arcward.app/assets/boot.js?secret=1',
              invoker: 'requestAnimationFrame',
              ms: 60,
            },
            { scriptSource: 'chrome-extension://ext/bad.js', invoker: 'EventListener', ms: 12 },
            ...Array.from({ length: 120 }, (_, i) => ({
              src: `https://arcward.app/assets/mod-${i}.js?t=secret`,
              invoker: 'ModuleScript',
              ms: 1,
            })),
          ],
        },
      },
    ]);
    const plan = await planBatch(b, 'dev', 5000);
    expect(plan.rows.filter((r) => r.table === 'hists').map((r) => r.values.name)).toEqual([
      'main.loaf.style',
      'main.loaf.forcedStyle',
    ]);
    const ev = plan.rows.find((r) => r.table === 'events');
    const data = JSON.parse(String(ev?.values.data_json ?? '{}')) as {
      ms?: number;
      styleDuration?: number;
      forcedStyleDuration?: number;
      truncated?: boolean;
      scripts?: Array<{ src?: string | null; invoker?: string | null }>;
    };
    expect(data.ms).toBe(92);
    expect(data.styleDuration).toBe(19);
    expect(data.forcedStyleDuration).toBe(7);
    expect(data.truncated).toBe(true);
    expect(data.scripts?.[0]?.src).toBe('https://arcward.app/assets/boot.js');
    expect(data.scripts?.[1]?.src).toBe('<url>');
    expect(JSON.stringify(data)).not.toContain('secret=1');
  });

  it('scrubs, bounds, and persists error d as errors.data_json with COALESCE upsert (#5509)', async () => {
    const b = batch([
      {
        k: 'error',
        th: 'sim',
        t: 123,
        msg: 'chunk failed',
        d: {
          phase: 'mesh',
          url: 'https://arcward.app/r/amber?token=secret-abc',
          breadcrumbs: [{ t: 100, msg: 'loaded chunk' }],
        },
      },
      {
        k: 'error',
        th: 'main',
        t: 124,
        msg: 'oversized context',
        d: { payload: 'x'.repeat(8000) },
      },
    ]);
    const plan = await planBatch(b, 'dev', 5000);
    const errRows = plan.rows.filter((r) => r.table === 'errors');
    expect(errRows).toHaveLength(2);
    const firstData = JSON.parse(String(errRows[0]?.values.data_json));
    expect(firstData).toEqual({
      phase: 'mesh',
      url: 'https://arcward.app/r/amber',
      breadcrumbs: [{ t: 100, msg: 'loaded chunk' }],
    });
    const oversizedJson = String(errRows[1]?.values.data_json);
    expect(new TextEncoder().encode(oversizedJson).byteLength).toBeLessThanOrEqual(4096);
    expect(JSON.parse(oversizedJson)).toMatchObject({ truncated: true });

    let capturedSql = '';
    const fakeDb = {
      prepare(sql: string) {
        capturedSql = sql;
        return { bind: (..._args: unknown[]) => ({}) };
      },
    } as unknown as D1Database;
    if (!errRows[0]) throw new Error('missing error row');
    insertStatement(fakeDb, errRows[0]);
    expect(capturedSql).toContain('data_json = COALESCE(excluded.data_json, errors.data_json)');
  });
});
