import { describe, expect, it } from 'vitest';
import { batch } from '../test/samples.ts';
import { analyticsIndex, planBatch } from './obs.ts';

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

  it('sends hist and count to Analytics Engine in prod', async () => {
    const plan = await planBatch(records, 'prod', 1000);
    expect(plan.rows.map((r) => r.table)).toEqual(['spans', 'events', 'errors']);
    expect(plan.analytics).toEqual([
      {
        blobs: ['hist', 'frame', 'render', 'b1', 'apple', ''],
        doubles: [8, 12, 20, 31, 300],
        indexes: ['frame'],
      },
      { blobs: ['count', 'chunks', 'gen0', 'b1', 'apple', ''], doubles: [5], indexes: ['chunks'] },
    ]);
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
  it('sends hist and count past 250 per batch to D1 in prod instead of dropping them', async () => {
    const many = Array.from({ length: 260 }, (_, i) => ({
      k: 'count' as const,
      n: `c${i}`,
      th: 'main' as const,
      t: 1,
      v: i,
    }));
    const plan = await planBatch(batch(many), 'prod', 1);
    expect(plan.analytics).toHaveLength(250);
    expect(plan.rows.filter((r) => r.table === 'counts')).toHaveLength(10);
  });
  it('bounds Analytics Engine indexes to 96 bytes', async () => {
    expect(await analyticsIndex('frame')).toBe('frame');
    const long = await analyticsIndex('é'.repeat(60));
    expect(new TextEncoder().encode(long).byteLength).toBeLessThanOrEqual(96);
  });
});
