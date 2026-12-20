import type { ObsRecord } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { gpuErrorScope, markDeviceDestroyed, watchDevice } from './gpu.ts';
import {
  attachLocal,
  errorRecord,
  flushAll,
  flushObs,
  initObs,
  MAX_SPAN_NAMES,
  obs,
  stopObs,
} from './recorder.ts';

function capture(): ObsRecord[] {
  const got: ObsRecord[] = [];
  attachLocal((rs) => got.push(...rs));
  return got;
}

afterEach(() => stopObs());

describe('recorder with nobody listening', () => {
  it('a span costs under 50 ns (bench)', async () => {
    initObs({ thread: 'sim', dev: false });
    let x = 0;
    const fn = () => {
      x++;
      return x;
    };
    const N = 2_000_000;
    const m = await measureBudget(() => {
      for (let i = 0; i < N; i++) obs.span('frame.sim', fn);
    });
    const rawNs = (m.ms * 1e6) / N;
    const normalisedNs = (m.normalisedMs * 1e6) / N;
    console.info(
      `obs.span, no sink: ${rawNs.toFixed(2)} ns/call (normalised ${normalisedNs.toFixed(2)} ns/call, factor ${m.runnerFactor.toFixed(2)}x, budget 50 ns)`,
    );
    // The budget is 50 ns. Shared CI runners are several times slower and noisier than a
    // laptop, so the test fails only at ten times the budget (AGENTS.md rule on timing);
    // the benchmark run holds the real number.
    expect(normalisedNs).toBeLessThan(500);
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

  it('guards throwing port fallback, gpuErrorScope push/pop errors, and watchDevice nullish error (#1003)', async () => {
    const brokenPort = {
      postMessage() {
        throw new Error('port closed');
      },
    } as unknown as MessagePort;
    initObs({ thread: 'sim', port: brokenPort, dev: false });
    expect(() => obs.error(new Error('worker boom'))).not.toThrow();

    stopObs();
    initObs({ thread: 'render', dev: false });
    const got = capture();

    // 1. gpuErrorScope pops out-of-memory if pushing validation throws.
    let pushed: string[] = [];
    let popped = 0;
    const partialPushDevice = {
      pushErrorScope(filter: string) {
        if (filter === 'validation') throw new Error('push validation failed');
        pushed.push(filter);
      },
      popErrorScope() {
        popped++;
        return Promise.resolve(null);
      },
    } as unknown as GPUDevice;
    expect(() => gpuErrorScope(partialPushDevice, 'lbl', () => 123)).toThrow(
      'push validation failed',
    );
    expect(pushed).toEqual(['out-of-memory']);
    expect(popped).toBe(1);

    // 2. gpuErrorScope does not mask fn() result if popErrorScope throws synchronously.
    pushed = [];
    popped = 0;
    const throwingPopDevice = {
      pushErrorScope(filter: string) {
        pushed.push(filter);
      },
      popErrorScope() {
        popped++;
        throw new Error('pop failed');
      },
    } as unknown as GPUDevice;
    expect(gpuErrorScope(throwingPopDevice, 'lbl2', () => 456)).toBe(456);
    expect(popped).toBe(2);

    // 3. watchDevice tolerates nullish ev.error and handles device.lost rejection cleanly.
    const listeners = new Map<string, (ev: Event) => void>();
    const stubDevice = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        listeners.set(type, fn);
      },
      lost: Promise.reject(new Error('lost rejected')),
    } as unknown as GPUDevice;
    watchDevice(stubDevice);
    expect(() => listeners.get('uncapturederror')?.({} as Event)).not.toThrow();
    await Promise.resolve();
    flushObs();
    expect(got.some((r) => r.k === 'error' && r.d?.kind === 'gpu.uncaptured')).toBe(true);
  });

  it('counts device-loss scope rejections and post-loss uncaptured cascades instead of reporting each (#5163)', async () => {
    initObs({ thread: 'render', dev: false, sampleEvery: 1 });
    const got = capture();

    // 1. Every open scope rejecting with "Instance dropped" after loss is counted, not an error;
    //    an unrelated scope rejection is still an error.
    const droppedDevice = {
      pushErrorScope() {},
      popErrorScope: () =>
        Promise.reject(
          Object.assign(new Error('Instance dropped in popErrorScope'), { name: 'OperationError' }),
        ),
    } as unknown as GPUDevice;
    for (let i = 0; i < 8; i++) gpuErrorScope(droppedDevice, `pass.init.p${i}`, () => i);
    const oddDevice = {
      pushErrorScope() {},
      popErrorScope: () => Promise.reject(new Error('unexpected scope failure')),
    } as unknown as GPUDevice;
    gpuErrorScope(oddDevice, 'odd', () => 0);
    for (let t = 0; t < 4; t++) await Promise.resolve();
    flushObs();
    // The unrelated device still reports both of its rejected scopes (validation + out-of-memory).
    expect(got.filter((r) => r.k === 'error' && r.d?.kind === 'gpu.scope')).toHaveLength(2);
    const scopeLost = got.find((r) => r.k === 'count' && r.n === 'gpu.scope-lost');
    expect(scopeLost?.k === 'count' && scopeLost.v).toBe(16);

    // 2. Uncaptured errors are reported until the device is lost, then only counted.
    got.length = 0;
    const listeners = new Map<string, (ev: Event) => void>();
    let resolveLost!: (info: GPUDeviceLostInfo) => void;
    const device = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        listeners.set(type, fn);
      },
      lost: new Promise<GPUDeviceLostInfo>((res) => {
        resolveLost = res;
      }),
    } as unknown as GPUDevice;
    watchDevice(device);
    const fire = (message: string) =>
      listeners.get('uncapturederror')?.({ error: { message } } as unknown as Event);
    fire('real validation error before loss');
    resolveLost({
      reason: 'unknown',
      message: 'A valid external Instance reference no longer exists.',
    } as GPUDeviceLostInfo);
    await Promise.resolve();
    for (let i = 0; i < 50; i++)
      fire('[Invalid CommandBuffer] is invalid due to a previous error.');
    flushObs();
    expect(got.filter((r) => r.k === 'error' && r.d?.kind === 'gpu.uncaptured')).toHaveLength(1);
    expect(got.filter((r) => r.k === 'error' && r.d?.kind === 'gpu.lost')).toHaveLength(1);
    expect(JSON.stringify(got)).not.toContain('external Instance reference');
    const after = got.find((r) => r.k === 'count' && r.n === 'gpu.uncaptured-after-lost');
    expect(after?.k === 'count' && after.v).toBe(50);
  });

  it('guards obs.count finite overflow and caps span name table at MAX_SPAN_NAMES without Uint16 wrap (#1659)', () => {
    initObs({ thread: 'sim', dev: false, sampleEvery: 1 });
    const got = capture();

    // 1. Finite increments that would overflow to Infinity keep the prior finite total.
    obs.count('big', Number.MAX_VALUE);
    obs.count('big', Number.MAX_VALUE);
    flushObs();
    const bigRec = got.find((r) => r.k === 'count' && r.n === 'big');
    expect(bigRec?.k === 'count' && bigRec.v).toBe(Number.MAX_VALUE);

    // 2. Filling MAX_SPAN_NAMES distinct span names maps further names to `obs.other` instead of wrapping to index 0.
    got.length = 0;
    for (let i = 0; i < MAX_SPAN_NAMES; i++) {
      const tok = obs.begin(`s${i}`);
      obs.end(tok);
      if ((i & 0x7ff) === 0x7ff) flushObs();
    }
    flushObs();
    got.length = 0;

    const overflowTok = obs.begin('overflow.span.name');
    obs.end(overflowTok);
    flushObs();
    const spans = got.filter((r) => r.k === 'span');
    expect(spans).toHaveLength(1);
    expect(spans[0]?.n).toBe('obs.other');
  });

  it('isolates throwing local/sink re-entrancy, unprintable Error values, and undefined GPU lost info', async () => {
    const nullProtoEvil = Object.create(null) as Record<symbol, () => string>;
    nullProtoEvil[Symbol.toPrimitive] = () => {
      throw new Error('cannot stringify');
    };
    expect(errorRecord(nullProtoEvil, undefined, 'sim')).toMatchObject({
      k: 'error',
      th: 'sim',
    });

    const throwingErr = new Error('ignored');
    Object.defineProperty(throwingErr, 'message', {
      get() {
        throw new Error('msg getter boom');
      },
    });
    expect(errorRecord(throwingErr, undefined, 'render')).toMatchObject({
      k: 'error',
      th: 'render',
      msg: 'Error: [unprintable]',
    });
    expect(errorRecord({ seed: 42n }, undefined, 'main')).toMatchObject({
      k: 'error',
      msg: '{"seed":"42"}',
    });

    // Re-entrant obs.error() inside throwing local deliver terminates cleanly without stack overflow.
    initObs({ thread: 'main', dev: false });
    let calls = 0;
    attachLocal(() => {
      calls++;
      obs.error(new Error('nested'));
      throw new Error('local deliver boom');
    });
    expect(() => obs.error(new Error('root'))).not.toThrow();
    expect(calls).toBeLessThanOrEqual(4);

    // watchDevice handles undefined device.lost info and throwing ev.error.message safely.
    stopObs();
    initObs({ thread: 'render', dev: false });
    const got = capture();
    let errorCb: ((ev: Event) => void) | undefined;
    watchDevice({
      addEventListener(_type: string, fn: (ev: Event) => void) {
        errorCb = fn;
      },
      lost: Promise.resolve(undefined as unknown as GPUDeviceLostInfo),
    } as unknown as GPUDevice);
    expect(() =>
      errorCb?.({
        error: {
          get message() {
            throw new Error('bad gpu error');
          },
        },
      } as unknown as Event),
    ).not.toThrow();
    await Promise.resolve();
    flushObs();
    expect(got.some((r) => r.k === 'error' && r.d?.kind === 'gpu.uncaptured')).toBe(true);
    expect(got.some((r) => r.k === 'error' && r.d?.kind === 'gpu.lost')).toBe(true);
  });

  it('suppresses post-teardown device.lost and uncaptured cascades after markDeviceDestroyed (#5942)', async () => {
    initObs({ thread: 'render', dev: false, sampleEvery: 1 });
    const got = capture();
    const listeners = new Map<string, (ev: Event) => void>();
    let resolveLost!: (info: GPUDeviceLostInfo) => void;
    const rejectScopes: Array<(err: unknown) => void> = [];
    const device = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        listeners.set(type, fn);
      },
      pushErrorScope() {},
      popErrorScope: () =>
        new Promise<GPUError | null>((_res, rej) => {
          rejectScopes.push(rej);
        }),
      lost: new Promise<GPUDeviceLostInfo>((res) => {
        resolveLost = res;
      }),
    } as unknown as GPUDevice;

    watchDevice(device);
    gpuErrorScope(device, 'teardown-scope', () => {});
    markDeviceDestroyed(device);

    listeners.get('uncapturederror')?.({
      error: { message: '[Invalid Texture] is invalid due to a previous error.' },
    } as unknown as Event);
    for (const rej of rejectScopes) rej(new Error('scope rejected during device destroy'));
    resolveLost({
      reason: 'unknown',
      message: 'A valid external Instance reference no longer exists.',
    } as GPUDeviceLostInfo);
    for (let i = 0; i < 4; i++) await Promise.resolve();
    flushObs();

    expect(got.filter((r) => r.k === 'error')).toHaveLength(0);
    expect(got.some((r) => r.k === 'event' && r.n === 'gpu.destroyed')).toBe(true);
    const afterLost = got.find((r) => r.k === 'count' && r.n === 'gpu.uncaptured-after-lost');
    expect(afterLost?.k === 'count' && afterLost.v).toBe(1);
    const scopeLost = got.find((r) => r.k === 'count' && r.n === 'gpu.scope-lost');
    expect(scopeLost?.k === 'count' && scopeLost.v).toBe(2);
  });
});

describe('recorder flush depth', () => {
  it('starts from a clean depth after stopObs() runs inside a flush (#2179 review)', () => {
    // stopObs() inside a deliver callback zeroes the depth, then the outer flush's finally
    // takes it to -1. initObs() must reset it, or the nesting cap rises by one.
    initObs({ thread: 'main', dev: false });
    attachLocal(() => stopObs());
    obs.count('teardown', 1);
    flushObs();

    initObs({ thread: 'main', dev: false });
    let depth = 0;
    let maxDepth = 0;
    attachLocal(() => {
      depth++;
      maxDepth = Math.max(maxDepth, depth);
      obs.count('nested', 1);
      flushObs();
      depth--;
    });
    obs.count('root', 1);
    flushObs();
    // MAX_FLUSH_DEPTH (recorder.ts) is 4 nested deliveries.
    expect(maxDepth).toBe(4);
  });
});
