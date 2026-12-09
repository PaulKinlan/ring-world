import { describe, expect, it } from 'vitest';
import { parseArgs } from './args.ts';
import { formatPhoneReport, PHONE_EVENT, pickPhoneReport } from './phone-report.ts';
import type { EventRow } from './queries.ts';
import { remoteUrl, runRemote } from './remote.ts';
import { runOnce } from './run.ts';
import { emptyFixture, T } from './test/fixture.ts';

// The event the phone page sends (apps/web/src/bench/phone/summary.ts buildPhoneReport).
const REPORT = {
  v: 1,
  run: 'k7qm4z',
  scene: 'phone-walk',
  address: '/r/amber-hollow?class=small&t=0.5',
  quality: 'high',
  durationS: 30,
  frames: 1742,
  p50: 16.7,
  p95: 24.1,
  worst: 61.2,
  over20: 0.036,
  fps: 59.9,
  avgFps: 58.1,
  measuredS: 30,
  firstFrameMs: 812.3,
  canvas: { width: 2400, height: 1080, cssWidth: 1200, cssHeight: 540, dpr: 2, rawDpr: 3 },
  adapter: { vendor: 'qualcomm', architecture: 'adreno-7xx', description: '' },
  features: ['float32-filterable', 'texture-compression-astc'],
  timestamps: false,
  fullscreen: 'granted',
  wakeLock: 'granted',
  orientationLock: 'denied',
  errors: [],
};

function row(id: string, t: number, data: unknown, name = PHONE_EVENT): EventRow {
  return {
    id,
    received_at: t,
    session: 'sess1',
    thread: 'main',
    name,
    t,
    data,
    build: 'abc',
    address: null,
  };
}

describe('pickPhoneReport', () => {
  const rows = [
    row('b', T, { ...REPORT, run: 'newest' }),
    row('x', T - 1, { ms: 3 }, 'loaf'),
    row('a', T - 2, REPORT),
  ];
  it('takes the newest, or the named run', () => {
    expect(pickPhoneReport(rows)?.id).toBe('b');
    expect(pickPhoneReport(rows, 'k7qm4z')?.id).toBe('a');
    expect(pickPhoneReport(rows, 'nope')).toBeUndefined();
  });
});

describe('formatPhoneReport', () => {
  it('prints the report as a table to paste into a pull request', () => {
    expect(formatPhoneReport(row('a', T, REPORT))).toBe(
      [
        '| | |',
        '|---|---|',
        '| run            | k7qm4z  (2026-12-08 12:00:00.000 UTC, build abc) |',
        '| scene          | phone-walk at /r/amber-hollow?class=small&t=0.5, 30 s, quality high |',
        '| fps            | 59.9 at the median, 58.1 overall (1742 frames in 30 s) |',
        '| frame interval | p50 16.7 ms, p95 24.1 ms, worst 61.2 ms |',
        '| over 20 ms     | ~3.6% of 1742 frames (estimated from 5 s windows) |',
        '| canvas         | 2400x1080 px (css 1200x540, scale 2, screen dpr 3) |',
        '| adapter        | qualcomm · adreno-7xx |',
        '| features       | float32-filterable, texture-compression-astc |',
        '| gpu pass times | not available (no timestamp-query) |',
        '| grants         | fullscreen granted, wake lock granted, orientation lock denied |',
        '| first frame    | 812.3 ms |',
        '| errors         | none |',
        '| session        | sess1 |',
      ].join('\n'),
    );
  });

  it('says how to get one when there is none', () => {
    expect(formatPhoneReport(undefined)).toMatch(/arcward\.app\/bench\/phone/);
    expect(formatPhoneReport(undefined, 'zz')).toMatch(/run id zz/);
  });

  it('survives a malformed event', () => {
    expect(formatPhoneReport(row('a', T, 'garbage'))).toMatch(
      /\| fps\s+\| \? at the median, \? overall/,
    );
  });
});

describe('pnpm logs phone-report', () => {
  it('takes an optional run id', () => {
    expect(parseArgs(['phone-report']).run).toBeUndefined();
    expect(parseArgs(['phone-report', 'k7qm4z', '--remote']).run).toBe('k7qm4z');
    expect(() => parseArgs(['phone-report', 'a', 'b'])).toThrow(/one command/);
  });

  it('reads the local database', () => {
    const g = emptyFixture();
    g.insert('events', {
      id: 'e1',
      received_at: T,
      session: 'sess1',
      thread: 'main',
      name: PHONE_EVENT,
      t: T,
      data_json: JSON.stringify(REPORT),
    });
    expect(runOnce(g.db, parseArgs(['phone-report']))).toMatch(/\| run\s+\| k7qm4z/);
    expect(
      JSON.parse(runOnce(g.db, parseArgs(['phone-report', 'k7qm4z', '--json']))),
    ).toMatchObject({
      id: 'e1',
      data: { fps: 59.9 },
    });
    expect(runOnce(g.db, parseArgs(['phone-report', 'other']))).toMatch(/No phone report/);
    g.dispose();
  });

  it('reads production through the admin API events endpoint', async () => {
    const a = parseArgs(['phone-report', 'k7qm4z', '--remote', '--preview'], {}, T);
    expect(remoteUrl(a)).toBe(
      'https://arcward.app/admin/api/events?limit=200&db=preview&name=bench.phone',
    );
    const out = await runRemote(
      a,
      { ARCWARD_ACCESS_CLIENT_ID: 'id', ARCWARD_ACCESS_CLIENT_SECRET: 's' },
      async () => new Response(JSON.stringify({ rows: [row('a', T, REPORT)] })),
    );
    expect(out).toMatch(/\| fps\s+\| 59\.9 at the median/);
  });

  it('escapes pipes and newlines in markdown table cells', () => {
    const out = formatPhoneReport(
      row('inj', T, { ...REPORT, errors: ['err|pipe\n| injected | row |'] }),
    );
    expect(out).not.toContain('\n| injected | row |');
    expect(out).toContain('err\\|pipe \\| injected \\| row \\|');
  });
});
