import { describe, expect, it } from 'vitest';
import { batch } from '../test/samples.ts';
import { planBatch } from './obs.ts';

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
