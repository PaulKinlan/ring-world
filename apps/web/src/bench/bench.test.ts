import type { MainToSim, ObsContext, ObsRecord, SimToMain } from '@arcward/core';
import type { Hub, Sink } from '@arcward/obs';
import type { Channel } from '@arcward/transport';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { BenchCollector, isSoftwareAdapterInfo } from './collect.ts';
import { runBench } from './harness.ts';
import { BUILTIN_BENCH_SCENES, resolveBenchScene, scaleKeyframes } from './scenes.ts';

const ctx: ObsContext = {
  build: 'test',
  gen: '1-dev',
  address: 'seed:00000000000000ff',
  quality: 'high',
  gpu: 'Apple M3',
  session: 's1',
};

it('reports the first Great Ring weather plan separately from repeat plans', async () => {
  const createEnv = vi.fn(() => ({}));
  let calls = 0;
  const plan = vi.fn((_input: unknown) => ({
    computeTimeMs: calls++ === 0 ? 110 : 2,
    sampleCount: 62,
    options: [{ verifiedCoverage: 'sampled-coarse', forecastStatus: 'beyond-horizon' }],
  }));
  vi.doMock('../ring-atlas/journey-planner.ts', () => ({
    createDefaultJourneyEnvironment: createEnv,
    planJourney: plan,
    MAX_TOTAL_PLAN_SAMPLES: 100,
  }));
  const { measureGreatJourney } = await import('./great-journey.ts');
  vi.doUnmock('../ring-atlas/journey-planner.ts');
  const collector = new BenchCollector();
  collector.write(measureGreatJourney(), ctx);
  const { threads } = collector.summary({
    scene: 'great-journey',
    address: '/r/ring-great',
    quality: 'low',
    durationS: 1,
    elapsedMs: 1000,
  });
  expect(createEnv).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ ringClass: 'great' }),
    ['weather'],
  );
  expect(plan.mock.calls.every(([input]) => input === plan.mock.calls[0]?.[0])).toBe(true);
  expect(threads['journey.cold']).toMatchObject({ count: 1, p95: 110 });
  expect(threads['journey.warm']).toMatchObject({ count: 20, p95: 2 });
});

describe('BenchCollector', () => {
  it('uses coarse GPU events without overwriting local ready data and reports bounded failures', () => {
    const c = new BenchCollector();
    const gpu = {
      k: 'event',
      n: 'gpu',
      th: 'render',
      t: 1,
      d: { vendor: 'unknown', isSoftware: true, timestamps: true, maxBindGroups: '4' },
    } as const;
    const meta = {
      scene: 'boot',
      address: '/',
      quality: 'low',
      durationS: 1,
      elapsedMs: 1000,
    } as const;
    c.write([gpu], ctx);
    expect(c.summary(meta)).toMatchObject({
      timestamps: true,
      isSoftwareAdapter: true,
      adapter: { vendor: 'unknown' },
    });
    const local = {
      vendor: 'Google',
      architecture: 'swiftshader',
      device: 'local',
      description: 'Software',
    };
    c.recordAdapter(local);
    c.write(
      [
        gpu,
        {
          k: 'event',
          n: 'render.fatal',
          th: 'main',
          t: 2,
          d: { category: 'device-create', reason: 'device-create' },
        },
      ],
      ctx,
    );
    expect(c.summary(meta)).toMatchObject({
      adapter: local,
      errors: ['[render] fatal: device-create'],
    });
  });

  it('merges window histograms conservatively (worst-window p95/p99/max) and captures spans/counts/errors', () => {
    const c = new BenchCollector();
    c.recordAdapter({ vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' }, [
      'timestamp-query',
    ]);
    const records: ObsRecord[] = [
      {
        k: 'hist',
        n: 'render.frame',
        th: 'render',
        t: 1000,
        count: 100,
        p50: 1.0,
        p95: 2.0,
        p99: 3.0,
        max: 4.0,
      },
      {
        k: 'hist',
        n: 'render.frame',
        th: 'render',
        t: 6000,
        count: 300,
        p50: 2.0,
        p95: 4.0,
        p99: 5.0,
        max: 7.5,
      },
      {
        k: 'hist',
        n: 'gpu.sky',
        th: 'render',
        t: 6000,
        count: 200,
        p50: 0.5,
        p95: 0.9,
        p99: 1.1,
        max: 1.4,
      },
      {
        k: 'hist',
        n: 'sim.tickMs',
        th: 'sim',
        t: 6000,
        count: 300,
        p50: 0.2,
        p95: 0.4,
        p99: 0.6,
        max: 0.9,
      },
      { k: 'span', n: 'render.encode', th: 'render', t0: 100, d: 0.4 },
      { k: 'span', n: 'render.encode', th: 'render', t0: 116, d: 0.8 },
      { k: 'count', n: 'tiles.uploaded', th: 'render', t: 6000, v: 5 },
      { k: 'count', n: 'tiles.uploaded', th: 'render', t: 7000, v: 7 },
      { k: 'event', n: 'first-frame', th: 'main', t: 500, d: { ms: 245.6 } },
      { k: 'error', th: 'render', t: 6100, msg: 'sample warning' },
    ];
    c.write(records, ctx);

    const s = c.summary({
      scene: 'great-noon-walk',
      address: '/r/amber-hollow?class=great&t=0.5',
      quality: 'high',
      durationS: 10,
      elapsedMs: 10_200,
    });

    expect(s.isSoftwareAdapter).toBe(false);
    expect(s.timestamps).toBe(true);
    expect(s.firstFrameMs).toBe(245.6);
    expect(s.threads['render.frame']).toEqual({
      count: 400,
      p50: 2,
      p95: 4,
      p99: 5,
      max: 7.5,
    });
    expect(s.threads['sim.tickMs']).toEqual({
      count: 300,
      p50: 0.2,
      p95: 0.4,
      p99: 0.6,
      max: 0.9,
    });
    expect(s.passes['gpu.sky']).toEqual({
      count: 200,
      p50: 0.5,
      p95: 0.9,
      p99: 1.1,
      max: 1.4,
    });
    // Fallback to spans when no hist arrived for render.encode.
    expect(s.passes['render.encode']).toEqual({
      count: 2,
      p50: 0.4,
      p95: 0.8,
      p99: 0.8,
      max: 0.8,
    });
    expect(s.counts['render:tiles.uploaded']).toBe(12);
    expect(s.errors).toEqual(['[render] sample warning']);
  });

  it('counts the frame interval as a whole-frame metric, not a render phase (#267)', () => {
    const c = new BenchCollector();
    c.write(
      [
        {
          k: 'hist',
          n: 'render.interval',
          th: 'render',
          t: 6000,
          count: 300,
          p50: 16.7,
          p95: 16.9,
          p99: 33.4,
          max: 50.1,
        },
      ],
      ctx,
    );
    const s = c.summary({
      scene: 'great-noon-walk',
      address: '/r/amber-hollow?class=great&t=0.5',
      quality: 'high',
      durationS: 10,
      elapsedMs: 10_200,
    });
    expect(s.threads['render.interval']).toEqual({
      count: 300,
      p50: 16.7,
      p95: 16.9,
      p99: 33.4,
      max: 50.1,
    });
    expect(s.passes['render.interval']).toBeUndefined();
  });

  it('never averages down tail regressions across two unequal 5s windows', () => {
    const c = new BenchCollector();
    c.write(
      [
        {
          k: 'hist',
          n: 'gpu.sky',
          th: 'render',
          t: 5000,
          count: 300,
          p50: 1,
          p95: 1,
          p99: 1,
          max: 1,
        },
        {
          k: 'hist',
          n: 'gpu.sky',
          th: 'render',
          t: 10_000,
          count: 300,
          p50: 100,
          p95: 100,
          p99: 100,
          max: 100,
        },
      ],
      ctx,
    );
    const s = c.summary({
      scene: 'great-noon-walk',
      address: '/r/amber-hollow?class=great&t=0.5',
      quality: 'high',
      durationS: 10,
      elapsedMs: 10_000,
    });
    expect(s.passes['gpu.sky']).toEqual({
      count: 600,
      p50: 100,
      p95: 100,
      p99: 100,
      max: 100,
    });
  });

  it('identifies software adapters accurately', () => {
    expect(
      isSoftwareAdapterInfo({
        vendor: 'google',
        architecture: '',
        description: 'SwiftShader Device',
      }),
    ).toBe(true);
    expect(
      isSoftwareAdapterInfo({
        vendor: 'mesa',
        architecture: '',
        description: 'llvmpipe (LLVM 17)',
      }),
    ).toBe(true);
    expect(isSoftwareAdapterInfo({ vendor: '', architecture: '', description: '' })).toBe(true);
    expect(
      isSoftwareAdapterInfo({ vendor: 'apple', architecture: 'metal-3', description: 'Apple M3' }),
    ).toBe(false);
  });

  it('ignores non-finite hist, span, count, and firstFrame samples', () => {
    const c = new BenchCollector();
    c.recordFirstFrame(Number.NaN);
    c.recordFirstFrame(-5);
    c.recordFirstFrame(42.5);
    c.write(
      [
        {
          k: 'hist',
          n: 'gpu.sky',
          th: 'render',
          t: 1000,
          count: Number.POSITIVE_INFINITY,
          p50: Number.NaN,
          p95: 1,
          p99: 1,
          max: 1,
        },
        {
          k: 'hist',
          n: 'gpu.sky',
          th: 'render',
          t: 2000,
          count: 10,
          p50: 1.5,
          p95: 2.0,
          p99: 2.5,
          max: 3.0,
        },
        { k: 'span', n: 'sim.tick', th: 'sim', t0: 2000, d: Number.NaN },
        { k: 'span', n: 'sim.tick', th: 'sim', t0: 2001, d: 0.4 },
        { k: 'count', n: 'render.rebase', th: 'render', t: 2000, v: Number.NaN },
        { k: 'count', n: 'render.rebase', th: 'render', t: 2001, v: 2 },
      ],
      ctx,
    );
    const s = c.summary({
      scene: 'great-noon-walk',
      address: '/r/amber-hollow?class=great&t=0.5',
      quality: 'high',
      durationS: 10,
      elapsedMs: 10_000,
    });
    expect(s.firstFrameMs).toBe(42.5);
    expect(s.passes['gpu.sky']).toEqual({ count: 10, p50: 1.5, p95: 2, p99: 2.5, max: 3 });
    expect(s.threads['sim.tick']).toEqual({ count: 1, p50: 0.4, p95: 0.4, p99: 0.4, max: 0.4 });
    expect(s.counts['render:render.rebase']).toBe(2);
  });

  it('rejects prototype scene names, guards nullish adapter/collector inputs, and isolates throwing hist listeners', () => {
    expect(resolveBenchScene('toString')).toBeNull();
    expect(resolveBenchScene('constructor')).toBeNull();
    expect(resolveBenchScene('great-noon-walk', '?benchDuration=999999')?.durationS).toBe(3600);
    expect(scaleKeyframes(null as never, 10)).toEqual([]);

    expect(isSoftwareAdapterInfo(null as never)).toBe(true);
    expect(isSoftwareAdapterInfo([] as never)).toBe(true);

    const c = new BenchCollector();
    c.onHistFlush(() => {
      throw new Error('listener boom');
    });
    expect(() => c.recordAdapter(null as never, null as never)).not.toThrow();
    expect(() => c.write(null as never, ctx)).not.toThrow();
    expect(() =>
      c.write(
        [
          null as never,
          {
            k: 'hist',
            n: 'gpu.sky',
            th: 'render',
            t: 1,
            count: 5,
            p50: 1,
            p95: 2,
            p99: 3,
            max: 4,
          },
        ],
        ctx,
      ),
    ).not.toThrow();
  });
});

describe('runBench cancellation', () => {
  it('rejects the pending promise immediately when stop() is called during pathDone wait', async () => {
    const sinks = new Set<Sink>();
    const fakeHub = {
      telemetry: false,
      ctx,
      setContext() {},
      addSink(s: Sink) {
        sinks.add(s);
      },
      removeSink(s: Sink) {
        sinks.delete(s);
      },
      addPort() {},
      flush() {},
      stop() {},
    } as unknown as Hub;

    const fakeSim = {
      send() {},
      on() {
        return () => {};
      },
    } as unknown as Channel<SimToMain, MainToSim>;

    const fakeApp = {
      hub: fakeHub,
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      spec: undefined,
      flags: [],
      shared: true,
      render: undefined,
      sim: fakeSim,
      started: Promise.resolve(true),
      firstFrame: Promise.resolve(10),
      stop() {},
    } as unknown as App;

    const scene = BUILTIN_BENCH_SCENES['great-noon-walk'];
    expect(scene).toBeDefined();
    const handle = runBench(fakeApp, scene as NonNullable<typeof scene>);
    // Wait a microtask so runBench advances into the pathDone wait.
    await Promise.resolve();
    await Promise.resolve();
    handle.stop();
    await expect(handle.promise).rejects.toThrow('benchmark stopped');
    expect(sinks.size).toBe(0);
  });
});

describe('runBench ring swaps', () => {
  it('restarts the path in the new world and drops earlier samples when a ring swap ends it', async () => {
    const sinks = new Set<Sink>();
    const fakeHub = {
      telemetry: false,
      ctx,
      setContext() {},
      addSink(s: Sink) {
        sinks.add(s);
      },
      removeSink(s: Sink) {
        sinks.delete(s);
      },
      addPort() {},
      flush() {},
      stop() {},
    } as unknown as Hub;

    const sent: MainToSim[] = [];
    const pathDoneListeners = new Set<() => void>();
    const fakeSim = {
      send(m: MainToSim) {
        sent.push(m);
      },
      on(type: string, fn: () => void) {
        if (type !== 'pathDone') return () => {};
        pathDoneListeners.add(fn);
        return () => pathDoneListeners.delete(fn);
      },
    } as unknown as Channel<SimToMain, MainToSim>;
    const ringListeners = new Set<() => void>();

    const fakeApp = {
      hub: fakeHub,
      address: { ring: 'amber-hollow', overrides: {}, flags: [] },
      spec: undefined,
      flags: [],
      shared: true,
      render: undefined,
      sim: fakeSim,
      started: Promise.resolve(true),
      firstFrame: Promise.resolve(10),
      setQuality() {},
      onRingChange(fn: () => void) {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
      stop() {},
    } as unknown as App;

    const scene = BUILTIN_BENCH_SCENES['great-noon-walk'];
    expect(scene).toBeDefined();
    const handle = runBench(fakeApp, scene as NonNullable<typeof scene>, { settleMs: 0 });
    const followPaths = () => sent.filter((m) => m.type === 'followPath').length;
    await vi.waitFor(() => expect(followPaths()).toBe(1));

    const hist = (n: string): ObsRecord => ({
      k: 'hist',
      n,
      th: 'render',
      t: 1000,
      count: 10,
      p50: 1,
      p95: 2,
      p99: 3,
      max: 4,
    });
    for (const s of sinks) s.write([hist('gpu.before-swap')], ctx);
    for (const fn of [...ringListeners]) fn();
    expect(followPaths()).toBe(2);
    for (const s of sinks) s.write([hist('gpu.after-swap')], ctx);
    for (const fn of [...pathDoneListeners]) fn();

    const result = await handle.promise;
    expect(Object.keys(result.hists)).toEqual(['render:gpu.after-swap']);
    expect(ringListeners.size).toBe(0);
  });
});

describe('bench scenes', () => {
  it('defines all four M1 scenes with ascending keyframes', () => {
    expect(Object.keys(BUILTIN_BENCH_SCENES).sort()).toEqual([
      'great-dusk-climb',
      'great-noon-walk',
      'orbital-sunset-pan',
      'small-ring-arch',
    ]);
    for (const s of Object.values(BUILTIN_BENCH_SCENES)) {
      expect(s.keyframes.length).toBeGreaterThanOrEqual(2);
      expect(s.keyframes[0]?.atS).toBe(0);
      expect(s.keyframes[s.keyframes.length - 1]?.atS).toBe(s.durationS);
    }
  });

  it('scales keyframe timing proportionally for short CI runs', () => {
    const base = BUILTIN_BENCH_SCENES['great-noon-walk'];
    expect(base).toBeDefined();
    const scaled = scaleKeyframes(base?.keyframes ?? [], 6);
    expect(scaled[0]?.atS).toBe(0);
    expect(scaled[scaled.length - 1]?.atS).toBe(6);
    expect(scaled[2]?.atS).toBe(3);

    const resolved = resolveBenchScene(
      'great-noon-walk',
      '?bench=great-noon-walk&benchDuration=6&quality=low',
    );
    expect(resolved?.durationS).toBe(6);
    expect(resolved?.quality).toBe('low');
    expect(resolved?.keyframes[resolved.keyframes.length - 1]?.atS).toBe(6);

    const infScaled = scaleKeyframes(base?.keyframes ?? [], Number.POSITIVE_INFINITY);
    expect(infScaled.every((k) => Number.isFinite(k.atS))).toBe(true);
    expect(infScaled[infScaled.length - 1]?.atS).toBe(base?.durationS);
  });

  it('tracks summed gpu.* totals and initial vs settled render.size across dynres steps (#4575)', () => {
    const c = new BenchCollector();
    c.recordAdapter({ vendor: 'apple', architecture: 'metal-3', description: 'Apple GPU' }, [
      'timestamp-query',
    ]);
    c.recordFirstFrame(15);
    c.write(
      [
        {
          k: 'event',
          n: 'render.size',
          th: 'render',
          t: 10,
          d: { ow: 2880, oh: 1800, iw: 2429, ih: 1518, quality: 'hero', cap: true },
        },
        {
          k: 'event',
          n: 'render.size',
          th: 'render',
          t: 200,
          d: { ow: 2880, oh: 1800, iw: 2160, ih: 1350, quality: 'hero', cap: true },
        },
        {
          k: 'hist',
          n: 'gpu.sky',
          th: 'render',
          t: 200,
          count: 10,
          p50: 0.4,
          p95: 0.7,
          p99: 0.8,
          max: 0.9,
        },
        {
          k: 'hist',
          n: 'gpu.terrain',
          th: 'render',
          t: 200,
          count: 10,
          p50: 1.6,
          p95: 2.3,
          p99: 2.5,
          max: 2.8,
        },
      ],
      ctx,
    );
    const s = c.summary({
      scene: 'macbook-great-bare-high',
      address: '/r/amber-hollow?class=great&t=0.5',
      quality: 'high',
      durationS: 6,
      elapsedMs: 6_000,
    });
    expect(s.gpuSumP50Ms).toBe(2);
    expect(s.gpuSumP95Ms).toBe(3);
    expect(s.renderSize).toEqual({
      outputWidth: 2880,
      outputHeight: 1800,
      initialInternalWidth: 2429,
      initialInternalHeight: 1518,
      settledInternalWidth: 2160,
      settledInternalHeight: 1350,
      capPixels: true,
      changes: 2,
    });
  });
});
