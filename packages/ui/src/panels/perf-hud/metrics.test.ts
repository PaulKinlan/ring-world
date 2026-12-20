import {
  FRAME_BUDGET_MS,
  FRAME_INTERVAL_METRIC,
  frameMetric,
  gpuPassMetric,
  memMetric,
  type ObsRecord,
  renderPhaseMetric,
  tickMetric,
  tilesMetric,
  UI_UPDATE_METRIC,
} from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { FrameRing, MAX_FRAME_RING_CAPACITY } from './frames.ts';
import {
  budgetStatus,
  buildPerfSnapshot,
  frameIntervalStatus,
  groupMetrics,
  MAX_METRIC_STORE_ENTRIES,
  METRIC_STALE_MS,
  MetricStore,
  metricBudgetStatus,
} from './metrics.ts';

const hist = (th: ObsRecord['th'], n: string, p95: number, t = 1000): ObsRecord => ({
  k: 'hist',
  n,
  th,
  t,
  count: 10,
  p50: p95 / 2,
  p95,
  p99: p95,
  max: p95,
});

describe('groupMetrics', () => {
  it('sorts records into threads, passes, phases and counters via core classifyMetric', () => {
    const s = new MetricStore();
    s.add([
      hist('main', frameMetric('main'), 1.1),
      hist('render', frameMetric('render'), 2),
      hist('render', FRAME_INTERVAL_METRIC, 16.7),
      hist('sim', tickMetric('sim'), 1),
      hist('main', UI_UPDATE_METRIC, 0.1),
      hist('render', gpuPassMetric('sky'), 1.2),
      hist('render', gpuPassMetric('terrain'), 3),
      hist('render', renderPhaseMetric('cull'), 0.4),
      hist('main', 'main.loaf', 30),
      // Wrong-thread whole-frame metric must be ignored (strict classifyMetric rule).
      hist('main', frameMetric('render'), 5),
      hist('main', FRAME_INTERVAL_METRIC, 16.7),
      { k: 'count', n: tilesMetric('queue'), th: 'render', t: 1000, v: 12 },
      { k: 'count', n: memMetric('ua.bytes'), th: 'main', t: 1000, v: 2e8 },
      { k: 'count', n: 'resource.bytes', th: 'main', t: 1000, v: 5 },
    ]);
    const g = groupMetrics(s, 2000);
    expect(g.threads.map((r) => [r.label, r.budget])).toEqual([
      ['frame interval', FRAME_BUDGET_MS.total],
      ['main', FRAME_BUDGET_MS.mainThread],
      ['render', FRAME_BUDGET_MS.renderCpu],
      ['sim', FRAME_BUDGET_MS.sim],
      ['ui', FRAME_BUDGET_MS.ui],
    ]);
    expect(g.passes.map((r) => r.label)).toEqual(['sky', 'terrain']);
    expect(g.passes[0]?.budget).toBe(FRAME_BUDGET_MS.gpu);
    expect(g.phases.map((r) => r.label)).toEqual(['cull']);
    expect(g.counters).toEqual([
      { label: 'mem.ua.bytes', value: 2e8, bytes: true },
      { label: 'tiles.queue (render)', value: 12, bytes: false },
    ]);
  });

  it('keeps the latest value and drops stale rows', () => {
    const s = new MetricStore();
    expect(s.add([{ k: 'event', n: 'boot.obs', th: 'main', t: 1000 }])).toBe(false);
    expect(s.nextPruneTime()).toBe(Number.POSITIVE_INFINITY);
    expect(s.add([hist('render', gpuPassMetric('sky'), 1, 1000)])).toBe(true);
    // Non-finite prune timestamp leaves store untouched rather than corrupting state.
    s.prune(Number.NaN);
    expect(groupMetrics(s, 1000).passes.length).toBe(1);
    expect(s.nextPruneTime()).toBe(1000 + METRIC_STALE_MS);
    expect(s.add([hist('render', gpuPassMetric('sky'), 2, 2000)])).toBe(true);
    expect(s.nextPruneTime()).toBe(2000 + METRIC_STALE_MS);
    expect(groupMetrics(s, 2000).passes[0]?.p95).toBe(2);
    expect(groupMetrics(s, 2000 + METRIC_STALE_MS + 1).passes).toEqual([]);
    expect(s.nextPruneTime()).toBe(Number.POSITIVE_INFINITY);
  });

  it('classifies ok, warn and over budget thresholds', () => {
    expect(budgetStatus(0.5, 2)).toBe('ok');
    expect(budgetStatus(1.6, 2)).toBe('ok');
    expect(budgetStatus(1.61, 2)).toBe('warn');
    expect(budgetStatus(2.0, 2)).toBe('warn');
    expect(budgetStatus(2.01, 2)).toBe('over');
    expect(budgetStatus(1, 0)).toBe('ok');
  });

  it('uses vsync-aware 60 Hz tolerance for frame interval while keeping work-time bars strict (#1155)', () => {
    const total = FRAME_BUDGET_MS.total; // 16.6 ms
    // Locked 60 Hz (16.67 ms) + normal rAF jitter (16.7–18.26 ms) must stay OK.
    expect(frameIntervalStatus(16.6, total)).toBe('ok');
    expect(frameIntervalStatus(16.7, total)).toBe('ok');
    expect(frameIntervalStatus(17.8, total)).toBe('ok');
    expect(frameIntervalStatus(total * 1.1, total)).toBe('ok');
    // Moderate hitch (1.1x..1.5x) warns; severe drop (> 1.5x, < 40 fps) is over.
    expect(frameIntervalStatus(total * 1.11, total)).toBe('warn');
    expect(frameIntervalStatus(total * 1.5, total)).toBe('warn');
    expect(frameIntervalStatus(total * 1.51, total)).toBe('over');
    // Non-finite / zero budget guards stay ok.
    expect(frameIntervalStatus(Number.NaN, total)).toBe('ok');
    expect(frameIntervalStatus(17, 0)).toBe('ok');

    // Dispatcher applies vsync tolerance strictly to FRAME_INTERVAL_METRIC only.
    expect(metricBudgetStatus(FRAME_INTERVAL_METRIC, 17.8, total)).toBe('ok');
    expect(metricBudgetStatus(frameMetric('render'), 3.1, FRAME_BUDGET_MS.renderCpu)).toBe('over');

    // Both groupMetrics() and buildPerfSnapshot() report OK at locked 60 Hz (17.2 ms).
    const s = new MetricStore();
    s.add([
      hist('render', FRAME_INTERVAL_METRIC, 17.2, 1000),
      hist('render', frameMetric('render'), 3.1, 1000),
    ]);
    const g = groupMetrics(s, 2000);
    const intervalRow = g.threads.find((r) => r.label === 'frame interval');
    const renderRow = g.threads.find((r) => r.label === 'render');
    expect(intervalRow?.status).toBe('ok');
    expect(renderRow?.status).toBe('over');

    const snap = buildPerfSnapshot(
      s,
      {
        address: {
          ring: 'test-ring',
          sector: 'moss',
          x: 0,
          y: 0,
          t: 0.5,
          look: [0, 0],
          overrides: {},
          flags: [],
        },
      },
      { origin: 'https://arcward.example' },
      new FrameRing(2),
      2000,
    );
    expect(snap.histograms[FRAME_INTERVAL_METRIC]?.status).toBe('ok');
    expect(snap.histograms[frameMetric('render')]?.status).toBe('over');
  });
});

describe('FrameRing', () => {
  it('keeps the newest frames in order', () => {
    const r = new FrameRing(3);
    for (const v of [1, 2, 3, 4, 5]) r.push(v);
    expect([r.at(0), r.at(1), r.at(2)]).toEqual([3, 4, 5]);
    expect(r.stats()).toEqual({ count: 3, mean: 4, max: 5 });
  });

  it('ignores NaN, Infinity, and negative durations (#580)', () => {
    const r = new FrameRing(4);
    r.push(Number.NaN);
    r.push(Number.POSITIVE_INFINITY);
    r.push(-10);
    expect(r.stats()).toEqual({ count: 0, mean: 0, max: 0 });
    r.push(16);
    expect(r.stats()).toEqual({ count: 1, mean: 16, max: 16 });
  });
});

describe('non-finite metric guards (#580)', () => {
  it('skips non-finite histograms, counters, and timestamps in MetricStore', () => {
    const s = new MetricStore();
    expect(
      s.add([
        hist('render', gpuPassMetric('sky'), Number.NaN, 1000),
        hist('render', gpuPassMetric('terrain'), Number.POSITIVE_INFINITY, 1000),
        hist('render', gpuPassMetric('water'), 2, Number.NaN),
        {
          k: 'hist',
          n: gpuPassMetric('clouds'),
          th: 'render',
          t: 1000,
          count: Number.NaN,
          p50: 0.5,
          p95: 1.0,
          p99: 1.0,
          max: 1.0,
        },
        {
          k: 'hist',
          n: gpuPassMetric('ambient'),
          th: 'render',
          t: 1000,
          count: -5,
          p50: 0.5,
          p95: 1.0,
          p99: 1.0,
          max: 1.0,
        },
        { k: 'count', n: tilesMetric('queue'), th: 'render', t: 1000, v: Number.NaN },
      ]),
    ).toBe(false);
    expect(groupMetrics(s, 2000)).toEqual({ threads: [], passes: [], phases: [], counters: [] });
    expect(budgetStatus(Number.NaN, 16)).toBe('ok');
    expect(budgetStatus(16, Number.NaN)).toBe('ok');

    const badNowSnap = buildPerfSnapshot(
      s,
      {
        address: {
          ring: 'test-ring',
          sector: 'moss',
          x: 0,
          y: 0,
          t: 0.5,
          look: [0, 0],
          overrides: {},
          flags: [],
        },
      },
      { origin: 'https://arcward.example' },
      new FrameRing(2),
      Number.NaN,
    );
    expect(Number.isNaN(Date.parse(badNowSnap.capturedAt))).toBe(false);
  });
});

describe('shared names', () => {
  it('uses the core helpers, and ignores a whole-thread name from the wrong thread', () => {
    const s = new MetricStore();
    s.add([
      hist('render', frameMetric('render'), 2),
      hist('sim', tickMetric('sim'), 1),
      hist('main', UI_UPDATE_METRIC, 0.2),
      hist('render', gpuPassMetric('sky'), 1),
      hist('render', renderPhaseMetric('cull'), 0.3),
      hist('sim', 'render.frame', 9),
      { k: 'count', n: tilesMetric('queue'), th: 'render', t: 1000, v: 4 },
      { k: 'count', n: memMetric('ua.bytes'), th: 'main', t: 1000, v: 1e8 },
    ]);
    const g = groupMetrics(s, 2000);
    expect(g.threads.map((r) => r.label)).toEqual(['render', 'sim', 'ui']);
    expect(g.passes.map((r) => r.label)).toEqual(['sky']);
    expect(g.phases.map((r) => r.label)).toEqual(['cull']);
    expect(g.counters.map((c) => [c.label, c.bytes])).toEqual([
      ['mem.ua.bytes', true],
      ['tiles.queue (render)', false],
    ]);
  });

  it('captures adapter + quality metadata and builds perf snapshots (#288)', () => {
    const s = new MetricStore();
    const frames = new FrameRing(4);
    frames.push(16.5);
    frames.push(16.7);
    expect(
      s.add([
        {
          k: 'event',
          n: 'gpu',
          th: 'render',
          t: 1000,
          d: { vendor: 'apple', isSoftware: false, maxBindGroups: '4', timestamps: true },
        },
        { k: 'event', n: 'quality.start', th: 'main', t: 1000, d: { quality: 'low' } },
      ]),
    ).toBe(false);
    expect(
      s.add([
        hist('render', gpuPassMetric('atmosphere'), 1.4, 2000),
        hist('main', frameMetric('main'), 1.2, 2000),
        hist('render', frameMetric('render'), 2.5, 2000),
        { k: 'count', n: tilesMetric('queue'), th: 'render', t: 2000, v: 9 },
      ]),
    ).toBe(true);

    const snap = buildPerfSnapshot(
      s,
      {
        address: {
          ring: 'test-ring',
          sector: 'moss',
          x: 0,
          y: 0,
          t: 0.5,
          look: [0, 0],
          overrides: {},
          flags: [],
        },
      },
      { origin: 'https://arcward.example' },
      frames,
      2000,
      4096,
    );
    expect(snap.url).toContain('https://arcward.example/r/test-ring');
    expect(snap.adapter).toEqual({
      vendor: 'apple',
      isSoftware: false,
      maxBindGroups: '4',
      timestamps: true,
    });
    expect(snap.quality).toBe('low');
    expect(snap.mainThread.count).toBe(2);
    expect(snap.histograms['gpu.atmosphere']?.p95).toBe(1.4);
    expect(snap.histograms['gpu.atmosphere']?.budgetMs).toBe(FRAME_BUDGET_MS.gpu);
    expect(snap.counters['tiles.queue (render)']?.value).toBe(9);
    expect(snap.counters['mem.jsHeap.main']?.value).toBe(4096);

    frames.clear();
    expect(frames.length).toBe(0);
    expect(frames.stats()).toEqual({ count: 0, mean: 0, max: 0 });
  });

  it('guards degenerate FrameRing capacities/indices and nullish MetricStore inputs', () => {
    for (const badCap of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const ring = new FrameRing(badCap);
      expect(ring.capacity).toBe(1);
      ring.push(12);
      expect(ring.length).toBe(1);
      expect(ring.at(0)).toBe(12);
      expect(ring.at(-1)).toBe(0);
      expect(ring.at(1)).toBe(0);
      expect(ring.at(Number.NaN)).toBe(0);
    }

    const s = new MetricStore();
    expect(s.add(null as unknown as readonly ObsRecord[])).toBe(false);
    expect(
      s.add([
        null as unknown as ObsRecord,
        {
          k: 'event',
          n: 'gpu',
          th: 'render',
          t: 1000,
          d: ['bad'] as unknown as Record<string, unknown>,
        },
        {
          k: 'event',
          n: 'quality.start',
          th: 'main',
          t: 1000,
          d: null as unknown as Record<string, unknown>,
        },
      ]),
    ).toBe(false);
    expect(s.adapter).toBeNull();
    expect(s.quality).toBeNull();

    const snap = buildPerfSnapshot(
      s,
      { address: { ring: 'test', overrides: {}, flags: [] } },
      { origin: 'https://arcward.example' },
      new FrameRing(2),
      1000,
    );
    expect(Object.getPrototypeOf(snap.histograms)).toBeNull();
    expect(Object.getPrototypeOf(snap.counters)).toBeNull();
  });

  it('caps FrameRing capacity & Float32 overflow, bounds MetricStore cardinality, and validates own-property quality & http(s) origins', () => {
    const capped = new FrameRing(1e12);
    expect(capped.capacity).toBe(MAX_FRAME_RING_CAPACITY);
    capped.push(1e39); // overflows Float32 to Infinity -> must be ignored
    expect(capped.stats()).toEqual({ count: 0, mean: 0, max: 0 });
    capped.push(8.5);
    expect(capped.stats()).toEqual({ count: 1, mean: 8.5, max: 8.5 });

    const s = new MetricStore();
    // Prototype-inherited quality/tier must be ignored, while own sanitized quality is accepted.
    const inheritedData = Object.create({ quality: 'evil' }) as Record<string, unknown>;
    s.add([{ k: 'event', n: 'quality.start', th: 'main', t: 1000, d: inheritedData }]);
    expect(s.quality).toBeNull();
    s.add([
      { k: 'event', n: 'quality.start', th: 'main', t: 1000, d: { quality: 'high\u0000\u001b' } },
    ]);
    expect(s.quality).toBe('high');

    // MetricStore caps distinct keys at MAX_METRIC_STORE_ENTRIES while still updating existing keys.
    const flood: ObsRecord[] = [];
    for (let i = 0; i < MAX_METRIC_STORE_ENTRIES + 25; i++) {
      flood.push(hist('render', gpuPassMetric(`pass${i}`), 1.0, 1000));
    }
    s.add(flood);
    expect(s.hists.size).toBe(MAX_METRIC_STORE_ENTRIES);
    expect(s.add([hist('render', gpuPassMetric('pass0'), 2.5, 1100)])).toBe(true);
    expect(s.hists.get('render\u0000gpu.pass0')?.p95).toBe(2.5);

    // Non-http(s) origin falls back to canonical relative path, and negative jsHeapBytes is ignored.
    const snap = buildPerfSnapshot(
      s,
      { address: { ring: 'test', overrides: {}, flags: [] } },
      { origin: 'javascript:alert(1)' },
      capped,
      1100,
      -512,
    );
    expect(snap.url).toBe('/r/test');
    expect(snap.counters['mem.jsHeap.main']).toBeUndefined();

    // Prototype-inherited & array records are ignored by MetricStore.add, and array address degrades to '/'.
    const inheritedHist = Object.create(hist('render', gpuPassMetric('leaked'), 1.0, 1200));
    const arrayHist = Object.assign([], hist('render', gpuPassMetric('arr'), 1.0, 1200));
    expect(s.add([inheritedHist, arrayHist as unknown as ObsRecord])).toBe(false);
    expect(s.hists.has('render\u0000gpu.leaked')).toBe(false);
    expect(s.hists.has('render\u0000gpu.arr')).toBe(false);
    const arrayAddrSnap = buildPerfSnapshot(
      s,
      { address: [] as unknown as Parameters<typeof buildPerfSnapshot>[1]['address'] },
      { origin: 'https://arcward.example' },
      capped,
      1200,
    );
    expect(arrayAddrSnap.url).toBe('https://arcward.example/');
  });
});
