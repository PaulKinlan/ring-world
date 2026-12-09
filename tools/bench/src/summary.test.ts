import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseBenchArgs } from './args.ts';
import { readBaselineBeforeSave } from './cli.ts';
import { compareReports, formatGpuCheckMarkdown } from './compare.ts';
import {
  buildBenchSummary,
  DEFAULT_BENCH_RESOLUTION,
  formatDeltaHighlights,
  formatResolution,
  isBenchJsonSummary,
  normalizeBaselineReport,
} from './summary.ts';
import type { BenchRunReport, SceneReport } from './types.ts';

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

function makeScene(overrides: Partial<SceneReport> = {}): SceneReport {
  return {
    scene: 'great-noon-walk',
    address: '/r/amber-hollow?class=great&t=0.5',
    quality: 'high',
    durationS: 30,
    elapsedMs: 30_200,
    firstFrameMs: 180,
    adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
    isSoftwareAdapter: false,
    timestamps: true,
    threads: {
      'render.frame': { count: 1800, p50: 1.5, p95: 2.0, p99: 2.4, max: 3.0 },
      'ui.update': { count: 1800, p50: 0.04, p95: 0.08, p99: 0.12, max: 0.2 },
    },
    passes: {
      'gpu.sky': { count: 1800, p50: 0.6, p95: 0.85, p99: 1.0, max: 1.2 },
      'gpu.terrain': { count: 1800, p50: 0.8, p95: 1.14, p99: 1.4, max: 1.8 },
    },
    hists: {},
    counts: {},
    errors: [],
    ...overrides,
  };
}

function makeReport(scenes: SceneReport[]): BenchRunReport {
  return {
    v: 1,
    timestamp: '2026-12-08T18:00:00.000Z',
    gitSha: 'deadbee',
    branch: 'main',
    platform: 'darwin-arm64',
    chromeVersion: '136.0.0.0',
    gpuMode: 'hardware',
    scenes,
  };
}

describe('bench compact JSON summary and --compare interop (#286)', () => {
  it('formats viewports cleanly and falls back to 1920x1080', () => {
    expect(formatResolution({ width: 2560, height: 1440 })).toBe('2560x1440');
    expect(formatResolution({ width: 0, height: 720 })).toBe(DEFAULT_BENCH_RESOLUTION);
    expect(formatResolution(undefined)).toBe(DEFAULT_BENCH_RESOLUTION);
  });

  it('builds a compact summary with sorted keys, budgets, and software GPU omission', () => {
    const hw = makeScene();
    const summary = buildBenchSummary({
      commit: 'abc1234',
      adapter: hw.adapter,
      timestamps: true,
      timestamp: '2026-12-08T18:00:00.000Z',
      resolution: '1920x1080',
      taskId: 'render-sky',
      scenes: [hw],
      budgetsMs: { 'gpu.sky': 1.5, 'gpu.terrain': 4.0 },
    });
    expect(isBenchJsonSummary(summary)).toBe(true);
    expect(summary.commit).toBe('abc1234');
    expect(summary.adapter).toContain('Apple M3 Pro');
    expect(summary.isSoftwareAdapter).toBe(false);
    expect(summary.resolution).toBe('1920x1080');
    expect(summary.taskId).toBe('render-sky');
    expect(summary.scenes['great-noon-walk']?.['gpu.sky']).toEqual({
      group: 'pass',
      count: 1800,
      p50: 0.6,
      p95: 0.85,
      p99: 1.0,
      max: 1.2,
      budget: 1.5,
    });
    expect(summary.scenes['great-noon-walk']?.['render.frame']?.budget).toBeNull();

    // Software GPU runs omit gpu.* histograms entirely per decision rr4.
    const sw = makeScene({
      adapter: { vendor: 'google', architecture: '', description: 'SwiftShader' },
      isSoftwareAdapter: true,
    });
    const swSummary = buildBenchSummary({
      commit: 'abc1234',
      adapter: sw.adapter,
      timestamps: false,
      timestamp: '2026-12-08T18:00:00.000Z',
      scenes: [sw],
    });
    expect(swSummary.isSoftwareAdapter).toBe(true);
    expect(swSummary.scenes['great-noon-walk']?.['gpu.sky']).toBeUndefined();
    expect(swSummary.scenes['great-noon-walk']?.['render.frame']).toBeDefined();
  });

  it('normalises minimal hand-authored compact JSON baselines and flags >10% under-budget regressions', () => {
    const minimalBaseline = {
      commit: 'base001',
      adapter: 'Apple M3 Pro',
      resolution: '1920x1080',
      scenes: {
        'great-noon-walk': {
          'gpu.sky': { p50: 0.45, p95: 0.6, p99: 0.7, max: 0.9, budget: 1.5 }, // +41.7% p95 (+0.25 ms), still < 1.5 ms budget
          'gpu.terrain': { p50: 1.4, p95: 2.0, p99: 2.3, max: 2.8, budget: 4.0 }, // -43.0% p95 improvement
          'ui.update': { p50: 1.0, p95: 2.0, p99: 2.2, max: 2.5, budget: 1.0 }, // -96.0% p95 improvement
          'render.frame': { p50: 1.5, p95: 2.0, p99: 2.4, max: 3.0, budget: 3.0 },
          corrupt: { p50: Number.NaN, p95: 1, p99: 1, max: 1, budget: null },
        },
      },
    };
    const baseReport = normalizeBaselineReport(minimalBaseline, 'baseline.json');
    const curScene = makeScene();
    const cmp = compareReports(makeReport([curScene]), baseReport, 'baseline.json', 10);
    expect(cmp.regressions.map((r) => r.metric)).toEqual(['gpu.sky']);
    expect(cmp.deltas.find((d) => d.metric === 'gpu.terrain')?.deltaP95Pct).toBe(-43);
    expect(cmp.deltas.find((d) => d.metric === 'ui.update')?.deltaP95Pct).toBe(-96);
    expect(cmp.deltas.find((d) => d.metric === 'corrupt')).toBeUndefined();

    const highlights = formatDeltaHighlights(cmp);
    expect(highlights).toContain('+41.7% gpu.sky REGRESSION');
    expect(highlights).toContain('-96.0% ui.update');
    expect(highlights).toContain('-43.0% gpu.terrain');
    expect(highlights.indexOf('gpu.sky')).toBeLessThan(highlights.indexOf('ui.update'));

    const md = formatGpuCheckMarkdown({
      taskId: 'render-sky',
      date: '2026-12-08',
      gitSha: 'deadbee',
      platform: 'darwin-arm64',
      chromeVersion: '136.0.0.0',
      adapter: curScene.adapter,
      timestamps: true,
      needsGpuChecklist: 'Sky <= 1.5 ms',
      scenes: [curScene],
      artifacts: [],
      summaryFile: '2026-12-08-render-sky.json',
      budgetsMs: { 'gpu.sky': 1.5, 'gpu.terrain': 4.0 },
      comparison: cmp,
    });
    expect(md).toContain('`2026-12-08-render-sky.json`');
    expect(md).toContain('| Budget | Delta (p50 / p95) |');
    expect(md).toContain('1.5 ms (PASS) | +33.3% / +41.7% **REGRESSION** |');
    expect(md).toContain('4 ms (PASS) | -42.9% / -43.0% PASS |');
    expect(md).toContain('flagged even when under budget');
  });

  it('infers software adapters even when isSoftwareAdapter is omitted or spoofed and rejects malformed baselines', () => {
    const sw = normalizeBaselineReport(
      {
        commit: 'sw001',
        adapter: 'Google SwiftShader Device',
        isSoftwareAdapter: false,
        resolution: '1280x720',
        scenes: {
          'great-noon-walk': {
            'gpu.sky': { p50: 1, p95: 1, p99: 1, max: 1, budget: 1.5 },
          },
        },
      },
      'sw.json',
    );
    expect(sw.scenes[0]?.isSoftwareAdapter).toBe(true);
    const cmp = compareReports(makeReport([makeScene()]), sw, 'sw.json', 10);
    expect(cmp.deltas[0]?.skippedSoftwareGpu).toBe(true);
    expect(cmp.regressions).toEqual([]);
    expect(formatDeltaHighlights(cmp)).toBe('');

    expect(() => normalizeBaselineReport(null, 'bad.json')).toThrow(/invalid benchmark baseline/);
    expect(() => normalizeBaselineReport({ scenes: [42] }, 'bad.json')).toThrow(
      /invalid benchmark baseline/,
    );
  });

  it('loads compact GPU-check JSON baselines through readBaselineBeforeSave and parses --summary-json', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'arcward-bench-286-'));
    tempDirs.push(dir);
    const file = join(dir, '2026-12-08-render-sky.json');
    const summary = buildBenchSummary({
      commit: 'abc1234',
      adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
      timestamps: true,
      timestamp: '2026-12-08T17:00:00.000Z',
      scenes: [makeScene()],
      budgetsMs: { 'gpu.sky': 1.5 },
    });
    await writeFile(file, JSON.stringify(summary), 'utf8');
    const loaded = await readBaselineBeforeSave(file, dir);
    expect(loaded?.path).toBe(file);
    expect(loaded?.report.gitSha).toBe('abc1234');
    expect(loaded?.report.scenes[0]?.passes['gpu.sky']?.p95).toBe(0.85);

    const parsed = parseBenchArgs(
      [
        '--gpu-check',
        'render-sky',
        '--compare',
        file,
        '--fail-on-regression',
        '10',
        '--summary-json',
        'out.json',
      ],
      'darwin',
    );
    expect(parsed.gpuCheck).toBe('render-sky');
    expect(parsed.compare).toBe(file);
    expect(parsed.failOnRegressionPct).toBe(10);
    expect(parsed.summaryJson).toBe('out.json');
    expect(() => parseBenchArgs(['--summary-json'])).toThrow(/--summary-json requires a value/);
  });

  it('guards prototype-key metrics/budgets, __proto__ normalization, nullish opts, and non-finite delta highlights', () => {
    const protoScene = makeScene({
      scene: 'proto-scene',
      threads: {
        toString: { count: 10, p50: 1.0, p95: 1.5, p99: 2.0, max: 2.5 },
        constructor: { count: 10, p50: 0.5, p95: 0.8, p99: 1.0, max: 1.2 },
      },
      passes: {},
    });
    const summary = buildBenchSummary({
      commit: 'abc',
      adapter: protoScene.adapter,
      timestamps: true,
      timestamp: '2026-12-09T00:00:00.000Z',
      scenes: [protoScene, null as never],
      budgetsMs: {},
    });
    const protoMetrics = summary.scenes['proto-scene'] ?? {};
    const toStringKey = 'toString';
    const constructorKey = 'constructor';
    expect(Object.hasOwn(protoMetrics, toStringKey)).toBe(true);
    expect(protoMetrics[toStringKey]?.budget).toBeNull();
    expect(Object.hasOwn(protoMetrics, constructorKey)).toBe(true);
    expect(protoMetrics[constructorKey]?.budget).toBeNull();

    // Nullish opts returns a safe empty software summary without throwing.
    const emptySummary = buildBenchSummary(null as never);
    expect(emptySummary.isSoftwareAdapter).toBe(true);
    expect(emptySummary.scenes).toEqual({});

    // normalizeBaselineReport defines __proto__ as an own property without prototype pollution.
    const rawProto = JSON.parse(
      '{"commit":"abc","adapter":"Apple M3","scenes":{"s":{"__proto__":{"p50":1,"p95":2,"p99":3,"max":4,"group":"pass"}}}}',
    );
    const normalized = normalizeBaselineReport(rawProto, 'proto.json');
    const passes = normalized.scenes[0]?.passes ?? {};
    expect(Object.hasOwn(passes, '__proto__')).toBe(true);
    expect(Object.getPrototypeOf(passes)).toBe(Object.prototype);

    // formatDeltaHighlights guards nullish inputs and skips non-finite deltaP95Pct.
    expect(formatDeltaHighlights(null as never)).toBe('');
    expect(
      formatDeltaHighlights({
        baselineLabel: 'b',
        thresholdPct: 10,
        deltas: [
          null as never,
          {
            scene: 's',
            group: 'pass',
            metric: 'bad',
            baselineP50: 1,
            currentP50: 1,
            baselineP95: 1,
            currentP95: 1,
            deltaP50Pct: 0,
            deltaP95Pct: Number.NaN,
            regressed: false,
            skippedSoftwareGpu: false,
          },
          {
            scene: 's',
            group: 'pass',
            metric: 'ok',
            baselineP50: 1,
            currentP50: 2,
            baselineP95: 1,
            currentP95: 1.5,
            deltaP50Pct: 100,
            deltaP95Pct: 50,
            regressed: true,
            skippedSoftwareGpu: false,
          },
        ],
        regressions: [],
      }),
    ).toBe('+50.0% ok REGRESSION');
  });
});
