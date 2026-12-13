import { describe, expect, it } from 'vitest';
import { decodeCommunityBenchmarksSummary, decodePublicBenchmarksSnapshot } from './decoders.ts';
import {
  filterSubsystems,
  formatAmortizeCalls,
  formatBytes,
  type PublicBenchmarksSnapshot,
  sortSubsystems,
  totalColdCostMs,
} from './types.ts';

const SAMPLE_SNAPSHOT: PublicBenchmarksSnapshot = {
  v: 1,
  generatedAt: '2026-12-13T17:59:23Z',
  commit: '78b6c3e51',
  hardwareBudgets: {
    frameBudgetMs: 16.6,
    tiers: [
      { id: 'mobile', target: 'Phone', resolution: '960x540', gpuBudgetMs: 8 },
      { id: 'laptop', target: 'Apple M1', resolution: '1440x900', gpuBudgetMs: 8 },
    ],
    passBudgetsMs: {
      laptop: { terrain: 2.2 },
      hero: { terrain: 3.1 },
    },
  },
  gpuLedger: [
    {
      commit: 'c5a70dc63',
      recordedAt: '2026-12-13T09:00:00Z',
      adapter: 'apple · metal-3',
      hostClass: 'laptop',
      scene: 'arch-lake-trees',
      quality: 'medium',
      resolution: '1440x900',
      frameP50Ms: 16.6,
      frameP95Ms: 17.8,
      gpuSumP50Ms: 6.9,
      gpuSumP95Ms: 7.7,
      passes: [{ pass: 'terrain', p50Ms: 1.84, p95Ms: 2.08, budgetMs: 2.2, verdict: 'pass' }],
    },
  ],
  coverage: {
    benchmarkedPackages: 4,
    totalPackages: 19,
    pct: 21.1,
    suites: [{ package: 'packages/rng', files: ['rng.bench.ts'] }],
    gaps: ['packages/ui'],
  },
  wasmFleetSummary: {
    totalModules: 164,
    maxModuleBytesCap: 4096,
    rawBytes: 487093,
    gzipSumBytes: 266156,
    totalInitialPages: 590,
    singleInstanceLinearMiB: 36.88,
    unboundedMemoryModules: 52,
    simdModules: 11,
    zeroImportModules: 156,
  },
  subsystems: [
    {
      id: 'packages/worldgen',
      domain: 'worldgen',
      runtimeMode: 'wasm+ts-fallback',
      rationale: 'SoA terrain kernels',
      hasBenchSuite: true,
      wasmModules: 68,
      wireBytesRaw: 230437,
      wireBytesGz: 121400,
      coldOverheadMs: {
        fetchFastWifiMs: 19.4,
        fetchMobile4gMs: 97.1,
        jsParseEvalMs: 1.4,
        wasmDecodeCompileInitMs: 4.0,
      },
      steadyState: {
        benchmarkLabel: 'archipelago L0 tile',
        pureTsUs: 17509,
        wasmUs: 340,
        speedupX: 51.5,
        budgetLabel: '<= 16 ms',
      },
      breakEven: { amortizeCalls: 1, typicalSessionCalls: 48, amortizesInSession: true },
      residency: {
        wasmLinearPages: 337,
        unboundedMemoryCount: 26,
        residentThreads: 4,
        threadNote: '4 workers',
        totalResidentLinearKiB: 86272,
        residencyClass: 'ephemeral-disposable',
      },
    },
    {
      id: 'packages/transport',
      domain: 'runtime-ui',
      runtimeMode: 'pure-ts',
      rationale: 'SharedArrayBuffer Atomics & MessagePort',
      hasBenchSuite: true,
      wasmModules: 0,
      wireBytesRaw: 14800,
      wireBytesGz: 5200,
      coldOverheadMs: {
        fetchFastWifiMs: 0.8,
        fetchMobile4gMs: 4.2,
        jsParseEvalMs: 0.25,
        wasmDecodeCompileInitMs: 0,
      },
      steadyState: {
        benchmarkLabel: 'SAB double-buffer swap',
        pureTsUs: 12,
        wasmUs: null,
        speedupX: null,
        budgetLabel: '< 0.05 ms swap',
      },
      breakEven: { amortizeCalls: null, typicalSessionCalls: 36000, amortizesInSession: false },
      residency: {
        wasmLinearPages: 0,
        unboundedMemoryCount: 0,
        residentThreads: 4,
        threadNote: 'Fixed SAB rings',
        totalResidentLinearKiB: 0,
        residencyClass: 'eager-resident',
      },
    },
    {
      id: 'packages/render',
      domain: 'gpu',
      runtimeMode: 'wgsl-gpu',
      rationale: 'WGSL GPU shaders + WASM helpers',
      hasBenchSuite: false,
      wasmModules: 29,
      wireBytesRaw: 75065,
      wireBytesGz: 41065,
      coldOverheadMs: {
        fetchFastWifiMs: 6.6,
        fetchMobile4gMs: 32.9,
        jsParseEvalMs: 1.8,
        wasmDecodeCompileInitMs: 1.7,
      },
      steadyState: {
        benchmarkLabel: 'CPU encode',
        pureTsUs: 2950,
        wasmUs: 620,
        speedupX: 4.8,
        budgetLabel: '<= 3.0 ms/frame',
      },
      breakEven: { amortizeCalls: 3, typicalSessionCalls: 18000, amortizesInSession: true },
      residency: {
        wasmLinearPages: 167,
        unboundedMemoryCount: 15,
        residentThreads: 1,
        threadNote: '1x render worker',
        totalResidentLinearKiB: 10688,
        residencyClass: 'lazy-resident',
      },
    },
  ],
  coldBootTimeline: {
    budgets: { initialHtmlAndPreloadGz: 115000, onboardingBootGz: 90000, firstViewMs: 5000 },
    points: [
      {
        date: '2026-12-13',
        commit: '31ae6c043',
        label: 'Wave 37 Dormant Kernel Isolation',
        initialHtmlAndPreloadGz: 99700,
        onboardingBootGz: 45500,
        firstFrameP50Ms: 1448.2,
        note: 'Zero dormant WASM leaks on bare /.',
      },
    ],
  },
};

describe('public benchmarks snapshot decoder and helpers (#5629)', () => {
  it('validates snapshots and rejects software adapters, negative sizes, and prototype pollution keys', () => {
    expect(decodePublicBenchmarksSnapshot(SAMPLE_SNAPSHOT)).not.toBeNull();
    expect(decodePublicBenchmarksSnapshot(null)).toBeNull();
    expect(decodePublicBenchmarksSnapshot({ ...SAMPLE_SNAPSHOT, v: 2 })).toBeNull();

    const withSoftwareGpu = {
      ...SAMPLE_SNAPSHOT,
      gpuLedger: [{ ...SAMPLE_SNAPSHOT.gpuLedger[0], adapter: 'google · swiftshader' }],
    };
    expect(decodePublicBenchmarksSnapshot(withSoftwareGpu)).toBeNull();

    const withNegativeWire = {
      ...SAMPLE_SNAPSHOT,
      subsystems: SAMPLE_SNAPSHOT.subsystems.map((s, idx) =>
        idx === 0 ? { ...s, wireBytesGz: -1 } : s,
      ),
    };
    expect(decodePublicBenchmarksSnapshot(withNegativeWire)).toBeNull();

    const polluted = JSON.parse('{"v":1,"__proto__":{"polluted":true}}') as Record<string, unknown>;
    expect(decodePublicBenchmarksSnapshot(polluted)).toBeNull();
  });

  it('decodes anonymized k >= 5 community summaries and drops undersized or unknown buckets', () => {
    const valid = decodeCommunityBenchmarksSummary({
      v: 1,
      generatedAt: '2026-12-13T09:30:00.000Z',
      windowDays: 30,
      minK: 5,
      source: 'd1+ae',
      communityTiers: [
        {
          gpuVendor: 'apple',
          deviceClass: 'phone',
          quality: 'low',
          runs: 14,
          fpsP50: 59.8,
          frameP50Ms: 16.7,
          frameP95Ms: 18.4,
          over20Ratio: 0.012,
          coldBootP50Ms: 1820,
        },
        {
          gpuVendor: 'nvidia',
          deviceClass: 'desktop',
          quality: 'high',
          runs: 4,
          fpsP50: 60,
          frameP50Ms: 8.2,
          frameP95Ms: 10.1,
          over20Ratio: 0,
          coldBootP50Ms: 900,
        },
      ],
      rumGpuTiers: [
        {
          gpuVendor: 'apple',
          windows: 120,
          samples: 18400,
          fpsP50: 60,
          frameP50Ms: 16.7,
          frameP95Ms: 17.8,
        },
      ],
      suppressedBuckets: 3,
    });
    expect(valid?.communityTiers).toHaveLength(1);
    expect(valid?.communityTiers[0]?.gpuVendor).toBe('apple');

    expect(
      decodeCommunityBenchmarksSummary({
        v: 1,
        generatedAt: '2026-12-13T09:30:00.000Z',
        windowDays: 30,
        minK: 3,
        source: 'd1',
        communityTiers: [],
        rumGpuTiers: [],
        suppressedBuckets: 0,
      }),
    ).toBeNull();

    expect(
      decodeCommunityBenchmarksSummary({
        v: 1,
        generatedAt: '2026-12-13T09:30:00.000Z',
        windowDays: 30,
        minK: 5,
        source: 'd1',
        communityTiers: [
          {
            gpuVendor: '<script>alert(1)</script>',
            deviceClass: 'phone',
            quality: 'low',
            runs: 9,
            fpsP50: 60,
            frameP50Ms: 16.6,
            frameP95Ms: 18,
            over20Ratio: 0,
            coldBootP50Ms: 1400,
          },
        ],
        rumGpuTiers: [],
        suppressedBuckets: 0,
      }),
    ).toBeNull();
  });

  it('formats N_amortize, byte counts, cold overhead, and filters/sorts subsystems accurately', () => {
    expect(formatAmortizeCalls(null)).toBe('∞ (JS/TS wins)');
    expect(formatAmortizeCalls(0)).toBe('0');
    expect(formatAmortizeCalls(1500)).toBe('1,500');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 kB');

    expect(filterSubsystems(SAMPLE_SNAPSHOT.subsystems, 'pure-ts')).toHaveLength(1);
    expect(filterSubsystems(SAMPLE_SNAPSHOT.subsystems, 'wasm+ts-fallback')).toHaveLength(1);
    expect(filterSubsystems(SAMPLE_SNAPSHOT.subsystems, 'wgsl-gpu')).toHaveLength(1);

    const worldgen = SAMPLE_SNAPSHOT.subsystems[0];
    if (worldgen) {
      expect(totalColdCostMs(worldgen, 'mobile4g')).toBeGreaterThan(
        totalColdCostMs(worldgen, 'wifi50'),
      );
    }

    const byMem = sortSubsystems(SAMPLE_SNAPSHOT.subsystems, 'residentMem');
    expect(byMem[0]?.id).toBe('packages/worldgen');
  });
});
