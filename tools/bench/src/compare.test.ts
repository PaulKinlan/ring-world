import { describe, expect, it } from 'vitest';
import {
  compareReports,
  formatGpuCheckMarkdown,
  formatMarkdownSummary,
  formatTable,
  isSoftwareAdapter,
} from './compare.ts';
import type { BenchRunReport, SceneReport } from './types.ts';

function makeScene(overrides: Partial<SceneReport> = {}): SceneReport {
  return {
    scene: 'great-noon-walk',
    address: '/r/amber-hollow?class=great&t=0.5',
    quality: 'high',
    durationS: 60,
    elapsedMs: 60_500,
    firstFrameMs: 240,
    adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
    isSoftwareAdapter: false,
    timestamps: true,
    threads: {
      'render.frame': { count: 3600, p50: 1.5, p95: 2.0, p99: 2.5, max: 3.1 },
      'sim.tickMs': { count: 3600, p50: 0.2, p95: 0.4, p99: 0.6, max: 1.0 },
    },
    passes: {
      'gpu.sky': { count: 3600, p50: 0.6, p95: 0.9, p99: 1.1, max: 1.4 },
      'render.encode': { count: 3600, p50: 0.5, p95: 0.8, p99: 1.0, max: 1.2 },
    },
    hists: {},
    counts: {},
    errors: [],
    ...overrides,
  };
}

function makeReport(scene: SceneReport): BenchRunReport {
  return {
    v: 1,
    timestamp: '2026-12-08T04:00:00.000Z',
    gitSha: 'abc123456789',
    branch: 'main',
    platform: 'darwin-arm64',
    chromeVersion: '159.0.8154.6',
    gpuMode: scene.isSoftwareAdapter ? 'headless' : 'hardware',
    scenes: [scene],
  };
}

describe('compareReports and formatting', () => {
  it('flags regressions >10% above noise floor and ignores software GPU timings', () => {
    const base = makeReport(makeScene());
    const regressed = makeReport(
      makeScene({
        threads: {
          'render.frame': { count: 3600, p50: 1.9, p95: 2.6, p99: 3.0, max: 4.0 },
          'sim.tickMs': { count: 3600, p50: 0.25, p95: 0.48, p99: 0.7, max: 1.1 }, // <0.2 ms abs delta
        },
        passes: {
          'gpu.sky': { count: 3600, p50: 0.62, p95: 0.92, p99: 1.1, max: 1.4 },
          'render.encode': { count: 3600, p50: 0.5, p95: 0.8, p99: 1.0, max: 1.2 },
        },
      }),
    );

    const cmp = compareReports(regressed, base, 'main', 10);
    expect(cmp.regressions.map((r) => r.metric)).toEqual(['render.frame']);
    const table = formatTable(regressed, cmp);
    expect(table).toContain('REGRESSION');
    expect(table).toContain('render.frame');
    const md = formatMarkdownSummary(regressed, cmp);
    expect(md).toContain('**REGRESSION**');

    // Software GPU runs never flag gpu.* metrics.
    const swBase = makeReport(
      makeScene({
        adapter: { vendor: 'google', architecture: '', description: 'SwiftShader Device' },
        isSoftwareAdapter: true,
      }),
    );
    const swCur = makeReport(
      makeScene({
        adapter: { vendor: 'google', architecture: '', description: 'SwiftShader Device' },
        isSoftwareAdapter: true,
        passes: {
          'gpu.sky': { count: 3600, p50: 40, p95: 80, p99: 90, max: 100 },
          'render.encode': { count: 3600, p50: 0.5, p95: 0.8, p99: 1.0, max: 1.2 },
        },
      }),
    );
    const swCmp = compareReports(swCur, swBase, 'main', 10);
    expect(swCmp.regressions).toEqual([]);
    expect(swCmp.deltas.find((d) => d.metric === 'gpu.sky')?.skippedSoftwareGpu).toBe(true);
    expect(formatTable(swCur, swCmp)).not.toContain('gpu.sky');
  });

  it('detects software vs hardware adapters', () => {
    expect(
      isSoftwareAdapter({ vendor: 'google', architecture: '', description: 'SwiftShader' }),
    ).toBe(true);
    expect(isSoftwareAdapter({ vendor: 'mesa', architecture: '', description: 'llvmpipe' })).toBe(
      true,
    );
    expect(
      isSoftwareAdapter({ vendor: 'apple', architecture: 'metal-3', description: 'Apple M3' }),
    ).toBe(false);
  });

  it('formats docs/log/gpu markdown report with adapter, histograms, budgets and links', () => {
    const md = formatGpuCheckMarkdown({
      taskId: 'render-sky',
      date: '2026-12-08',
      gitSha: 'abc123456789',
      platform: 'darwin-arm64',
      chromeVersion: '159.0.8154.6',
      adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
      timestamps: true,
      needsGpuChecklist: 'Sky pass GPU time (budget 1.5 ms at 1080p).',
      scenes: [makeScene()],
      artifacts: [
        {
          kind: 'screenshot',
          name: 'great-noon',
          relativePath: '2026-12-08-render-sky/great-noon.png',
        },
        { kind: 'capture', name: 'pan-10s', relativePath: '2026-12-08-render-sky/pan-10s.webm' },
      ],
      budgetsMs: { 'gpu.sky': 1.5 },
    });
    expect(md).toContain('# 2026-12-08: real GPU check — `render-sky`');
    expect(md).toContain('Apple M3 Pro');
    expect(md).toContain('1.5 ms (PASS)');
    expect(md).toContain('![great-noon](2026-12-08-render-sky/great-noon.png)');
    expect(md).toContain('[pan-10s](2026-12-08-render-sky/pan-10s.webm)');
  });

  it('skips non-finite or non-positive baseline/current metrics in compareReports (#625)', () => {
    const base = makeReport(
      makeScene({
        threads: {
          'render.frame': { count: 3600, p50: Number.NaN, p95: 2.0, p99: 2.5, max: 3.1 },
          'sim.tickMs': { count: -1, p50: 0.2, p95: 0.4, p99: 0.6, max: 1.0 },
        },
        passes: {
          'gpu.sky': { count: 3600, p50: 0.6, p95: Number.POSITIVE_INFINITY, p99: 1.1, max: 1.4 },
          'render.encode': { count: 3600, p50: 0.5, p95: 0.8, p99: 1.0, max: 1.2 },
        },
      }),
    );
    const cur = makeReport(makeScene());
    const cmp = compareReports(cur, base, 'corrupt-base', 10);
    expect(cmp.deltas.map((d) => d.metric)).toEqual(['render.encode']);
    expect(cmp.regressions).toEqual([]);
    expect(formatTable(cur, cmp)).not.toContain('NaN');
  });

  it('guards NaN/negative thresholdPct, subnormal baseline overflow, and spoofed software adapter flags (#1034)', () => {
    const base = makeReport(makeScene());
    const regressed = makeReport(
      makeScene({
        threads: {
          'render.frame': { count: 3600, p50: 1.9, p95: 2.6, p99: 3.0, max: 4.0 },
        },
        passes: {},
      }),
    );

    // NaN or negative thresholdPct falls back to default 10% instead of suppressing regressions.
    const nanThresh = compareReports(regressed, base, 'main', Number.NaN);
    expect(nanThresh.thresholdPct).toBe(10);
    expect(nanThresh.regressions.map((r) => r.metric)).toEqual(['render.frame']);

    const negThresh = compareReports(regressed, base, 'main', -5);
    expect(negThresh.thresholdPct).toBe(10);
    expect(negThresh.regressions.map((r) => r.metric)).toEqual(['render.frame']);

    // Tiny positive baseline must not produce Infinity percentage deltas.
    const tinyBase = makeReport(
      makeScene({
        threads: {
          'render.frame': { count: 100, p50: 1e-308, p95: 1e-308, p99: 1e-308, max: 1e-308 },
        },
        passes: {},
      }),
    );
    const tinyCmp = compareReports(regressed, tinyBase, 'tiny', 10);
    expect(Number.isFinite(tinyCmp.deltas[0]?.deltaP50Pct)).toBe(true);
    expect(Number.isFinite(tinyCmp.deltas[0]?.deltaP95Pct)).toBe(true);

    // Spoofed isSoftwareAdapter: false on a SwiftShader adapter must still skip gpu.* regressions.
    const spoofedBase = makeReport(
      makeScene({
        adapter: { vendor: 'google', architecture: '', description: 'SwiftShader Device' },
        isSoftwareAdapter: false,
      }),
    );
    const spoofedCur = makeReport(
      makeScene({
        passes: {
          'gpu.sky': { count: 3600, p50: 2.0, p95: 3.0, p99: 3.5, max: 4.0 },
        },
      }),
    );
    const spoofedCmp = compareReports(spoofedCur, spoofedBase, 'spoofed', 10);
    expect(spoofedCmp.deltas.find((d) => d.metric === 'gpu.sky')?.skippedSoftwareGpu).toBe(true);
    expect(spoofedCmp.regressions).toEqual([]);
  });

  it('guards nullish adapters/reports, prototype-key metric/budget collisions, and non-finite formatting', () => {
    // Nullish or malformed adapters must classify as software (never spoof hardware).
    expect(isSoftwareAdapter(null as never)).toBe(true);
    expect(isSoftwareAdapter({} as never)).toBe(true);
    expect(
      isSoftwareAdapter({ vendor: undefined as never, architecture: '', description: '' }),
    ).toBe(true);

    // Prototype keys ('toString', 'constructor') in baseMap must fall back to altBaseMap and not crash.
    const protoBase = makeReport(
      makeScene({
        threads: {},
        passes: {
          toString: { count: 100, p50: 1.0, p95: 1.2, p99: 1.5, max: 2.0 },
        },
      }),
    );
    const protoCur = makeReport(
      makeScene({
        threads: {
          toString: { count: 100, p50: 2.0, p95: 2.4, p99: 2.6, max: 3.0 },
        },
        passes: {},
      }),
    );
    const protoCmp = compareReports(protoCur, protoBase, 'proto-base', 10);
    expect(protoCmp.deltas.map((d) => d.metric)).toEqual(['toString']);
    expect(protoCmp.regressions.map((r) => r.metric)).toEqual(['toString']);

    // Nullish reports and scenes return empty results cleanly.
    expect(compareReports(null as never, null as never, null as never).deltas).toEqual([]);

    // Non-finite numbers and nullish nested fields format cleanly without throwing or printing NaN.
    const messyReport = makeReport(
      makeScene({
        firstFrameMs: Number.NaN,
        adapter: null as never,
        threads: {
          toString: { count: 10, p50: Number.NaN, p95: Number.POSITIVE_INFINITY, p99: 1, max: 2 },
        },
        passes: null as never,
        errors: null as never,
      }),
    );
    const table = formatTable(messyReport);
    expect(table).toContain('no first-frame');
    expect(table).toContain('adapter: unknown');
    expect(table).toContain('n/a');
    expect(table).not.toContain('NaN');
    expect(formatTable(null as never)).toContain('Arcward Bench');

    const md = formatMarkdownSummary(messyReport);
    expect(md).toContain('n/a');
    expect(md).not.toContain('NaN');
    expect(formatMarkdownSummary(null as never)).toContain('Benchmark summary');

    // formatGpuCheckMarkdown ignores Object.prototype keys on budgetsMs and handles nullish opts.
    const gpuMd = formatGpuCheckMarkdown({
      taskId: 'proto-check',
      date: '2026-12-09',
      gitSha: 'abc',
      platform: 'darwin',
      chromeVersion: '136',
      adapter: null as never,
      timestamps: false,
      needsGpuChecklist: 'Check',
      scenes: [
        makeScene({
          threads: { toString: { count: 10, p50: 1, p95: 2, p99: 3, max: 4 } },
          passes: {},
        }),
      ],
      artifacts: [null as never],
      budgetsMs: {},
    });
    expect(gpuMd).not.toContain('function toString');
    expect(gpuMd).toContain('| `toString` | 10 | 1.00 | 2.00 | 3.00 | 4.00 | — |');
    expect(formatGpuCheckMarkdown(null as never)).toContain('real GPU check');
  });

  it('prints render.interval, summed gpu.*, and settled internal size in formatTable (#4575)', () => {
    const table = formatTable(
      makeReport(
        makeScene({
          scene: 'macbook-great-bare-high',
          threads: {
            'render.frame': { count: 100, p50: 1.5, p95: 2.2, p99: 2.8, max: 3.1 },
            'render.interval': { count: 100, p50: 16.67, p95: 17.5, p99: 18.2, max: 19.1 },
          },
          passes: {
            'gpu.sky': { count: 25, p50: 0.4, p95: 0.6, p99: 0.7, max: 0.8 },
            'gpu.terrain': { count: 25, p50: 2.1, p95: 2.9, p99: 3.1, max: 3.5 },
          },
          gpuSumP50Ms: 2.5,
          gpuSumP95Ms: 3.5,
          renderSize: {
            outputWidth: 2880,
            outputHeight: 1800,
            initialInternalWidth: 2429,
            initialInternalHeight: 1518,
            settledInternalWidth: 2160,
            settledInternalHeight: 1350,
            capPixels: true,
            changes: 2,
          },
        }),
      ),
    );
    expect(table).toContain('render.interval p50/p95: 16.67/17.50 ms');
    expect(table).toContain('gpu.* sum p50/p95: 2.50/3.50 ms');
    expect(table).toContain('internal: 2429x1518 -> 2160x1350 (out 2880x1800, cap=on)');
  });
});
