import type { ObsContext, ObsRecord } from '@arcward/core';
import { OBS_MAX_BATCH_BYTES } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { parseBatch, splitBatches, takeNextBatch, utf8Length } from './batch.ts';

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

  it('matches TextEncoder for lone high and low surrogates (#505)', () => {
    const cases = [
      '\uD83E',
      'a\uD83E',
      '\uD83Ea',
      '\uD83E環',
      '\uD83E\uD83E\uDE90',
      '\uD83E\uD83E環',
      '\uDE90',
      '\uDE90\uD83E',
      '\uDE90a',
    ];
    for (const s of cases) {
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

describe('takeNextBatch', () => {
  it('accounts for dropped records only within the consumed prefix (#505)', () => {
    const oversized = (name: string): ObsRecord => ({
      k: 'span',
      n: `${name}.${'x'.repeat(300)}`,
      th: 'render',
      t0: 0,
      d: 1,
    });
    const ok = (name: string): ObsRecord => ({ k: 'event', n: name, th: 'main', t: 1 });
    // maxBytes fits the envelope + one small event, not two, and never fits oversized.
    const maxBytes = 210;
    const queue: ObsRecord[] = [
      oversized('bad1'),
      ok('a'),
      oversized('bad2'),
      ok('b'),
      oversized('bad3'),
    ];

    const first = takeNextBatch(ctx, queue, maxBytes);
    expect(first.body).toBeDefined();
    expect(parseBatch(first.body ?? '').records).toEqual([ok('a')]);
    // Consumes bad1, a, and bad2 (stopped before b because a+b overflows).
    expect(first.consumed).toBe(3);
    expect(first.dropped).toBe(2);

    const rest = queue.slice(first.consumed);
    const second = takeNextBatch(ctx, rest, maxBytes);
    expect(second.body).toBeDefined();
    expect(parseBatch(second.body ?? '').records).toEqual([ok('b')]);
    expect(second.consumed).toBe(2);
    expect(second.dropped).toBe(1);
  });

  it('drops all records cleanly when maxBytes cannot even fit the envelope', () => {
    const res = takeNextBatch(ctx, spans(3), 10);
    expect(res).toEqual({ body: undefined, consumed: 3, dropped: 3 });
  });

  it('shrinks oversized event names and error src, and drops sparse holes safely in splitBatches', () => {
    const bigSrcErr: ObsRecord = {
      k: 'error',
      th: 'main',
      t: 1,
      msg: 'x',
      src: `/r/${'a'.repeat(4000)}`,
      d: { blob: 'y'.repeat(100_000) },
    };
    const bigEvent: ObsRecord = {
      k: 'event',
      n: `ev.${'z'.repeat(2000)}`,
      th: 'sim',
      t: 2,
      d: { blob: 'w'.repeat(100_000) },
    };
    const res = splitBatches(ctx, [null as never, bigSrcErr, bigEvent, undefined as never], 2048);
    expect(res.dropped).toBe(2);
    expect(res.bodies).toHaveLength(1);
    const back = parseBatch(res.bodies[0] ?? '').records;
    expect(back).toHaveLength(2);
    expect(back[0]?.k === 'error' && back[0].src?.length).toBeLessThanOrEqual(500);
    expect(back[1]?.k === 'event' && back[1].n.length).toBeLessThanOrEqual(200);
  });

  it('guards non-array inputs, counts malformed slots in takeNextBatch, and avoids lone surrogates when shrinking', () => {
    expect(takeNextBatch(ctx, null as never)).toEqual({ body: undefined, consumed: 0, dropped: 0 });
    expect(splitBatches(ctx, undefined as never)).toEqual({ bodies: [], covers: [], dropped: 0 });

    const ok: ObsRecord = { k: 'event', n: 'valid', th: 'main', t: 1 };
    const next = takeNextBatch(ctx, [null as never, 'bad' as never, ok, undefined as never], 4096);
    expect(next.consumed).toBe(4);
    expect(next.dropped).toBe(3);
    expect(parseBatch(next.body ?? '').records).toEqual([ok]);

    const astralErr: ObsRecord = {
      k: 'error',
      th: 'sim',
      t: 2,
      msg: `${'a'.repeat(499)}🪐tail`,
      src: `${'b'.repeat(499)}🪐src`,
      stack: `${'c'.repeat(3999)}🪐stack`,
      d: { blob: 'z'.repeat(100_000) },
    };
    const astralEvent: ObsRecord = {
      k: 'event',
      n: `${'e'.repeat(199)}🪐name`,
      th: 'sim',
      t: 3,
      d: { blob: 'w'.repeat(100_000) },
    };
    const shrunk = splitBatches(ctx, [astralErr, astralEvent]);
    expect(shrunk.dropped).toBe(0);
    const recs = parseBatch(shrunk.bodies[0] ?? '').records;
    const e0 = recs[0];
    const e1 = recs[1];
    expect(e0?.k).toBe('error');
    if (e0?.k === 'error') {
      expect(e0.msg.length).toBe(499);
      expect(e0.src?.length).toBe(499);
      expect(e0.stack?.length).toBe(3999);
    }
    expect(e1?.k).toBe('event');
    if (e1?.k === 'event') {
      expect(e1.n.length).toBe(199);
    }
  });
});
