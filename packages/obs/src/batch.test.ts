import type { ObsContext, ObsRecord } from '@arcward/core';
import { OBS_MAX_BATCH_BYTES } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { parseBatch, splitBatches, utf8Length } from './batch.ts';

const ctx: ObsContext = {
  build: 'test',
  gen: '1-dev',
  address: 'seed:00000000000000ff',
  quality: 'high',
  gpu: 'test',
  session: 's1',
};

function spans(n: number): ObsRecord[] {
  return Array.from({ length: n }, (_, i) => ({
    k: 'span',
    n: `phase.${i % 7}`,
    th: 'render',
    t0: i,
    d: 0.25,
  }));
}

describe('utf8Length', () => {
  it('matches TextEncoder', () => {
    for (const s of ['abc', 'é', '環', '🪐 ring', '']) {
      expect(utf8Length(s)).toBe(new TextEncoder().encode(s).length);
    }
  });
});

describe('splitBatches', () => {
  it('keeps one batch when small', () => {
    const { bodies } = splitBatches(ctx, spans(10));
    expect(bodies).toHaveLength(1);
    const b = parseBatch(bodies[0] ?? '');
    expect(b.v).toBe(1);
    expect(b.ctx).toEqual(ctx);
    expect(b.records).toHaveLength(10);
  });

  it('splits at 64 KB, every body within the limit, records in order and none lost', () => {
    const recs = spans(5000);
    const { bodies, dropped } = splitBatches(ctx, recs);
    expect(bodies.length).toBeGreaterThan(1);
    expect(dropped).toBe(0);
    const back: ObsRecord[] = [];
    for (const body of bodies) {
      expect(utf8Length(body)).toBeLessThanOrEqual(OBS_MAX_BATCH_BYTES);
      const b = parseBatch(body);
      expect(b.ctx).toEqual(ctx);
      back.push(...b.records);
    }
    expect(back).toEqual(recs);
  });

  it('shrinks a single oversized error instead of losing it', () => {
    const big: ObsRecord = {
      k: 'error',
      th: 'sim',
      t: 1,
      msg: 'boom',
      d: { blob: 'x'.repeat(100_000) },
    };
    const { bodies, dropped } = splitBatches(ctx, [big]);
    expect(dropped).toBe(0);
    const r = parseBatch(bodies[0] ?? '').records[0];
    expect(r).toMatchObject({ k: 'error', msg: 'boom', d: { truncated: true } });
  });
});
