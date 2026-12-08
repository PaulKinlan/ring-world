import type { ObsRecord } from '@arcward/core';
import { afterEach, describe, expect, it } from 'vitest';
import { attachLocal, flushAll, flushObs, initObs, obs, stopObs } from './recorder.ts';

function capture(): ObsRecord[] {
  const got: ObsRecord[] = [];
  attachLocal((rs) => got.push(...rs));
  return got;
}

afterEach(() => stopObs());

describe('recorder with nobody listening', () => {
  it('a span costs under 50 ns (bench)', () => {
    initObs({ thread: 'sim', dev: false });
    let x = 0;
    const fn = () => {
      x++;
      return x;
    };
    const N = 2_000_000;
    for (let i = 0; i < 100_000; i++) obs.span('warm', fn);
    let best = Number.POSITIVE_INFINITY;
    for (let round = 0; round < 5; round++) {
      const t0 = performance.now();
      for (let i = 0; i < N; i++) obs.span('frame.sim', fn);
      best = Math.min(best, ((performance.now() - t0) * 1e6) / N);
    }
    console.info(`obs.span, no sink: ${best.toFixed(2)} ns per call`);
    // The budget is 50 ns. Shared CI runners are several times slower and noisier than a
    // laptop, so the test fails only at ten times the budget (AGENTS.md rule on timing);
    // the benchmark run holds the real number.
    expect(best).toBeLessThan(500);
    expect(x).toBeGreaterThan(0);
  });

  it('begin/end with no sink returns a no-op token', () => {
    initObs({ thread: 'sim', dev: false });
    const t = obs.begin('a');
    expect(t).toBe(-1);
    obs.end(t);
  });
});

describe('recorder with a listener', () => {
  it('records spans with thread id, epoch times and duration', () => {
    initObs({ thread: 'render', dev: false, sampleEvery: 1 });
    const got = capture();
    const before = Date.now();
    const v = obs.span('outer', () => obs.span('inner', () => 7));
    const tok = obs.begin('pair');
    obs.end(tok);
    flushObs();
    expect(v).toBe(7);
    const spans = got.filter((r) => r.k === 'span');
    expect(spans.map((s) => s.n)).toEqual(['inner', 'outer', 'pair']);
    for (const s of spans) {
      expect(s.th).toBe('render');
      if (s.k !== 'span') continue;
      expect(Math.abs(s.t0 - before)).toBeLessThan(1000);
      expect(s.d).toBeGreaterThanOrEqual(0);
    }
  });

  it('keeps spans for 1 in sampleEvery frames', () => {
    initObs({ thread: 'sim', dev: false, sampleEvery: 4 });
    const got = capture();
    for (let f = 0; f < 40; f++) {
      obs.frame();
      obs.span('step', () => 0);
    }
    flushObs();
    expect(got.filter((r) => r.k === 'span')).toHaveLength(10);
  });

  it('never samples errors, and flushes them at once', () => {
    initObs({ thread: 'gen0', dev: false, sampleEvery: 1000 });
    const got = capture();
    obs.frame();
    obs.error(new TypeError('bad tile'), { tile: 3 });
    const e = got.find((r) => r.k === 'error');
    expect(e).toMatchObject({ k: 'error', th: 'gen0', msg: 'TypeError: bad tile', d: { tile: 3 } });
    expect(e?.k === 'error' && e.stack).toContain('bad tile');
  });

  it('sums counts per flush and summarises histograms', () => {
    initObs({ thread: 'main', dev: false });
    const got = capture();
    obs.count('draws', 3);
    obs.count('draws', 4);
    const h = obs.hist('frame.ms');
    for (let i = 1; i <= 100; i++) h.add(i / 10);
    flushAll();
    expect(got.find((r) => r.k === 'count')).toMatchObject({ n: 'draws', v: 7 });
    const hr = got.find((r) => r.k === 'hist');
    expect(hr).toMatchObject({ n: 'frame.ms', count: 100, max: 10 });
    expect(hr?.k === 'hist' && hr.p50).toBeCloseTo(5, 0);
  });

  it('sends over a MessagePort as an obs message', async () => {
    const { port1, port2 } = new MessageChannel();
    initObs({ thread: 'sim', port: port1, dev: false });
    const msg = new Promise<unknown>((resolve) => {
      port2.onmessage = (ev) => resolve(ev.data);
    });
    obs.event('ring.loaded', { ms: 12 });
    flushObs();
    expect(await msg).toMatchObject({
      v: 1,
      type: 'obs',
      records: [{ k: 'event', n: 'ring.loaded', th: 'sim', d: { ms: 12 } }],
    });
    port1.close();
    port2.close();
  });

  it('keeps an outer span intact across many sequential children', () => {
    initObs({ thread: 'sim', dev: false, sampleEvery: 1 });
    const got = capture();
    const outer = obs.begin('outer');
    for (let i = 0; i < 1000; i++) obs.end(obs.begin('child'));
    obs.end(outer);
    flushObs();
    const spans = got.filter((r) => r.k === 'span');
    expect(spans.at(-1)).toMatchObject({ n: 'outer' });
    expect(spans.filter((r) => r.n === 'child')).toHaveLength(1000);
  });

  it('a stale token cannot end a later span in the same slot', () => {
    initObs({ thread: 'sim', dev: false, sampleEvery: 1 });
    const got = capture();
    const a = obs.begin('a');
    obs.end(a);
    const b = obs.begin('b');
    obs.end(a);
    obs.end(b);
    flushObs();
    expect(a).not.toBe(b);
    expect(got.filter((r) => r.k === 'span').map((r) => r.n)).toEqual(['a', 'b']);
  });

  it('strips only the uncloneable record data before posting', async () => {
    const { port1, port2 } = new MessageChannel();
    initObs({ thread: 'sim', port: port1, dev: false });
    const msg = new Promise<{ records: Array<{ n: string; d?: unknown }> }>((resolve) => {
      port2.onmessage = (ev) => resolve(ev.data);
    });
    obs.event('good', { seed: 1n });
    obs.event('bad', { fn: () => 1 });
    flushObs();
    const m = await msg;
    expect(m.records.find((r) => r.n === 'good')?.d).toEqual({ seed: 1n });
    expect(m.records.find((r) => r.n === 'bad')?.d).toEqual({ uncloneable: true });
    port1.close();
    port2.close();
  });

  it('ignores a token ended twice', () => {
    initObs({ thread: 'sim', dev: false, sampleEvery: 1 });
    const got = capture();
    const a = obs.begin('a');
    obs.end(a);
    obs.end(a);
    flushObs();
    expect(got.filter((r) => r.k === 'span')).toHaveLength(1);
  });

  it('drops spans past capacity and counts the loss', () => {
    initObs({ thread: 'sim', dev: false, sampleEvery: 1 });
    const got = capture();
    for (let i = 0; i < 5000; i++) obs.end(obs.begin('x'));
    // 5000 - 4096 completed spans had no room.
    flushObs();
    expect(got.filter((r) => r.k === 'span')).toHaveLength(4096);
    expect(got.find((r) => r.k === 'count' && r.n === 'obs.dropped')).toMatchObject({ v: 904 });
  });

  it('overwrites gauges per flush while keeping summed counts (#575)', () => {
    initObs({ thread: 'render', dev: false });
    const got = capture();
    obs.count('tiles.uploaded', 4);
    obs.count('tiles.uploaded', 2);
    obs.gauge('tiles.resident', 218);
    obs.gauge('tiles.resident', 220);
    obs.gauge('mem.trees', 1_048_576);
    obs.gauge('mem.trees', 2_097_152);
    flushObs();

    const byName = new Map(got.filter((r) => r.k === 'count').map((r) => [r.n, r.v]));
    expect(byName.get('tiles.uploaded')).toBe(6);
    expect(byName.get('tiles.resident')).toBe(220);
    expect(byName.get('mem.trees')).toBe(2_097_152);

    // Flushed gauges clear between windows and reset on stopObs().
    got.length = 0;
    flushObs();
    expect(got).toHaveLength(0);

    obs.gauge('tiles.queued', 9);
    stopObs();
    initObs({ thread: 'render', dev: false });
    const afterStop = capture();
    flushObs();
    expect(afterStop).toHaveLength(0);
  });

  it('ignores non-finite count/gauge/token values and invalid sampleEvery (#730)', () => {
    initObs({ thread: 'render', dev: false, sampleEvery: Number.NaN });
    const got = capture();
    obs.count('draws', 5);
    obs.count('draws', Number.NaN);
    obs.count('draws', Number.POSITIVE_INFINITY);
    obs.gauge('mem.tiles', 1024);
    obs.gauge('mem.tiles', Number.NaN);
    obs.gauge('mem.tiles', Number.NEGATIVE_INFINITY);
    obs.end(Number.NaN);
    obs.end(1.5);
    // Sampling still works (defaulted to 60 instead of NaN disabling forever).
    const tok = obs.begin('frame');
    obs.end(tok);
    flushObs();

    const byName = new Map(got.filter((r) => r.k === 'count').map((r) => [r.n, r.v]));
    expect(byName.get('draws')).toBe(5);
    expect(byName.get('mem.tiles')).toBe(1024);
    expect(got.filter((r) => r.k === 'span')).toHaveLength(1);
  });
});
