import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { formatErrors, formatSlow } from './format.ts';
import {
  isFrameSpanName,
  queryErrors,
  queryEvents,
  queryFrames,
  queryReports,
  querySlow,
} from './queries.ts';
import { type Fixture, fixture, T } from './test/fixture.ts';

let f: Fixture;
beforeAll(() => {
  f = fixture();
});
afterAll(() => f.dispose());

const all = { limit: 50 };

it('joins one boot marker across errors, events and both slow paths, excluding unknown sessions', () => {
  const g = fixture();
  try {
    const agent = {
      automation: 'agent',
      browser: 'Firefox/130',
      webdriver: 1,
      hardwareConcurrency: 8,
    };
    for (const id of ['boot', 'duplicate'])
      g.insert('events', {
        id,
        received_at: T,
        session: 's1',
        thread: 'main',
        name: 'obs.start',
        t: T,
        data_json: JSON.stringify({
          automated: true,
          webdriver: true,
          browser: agent.browser,
          hardwareConcurrency: 8,
        }),
      });
    const filter = { ...all, automation: 'agent' } as const;
    expect(queryErrors(g.db, filter)).toMatchObject([agent]);
    expect(queryEvents(g.db, { ...filter, name: 'loaf' })).toMatchObject([agent]);
    const slow = querySlow(g.db, { ...filter, budget: 16.6 });
    expect(slow.frames).toMatchObject([agent, agent]);
    expect(queryErrors(g.db, { ...all, automation: 'human' })).toEqual([]);
  } finally {
    g.dispose();
  }
});

describe('errors', () => {
  it('lists errors newest first, with --since on last_seen', () => {
    expect(queryErrors(f.db, all).map((e) => e.id)).toEqual(['e-new', 'e-old']);
    const recent = queryErrors(f.db, { ...all, since: T - 10 * 60_000 });
    expect(recent).toHaveLength(1);
    expect(recent[0]).toMatchObject({
      message: 'TypeError: x is undefined',
      count: 3,
      thread: 'sim',
      session: 's1',
    });
  });
  it('filters by session and honours the limit', () => {
    expect(queryErrors(f.db, { ...all, session: 's0' }).map((e) => e.id)).toEqual(['e-old']);
    expect(queryErrors(f.db, { limit: 1 })).toHaveLength(1);
  });
  it('parses errors.data_json into data and formats compact context (#5509)', () => {
    const g = fixture();
    const dataObj = { phase: 'sim', breadcrumbs: [{ t: 10, msg: 'step-1' }] };
    g.insert('errors', {
      id: 'e-ctx',
      fingerprint: 'fp-ctx',
      first_seen: T,
      last_seen: T,
      count: 2,
      message: 'Context failure',
      stack: null,
      data_json: JSON.stringify(dataObj),
      build: 'dev',
      thread: 'sim',
      session: 's1',
    });
    const rows = queryErrors(g.db, { ...all, session: 's1' });
    const ctxRow = rows.find((e) => e.id === 'e-ctx');
    expect(ctxRow?.data).toEqual(dataObj);
    const oldRow = rows.find((e) => e.id === 'e-new');
    expect(oldRow?.data).toBeNull();
    const formatted = formatErrors(ctxRow ? [ctxRow] : []);
    expect(formatted).toContain('context ');
    expect(formatted).toContain('step-1');
    g.dispose();
  });
});

describe('reports', () => {
  it('parses the body and filters by type', () => {
    const rows = queryReports(f.db, all);
    expect(rows.map((r) => r.type)).toEqual(['deprecation', 'crash']);
    expect(queryReports(f.db, { ...all, type: 'crash' })[0]?.body).toEqual({ reason: 'oom' });
  });
});

describe('events', () => {
  it('parses data and filters by exact name or prefix', () => {
    expect(queryEvents(f.db, all).map((e) => e.name)).toEqual(['loaf', 'navigation']);
    expect(queryEvents(f.db, { ...all, name: 'navigation' })[0]?.data).toEqual({
      type: 'navigate',
      ttfbMs: 12,
    });
    expect(queryEvents(f.db, { ...all, name: 'nav*' })).toHaveLength(1);
    expect(queryEvents(f.db, { ...all, name: 'na_*' })).toHaveLength(0);
  });
});

describe('slow', () => {
  const r = () => querySlow(f.db, { ...all, budget: 16.6 });

  it('lists frame spans and long animation frames over budget, newest first', () => {
    expect(r().frames.map((x) => [x.kind, x.id])).toEqual([
      ['loaf', 'ev-loaf'],
      ['span', 'sp-frame'],
    ]);
  });

  it('lists the spans inside each slow frame, longest first, without the frame itself', () => {
    const frame = r().frames.find((x) => x.id === 'sp-frame');
    expect(frame?.spans.map((s) => s.id)).toEqual(['sp-terrain', 'sp-sky']);
    expect(frame?.approx).toBe(false);
  });

  it('estimates the window of a long animation frame from its event time', () => {
    const loaf = r().frames.find((x) => x.kind === 'loaf');
    // The measured duration is kept; only the matching window is widened.
    expect(loaf).toMatchObject({ approx: true, thread: 'main', ms: 80, t0: T - 10_080 });
    expect(loaf?.window).toEqual([T - 10_180, T - 10_000]);
    expect(loaf?.spans.map((s) => s.id)).toEqual(['sp-in-loaf']);
  });

  it('uses the start time when the event carries one', () => {
    const g = fixture();
    g.insert('events', {
      id: 'ev-loaf2',
      received_at: T,
      session: 's1',
      thread: 'main',
      name: 'loaf',
      t: T - 1000,
      data_json: JSON.stringify({ ms: 60, start: T - 2000 }),
    });
    const loaf = querySlow(g.db, { ...all, budget: 16.6 }).frames.find((x) => x.id === 'ev-loaf2');
    expect(loaf).toMatchObject({ approx: false, t0: T - 2000, ms: 60 });
    g.dispose();
  });

  it('excludes non-finite loaf ms before LIMIT and ignores non-finite start (#521)', () => {
    const g = fixture();
    // Newer malformed loaf with non-finite ms (1e999 -> Infinity in SQLite) must be excluded in
    // SQL so --limit 1 still surfaces the older valid slow frame instead of a bogus 0 ms entry.
    g.insert('events', {
      id: 'ev-loaf-inf-ms',
      received_at: T,
      session: 's1',
      thread: 'main',
      name: 'loaf',
      t: T - 100,
      data_json: '{"ms": 1e999}',
    });
    const limited = querySlow(g.db, { limit: 1, budget: 16.6 });
    expect(limited.frames.map((x) => x.id)).toEqual(['ev-loaf']);

    g.insert('events', {
      id: 'ev-loaf-inf-start',
      received_at: T,
      session: 's1',
      thread: 'main',
      name: 'loaf',
      t: T - 500,
      data_json: '{"ms": 60, "start": 1e999}',
    });
    const report = querySlow(g.db, { ...all, budget: 16.6 });
    const loaf = report.frames.find((x) => x.id === 'ev-loaf-inf-start');
    expect(loaf).toMatchObject({ approx: true, t0: T - 560, ms: 60 });
    expect(Number.isFinite(loaf?.t0)).toBe(true);
    expect(() => formatSlow(report)).not.toThrow();
    g.dispose();
  });

  it('lists frame-time histogram windows over budget, but not other histograms', () => {
    expect(r().hists.map((h) => [h.name, h.p95])).toEqual([['frame.ms', 22]]);
  });

  it('applies the frame-name and budget filters before the limit', () => {
    const g = fixture();
    // Newer than the slow frame: long spans that are not whole frames, and short loafs.
    for (let i = 0; i < 6; i++) {
      g.insert('spans', {
        id: `deep${i}`,
        received_at: T,
        session: 's1',
        thread: 'render',
        name: 'frame.render.sky',
        t0: T - 1000 + i,
        dur: 90,
      });
      g.insert('events', {
        id: `short${i}`,
        received_at: T,
        session: 's1',
        thread: 'main',
        name: 'loaf',
        t: T - 500 + i,
        data_json: JSON.stringify({ ms: 60 }),
      });
    }
    const one = querySlow(g.db, { limit: 1, budget: 70 });
    expect(one.frames.map((x) => x.id)).toEqual(['ev-loaf']);
    const spansOnly = querySlow(g.db, { limit: 1, budget: 16.6, session: 's1' });
    expect(spansOnly.frames).toHaveLength(1);
    expect(spansOnly.frames[0]?.id).not.toMatch(/^deep/);
    g.dispose();
  });

  it('respects a larger budget', () => {
    const big = querySlow(f.db, { ...all, budget: 50 });
    expect(big.frames.map((x) => x.id)).toEqual(['ev-loaf']);
    expect(big.hists).toEqual([]);
  });

  it('knows which spans are whole frames', () => {
    expect(isFrameSpanName('frame')).toBe(true);
    expect(isFrameSpanName('frame.render')).toBe(true);
    expect(isFrameSpanName('frame.render.sky')).toBe(false);
    expect(isFrameSpanName('render.frame')).toBe(false);
  });
});

describe('frames', () => {
  it('reads a local snapshot from before histogram quality was recorded', () => {
    const g = fixture();
    try {
      g.db.exec('ALTER TABLE hists DROP COLUMN quality');
      expect(queryFrames(g.db, { ...all, budget: 16.6, lowBudget: 33 })[1]).toMatchObject({
        quality: null,
        budget: 16.6,
        windows: 2,
        overBudget: 1,
      });
    } finally {
      g.dispose();
    }
  });
  it('summarises histograms per thread and name, slowest p95 first', () => {
    const rows = queryFrames(f.db, { ...all, budget: 16.6 });
    expect(rows.map((h) => h.name)).toEqual(['resource.ms', 'frame.ms']);
    expect(rows[1]).toMatchObject({
      thread: 'main',
      windows: 2,
      samples: 600,
      p50: 8,
      p95: 22,
      p99: 24,
      max: 32,
      overBudget: 1,
    });
  });

  it('guards non-finite since and negative/NaN programmatic limit/budget in query helpers', () => {
    expect(() => queryErrors(f.db, { since: Number.NaN, limit: 10 })).toThrow(RangeError);
    expect(() =>
      queryFrames(f.db, { since: Number.POSITIVE_INFINITY, limit: 10, budget: 16.6 }),
    ).toThrow(RangeError);
    const bounded = queryErrors(f.db, { limit: -1 });
    expect(bounded.length).toBeGreaterThanOrEqual(1);
    const slowSafe = querySlow(f.db, { limit: Number.NaN, budget: Number.NaN });
    expect(slowSafe.budget).toBe(16.6);
  });
});
