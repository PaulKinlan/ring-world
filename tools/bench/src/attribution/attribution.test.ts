import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  appendLedgerEntry,
  detectLedgerRegressions,
  type PerfLedgerEntry,
  readLedger,
} from '../ledger/index.ts';
import { parseAttributionArgs } from './cli.ts';
import { analyzeAaControl, buildAlternatingSchedule } from './metrics.ts';
import { resolveFeatureMatrix, resolveFeatureProfile } from './profiles.ts';
import { formatAttributionMarkdownReport } from './report.ts';
import { analyzeResidencySequence } from './residency.ts';
import {
  type AttributionFixtureFile,
  evaluateAttributionFixture,
  evaluateFeatureAttributionBundle,
  runFeatureAttribution,
} from './run.ts';
import { attributionToPerfLedgerEntry } from './stats.ts';
import type { AttributionTrialRecord, ResidencyStepSample, TrialEnvironment } from './types.ts';

function makeEnv(overrides: Partial<TrialEnvironment> = {}): TrialEnvironment {
  return {
    revision: '5ac3403a0',
    branch: 'main',
    platform: 'darwin-arm64',
    chromeVersion: '159.0.8154.6',
    adapter: { vendor: 'apple', architecture: 'metal-3', description: 'Apple M3 Pro' },
    adapterLabel: 'Apple M3 Pro · apple · metal-3',
    isSoftwareAdapter: false,
    timestamps: true,
    quality: 'high',
    viewport: { width: 1280, height: 720, deviceScaleFactor: 1 },
    inputPath: 'scripted-followPath',
    samplingWindowS: 6,
    throttling: 'none',
    cacheState: 'cold-fresh-context',
    ...overrides,
  };
}

interface MakeTrialOverrides {
  readonly runIndex?: number;
  readonly arm?: AttributionTrialRecord['arm'];
  readonly controlKind?: AttributionTrialRecord['controlKind'];
  readonly sceneId?: string;
  readonly ok?: boolean;
  readonly error?: string | null;
  readonly neutralBaseline?: boolean;
  readonly frameP50?: number | null;
  readonly frameP95?: number | null;
  readonly targetPassP50?: number | null;
  readonly targetPassP95?: number | null;
  readonly gpuSumP50?: number | null;
  readonly gpuSumP95?: number | null;
  readonly firstFrameMs?: number | null;
  readonly firstMovementMs?: number | null;
  readonly transferredJsBytes?: number | null;
  readonly transferredWasmBytes?: number | null;
  readonly gpuMemoryEstBytes?: number | null;
  readonly gpuResourceCount?: number | null;
  readonly pipelineOrShaderStallMs?: number | null;
  readonly effectiveFlags?: readonly string[];
  readonly observedPasses?: readonly string[];
  readonly observedCoalescedPasses?: Readonly<Record<string, readonly string[]>>;
  readonly env?: Partial<TrialEnvironment>;
}

function makeTrial(o: MakeTrialOverrides = {}): AttributionTrialRecord {
  const arm = o.arm ?? 'off';
  const metricArm = o.neutralBaseline ? 'off' : arm;
  const js = o.transferredJsBytes === undefined ? 420_000 : o.transferredJsBytes;
  const wasm = o.transferredWasmBytes === undefined ? 180_000 : o.transferredWasmBytes;
  const total = js !== null && wasm !== null ? js + wasm + 12_000 : null;
  const tp50 = o.targetPassP50 === undefined ? (metricArm === 'on' ? 0.52 : null) : o.targetPassP50;
  const tp95 = o.targetPassP95 === undefined ? (metricArm === 'on' ? 0.61 : null) : o.targetPassP95;

  return {
    runIndex: o.runIndex ?? 0,
    arm,
    controlKind: o.controlKind ?? 'active',
    sceneId: o.sceneId ?? 'great-noon-walk',
    address: '/r/amber-hollow?class=great&t=0.5',
    ok: o.ok ?? true,
    error: o.error ?? null,
    elapsedMs: o.ok === false ? null : 6120,
    coldBoot: {
      transferredJsBytes: js,
      transferredWasmBytes: wasm,
      totalTransferredBytes: total,
      parseCompileMs: o.ok === false ? null : 18.4,
      workerReadinessMs: null,
      firstFrameMs: o.firstFrameMs === undefined ? 310 : o.firstFrameMs,
      firstMovementMs: o.firstMovementMs === undefined ? null : o.firstMovementMs,
      coldLoafMaxMs: o.ok === false ? null : 24,
      coldLongTaskCount: o.ok === false ? null : 1,
    },
    firstUse: {
      pipelineOrShaderStallMs:
        o.pipelineOrShaderStallMs === undefined
          ? metricArm === 'on'
            ? 14.5
            : 4.2
          : o.pipelineOrShaderStallMs,
      firstUseLongestFrameMs: o.ok === false ? null : metricArm === 'on' ? 21.0 : 12.0,
      firstUseLoafCount: o.ok === false ? null : metricArm === 'on' ? 1 : 0,
      firstUseRenderMaxMs: o.ok === false ? null : metricArm === 'on' ? 8.4 : 3.9,
    },
    steadyPlay: {
      frameTimeP50Ms: o.frameP50 === undefined ? (metricArm === 'on' ? 4.5 : 4.0) : o.frameP50,
      frameTimeP95Ms: o.frameP95 === undefined ? (metricArm === 'on' ? 5.2 : 4.6) : o.frameP95,
      frameTimeP99Ms: o.ok === false ? null : metricArm === 'on' ? 5.8 : 5.0,
      frameTimeMaxMs: o.ok === false ? null : metricArm === 'on' ? 7.1 : 6.0,
      longFrameCount: o.ok === false ? null : 0,
      simTickP50Ms: o.ok === false ? null : 0.24,
      simTickP95Ms: o.ok === false ? null : 0.35,
      renderEncodeP50Ms: o.ok === false ? null : metricArm === 'on' ? 0.92 : 0.85,
      renderEncodeP95Ms: o.ok === false ? null : metricArm === 'on' ? 1.15 : 1.05,
      gpuSumP50Ms: o.gpuSumP50 === undefined ? (metricArm === 'on' ? 2.52 : 2.0) : o.gpuSumP50,
      gpuSumP95Ms: o.gpuSumP95 === undefined ? (metricArm === 'on' ? 3.1 : 2.5) : o.gpuSumP95,
      targetPassP50Ms: tp50,
      targetPassP95Ms: tp95,
      gpuPassesP50:
        tp50 !== null ? { 'gpu.terrain': 1.2, 'gpu.caves_lighting': tp50 } : { 'gpu.terrain': 1.2 },
      gpuPassesP95:
        tp95 !== null ? { 'gpu.terrain': 1.4, 'gpu.caves_lighting': tp95 } : { 'gpu.terrain': 1.4 },
    },
    residencyPoint: {
      workerWasmMemoryBytes: o.ok === false ? null : metricArm === 'on' ? 105_000_000 : 100_000_000,
      workerWasmMemoryMethod: o.ok === false ? 'unavailable' : 'ua-memory',
      jsHeapUsedBytes: o.ok === false ? null : metricArm === 'on' ? 38_000_000 : 36_000_000,
      gpuMemoryEstBytes: o.gpuMemoryEstBytes === undefined ? 96_000_000 : o.gpuMemoryEstBytes,
      gpuResourceCount: o.gpuResourceCount === undefined ? null : o.gpuResourceCount,
      resourceCount: o.ok === false ? null : 42,
    },
    evidence: {
      requestedFlags: arm === 'on' ? ['caves-lighting'] : ['no-caves-lighting'],
      effectiveFlags:
        o.effectiveFlags ??
        (arm === 'on' ? ['caves-lighting', 'underground-caves'] : ['render-sky', 'render-terrain']),
      observedPasses:
        o.observedPasses ??
        (arm === 'on' ? ['gpu.terrain', 'gpu.caves_lighting'] : ['gpu.terrain']),
      observedCoalescedPasses: o.observedCoalescedPasses ?? {},
      observedCounts: { 'render:mem.gpu.est': 96_000_000 },
      observedWorkers: ['render', 'sim'],
    },
    environment: makeEnv(o.env),
  };
}

function makeResidencyStep(
  stepIndex: number,
  ringLabel: 'A' | 'B',
  uaBytes: number | null,
  gpuEstBytes: number | null,
  gpuResources: number | null,
): ResidencyStepSample {
  return {
    stepIndex,
    ringLabel,
    ringId: ringLabel === 'A' ? '/r/amber-hollow' : '/r/cobalt-tide',
    address: ringLabel === 'A' ? '/r/amber-hollow?class=great' : '/r/cobalt-tide?class=small',
    settledAfterMs: 1550,
    metrics: {
      workerWasmMemoryBytes: uaBytes,
      workerWasmMemoryMethod: uaBytes === null ? 'unavailable' : 'ua-memory',
      jsHeapUsedBytes: uaBytes === null ? null : Math.round(uaBytes * 0.4),
      gpuMemoryEstBytes: gpuEstBytes,
      gpuResourceCount: gpuResources,
      resourceCount: 40 + (ringLabel === 'B' ? 12 : 0),
    },
    ok: uaBytes !== null || gpuEstBytes !== null,
    error: uaBytes === null && gpuEstBytes === null ? 'step failed' : null,
  };
}

describe('per-feature cost attribution harness (#5993)', () => {
  it('computes alternating schedule and exact paired deltas across cold boot, first use, steady play, and residency', () => {
    expect(buildAlternatingSchedule(2, 'abba')).toEqual(['off', 'on', 'on', 'off']);
    expect(buildAlternatingSchedule(2, 'baab')).toEqual(['on', 'off', 'off', 'on']);

    const profile = resolveFeatureProfile('caves-lighting');
    const activeRuns = [
      makeTrial({
        runIndex: 0,
        arm: 'off',
        frameP50: 4.0,
        frameP95: 4.5,
        gpuSumP50: 2.0,
        firstFrameMs: 300,
        transferredJsBytes: 400_000,
      }),
      makeTrial({
        runIndex: 1,
        arm: 'on',
        frameP50: 4.5,
        frameP95: 5.1,
        gpuSumP50: 2.52,
        firstFrameMs: 340,
        transferredJsBytes: 420_000,
      }),
      makeTrial({
        runIndex: 2,
        arm: 'on',
        frameP50: 4.54,
        frameP95: 5.14,
        gpuSumP50: 2.54,
        firstFrameMs: 344,
        transferredJsBytes: 420_000,
      }),
      makeTrial({
        runIndex: 3,
        arm: 'off',
        frameP50: 4.02,
        frameP95: 4.52,
        gpuSumP50: 2.02,
        firstFrameMs: 302,
        transferredJsBytes: 400_000,
      }),
    ];
    const dormantRuns = [
      makeTrial({
        runIndex: 0,
        arm: 'off',
        controlKind: 'dormant',
        sceneId: 'orbital-sunset-pan',
        frameP50: 3.1,
        frameP95: 3.4,
        gpuSumP50: 1.5,
        targetPassP50: null,
        targetPassP95: null,
        observedPasses: ['gpu.sky'],
      }),
      makeTrial({
        runIndex: 1,
        arm: 'on',
        controlKind: 'dormant',
        sceneId: 'orbital-sunset-pan',
        frameP50: 3.11,
        frameP95: 3.41,
        gpuSumP50: 1.51,
        targetPassP50: null,
        targetPassP95: null,
        observedPasses: ['gpu.sky'],
      }),
    ];
    const aaRuns = [
      makeTrial({ runIndex: 0, arm: 'aa-a', controlKind: 'aa', frameP50: 4.0 }),
      makeTrial({ runIndex: 1, arm: 'aa-b', controlKind: 'aa', frameP50: 4.02 }),
      makeTrial({ runIndex: 2, arm: 'aa-a', controlKind: 'aa', frameP50: 4.01 }),
      makeTrial({ runIndex: 3, arm: 'aa-b', controlKind: 'aa', frameP50: 4.02 }),
    ];
    const residencySteps = [
      makeResidencyStep(0, 'A', 100_000_000, 90_000_000, 200),
      makeResidencyStep(1, 'B', 132_000_000, 120_000_000, 260),
      makeResidencyStep(2, 'A', 100_100_000, 90_050_000, 201),
    ];

    const res = evaluateFeatureAttributionBundle({
      profile,
      activeRuns,
      dormantRuns,
      aaRuns,
      residencySteps,
      rerunCommand: 'pnpm --filter @arcward/tool-bench bench:attribution --feature caves-lighting',
    });

    expect(res.activePair.status).toBe('measured');
    expect(res.activePair.validity).toBe('hardware-comparable');
    expect(res.activePair.coupledDependencies).toContain('underground-caves');
    expect(res.activePair.evidenceProof.toggleVerified).toBe(true);

    const frameP50Row = res.activePair.metrics.find((m) => m.metric === 'frameTimeP50Ms');
    expect(frameP50Row?.off.median).toBe(4.01);
    expect(frameP50Row?.on.median).toBe(4.52);
    expect(frameP50Row?.deltaAbs).toBe(0.51);
    expect(frameP50Row?.deltaPct).toBe(12.7);
    expect(frameP50Row?.verdict).toBe('cost-increase');

    const gpuSumRow = res.activePair.metrics.find((m) => m.metric === 'gpuSumP50Ms');
    expect(gpuSumRow?.deltaAbs).toBe(0.52);
    expect(gpuSumRow?.verdict).toBe('cost-increase');

    const firstFrameRow = res.activePair.metrics.find((m) => m.metric === 'firstFrameMs');
    expect(firstFrameRow?.deltaAbs).toBe(41);
    expect(firstFrameRow?.verdict).toBe('cost-increase');

    expect(res.dormantPair?.status).toBe('measured');
    const dormantFrame = res.dormantPair?.metrics.find((m) => m.metric === 'frameTimeP50Ms');
    expect(dormantFrame?.verdict).toBe('neutral');
    expect(res.residency?.overallClassification).toBe('high-water-mark');
    expect(res.recommendation.verdict).toBe('accept-within-budget');
    expect(res.recommendation.downstreamTargets).toEqual(['#5991', '#5982']);
  });

  it('never coerces missing counters to zero, guards near-zero denominators, and isolates failed runs cleanly', () => {
    const profile = resolveFeatureProfile('render-shadows');
    const activeRuns = [
      makeTrial({
        runIndex: 0,
        arm: 'off',
        frameP50: 0.004,
        firstMovementMs: null,
        gpuResourceCount: null,
        pipelineOrShaderStallMs: null,
      }),
      makeTrial({
        runIndex: 1,
        arm: 'on',
        frameP50: 0.14,
        firstMovementMs: null,
        gpuResourceCount: null,
        pipelineOrShaderStallMs: null,
        observedPasses: ['gpu.terrain', 'gpu.shadows'],
        effectiveFlags: ['render-shadows'],
      }),
      makeTrial({
        runIndex: 2,
        arm: 'on',
        ok: false,
        error: 'renderer fatal timeout',
        frameP50: null,
        firstFrameMs: null,
        observedPasses: [],
        effectiveFlags: [],
      }),
      makeTrial({
        runIndex: 3,
        arm: 'off',
        frameP50: 0.006,
        firstMovementMs: null,
        gpuResourceCount: null,
        pipelineOrShaderStallMs: null,
      }),
    ];

    const res = evaluateFeatureAttributionBundle({
      profile,
      activeRuns,
      rerunCommand: 'pnpm --filter @arcward/tool-bench bench:attribution --feature render-shadows',
    });

    expect(res.activePair.failedRuns).toBe(1);
    // Missing counters stay null and NEVER coerce to 0.
    const moveRow = res.activePair.metrics.find((m) => m.metric === 'firstMovementMs');
    expect(moveRow?.off.n).toBe(0);
    expect(moveRow?.off.median).toBeNull();
    expect(moveRow?.on.median).toBeNull();
    expect(moveRow?.deltaAbs).toBeNull();
    expect(moveRow?.verdict).toBe('missing-data');

    // Near-zero denominator suppresses misleading inflated percentages.
    const frameRow = res.activePair.metrics.find((m) => m.metric === 'frameTimeP50Ms');
    expect(frameRow?.off.median).toBe(0.005);
    expect(frameRow?.on.median).toBe(0.14);
    expect(frameRow?.on.failedCount).toBe(1);
    expect(frameRow?.deltaAbs).toBe(0.135);
    expect(frameRow?.deltaPct).toBeNull();
    expect(frameRow?.deltaPctReason).toBe('near-zero-denominator');

    // Genuine 0 (e.g., longFrameCount = 0) stays numeric 0, distinct from missing null.
    const loafCountRow = res.activePair.metrics.find((m) => m.metric === 'longFrameCount');
    expect(loafCountRow?.off.median).toBe(0);

    // If every ON run fails, experiment status becomes failed / invalid.
    const allFailed = evaluateFeatureAttributionBundle({
      profile,
      activeRuns: [
        makeTrial({ runIndex: 0, arm: 'off' }),
        makeTrial({
          runIndex: 1,
          arm: 'on',
          ok: false,
          error: 'device lost',
          frameP50: null,
          firstFrameMs: null,
          observedPasses: [],
          effectiveFlags: [],
        }),
      ],
      rerunCommand: 'cmd',
    });
    expect(allFailed.activePair.status).toBe('failed');
    expect(allFailed.recommendation.verdict).toBe('invalid-experiment');
  });

  it('detects identical settings, ineffective toggles, unsupported low-tier skips, and inconclusive variation', () => {
    const caves = resolveFeatureProfile('caves-lighting');

    // 1. Identical settings / identical effective flags -> ineffective-toggle
    const identical = evaluateFeatureAttributionBundle({
      profile: caves,
      activeRuns: [
        makeTrial({ runIndex: 0, arm: 'off', effectiveFlags: ['render-terrain'] }),
        makeTrial({
          runIndex: 1,
          arm: 'on',
          effectiveFlags: ['render-terrain'],
          observedPasses: ['gpu.terrain'],
          targetPassP50: null,
          frameP50: 4.0,
          gpuSumP50: 2.0,
        }),
      ],
      rerunCommand: 'cmd',
    });
    expect(identical.activePair.status).toBe('ineffective-toggle');
    expect(identical.recommendation.verdict).toBe('invalid-experiment');

    // 2. Flags differ in string name, yet target pass evidence is missing and metrics are zero-delta -> ineffective-toggle
    const inertFlag = evaluateFeatureAttributionBundle({
      profile: caves,
      activeRuns: [
        makeTrial({
          runIndex: 0,
          arm: 'off',
          neutralBaseline: true,
          effectiveFlags: ['render-terrain'],
          observedPasses: ['gpu.terrain'],
          targetPassP50: null,
          targetPassP95: null,
        }),
        makeTrial({
          runIndex: 1,
          arm: 'on',
          neutralBaseline: true,
          effectiveFlags: ['caves-lighting', 'render-terrain'],
          observedPasses: ['gpu.terrain'],
          targetPassP50: null,
          targetPassP95: null,
        }),
      ],
      rerunCommand: 'cmd',
    });
    expect(inertFlag.activePair.status).toBe('ineffective-toggle');

    // 3. Low tier skips dropOnLowStart living-ring features -> unsupported-tier
    const lowTier = evaluateFeatureAttributionBundle({
      profile: caves,
      activeRuns: [
        makeTrial({ runIndex: 0, arm: 'off', env: { quality: 'low' } }),
        makeTrial({ runIndex: 1, arm: 'on', env: { quality: 'low' } }),
      ],
      rerunCommand: 'cmd',
    });
    expect(lowTier.activePair.status).toBe('unsupported-tier');
    expect(lowTier.recommendation.verdict).toBe('invalid-experiment');

    // 4. Noise dominates delta against A/A baseline -> inconclusive
    const aaNoisy = analyzeAaControl([
      makeTrial({ runIndex: 0, arm: 'aa-a', controlKind: 'aa', frameP50: 4.0, gpuSumP50: 2.0 }),
      makeTrial({ runIndex: 1, arm: 'aa-b', controlKind: 'aa', frameP50: 4.9, gpuSumP50: 2.7 }),
      makeTrial({ runIndex: 2, arm: 'aa-a', controlKind: 'aa', frameP50: 4.1, gpuSumP50: 2.05 }),
      makeTrial({ runIndex: 3, arm: 'aa-b', controlKind: 'aa', frameP50: 5.0, gpuSumP50: 2.75 }),
    ]);
    expect(
      aaNoisy.metrics.find((m) => m.metric === 'frameTimeP50Ms')?.noiseFloorAbs,
    ).toBeGreaterThanOrEqual(0.9);

    const noisyPair = evaluateFeatureAttributionBundle({
      profile: resolveFeatureProfile('render-shadows'),
      activeRuns: [
        makeTrial({
          runIndex: 0,
          arm: 'off',
          neutralBaseline: true,
          frameP50: 4.1,
          gpuSumP50: 2.05,
          observedPasses: ['gpu.terrain'],
        }),
        makeTrial({
          runIndex: 1,
          arm: 'on',
          neutralBaseline: true,
          frameP50: 4.3,
          gpuSumP50: 2.2,
          observedPasses: ['gpu.terrain', 'gpu.shadows'],
        }),
        makeTrial({
          runIndex: 2,
          arm: 'on',
          neutralBaseline: true,
          frameP50: 4.25,
          gpuSumP50: 2.15,
          observedPasses: ['gpu.terrain', 'gpu.shadows'],
        }),
        makeTrial({
          runIndex: 3,
          arm: 'off',
          neutralBaseline: true,
          frameP50: 4.15,
          gpuSumP50: 2.08,
          observedPasses: ['gpu.terrain'],
        }),
      ],
      aaRuns: aaNoisy.runs,
      rerunCommand: 'cmd',
    });
    expect(noisyPair.activePair.status).toBe('inconclusive');
    expect(noisyPair.recommendation.verdict).toBe('inconclusive-rerun');
  });

  it('distinguishes high-water mark, warm-cache plateau, and continued leak growth in A->B->A sequences', () => {
    const highWater = analyzeResidencySequence({
      feature: 'caves-lighting',
      quality: 'high',
      ringAAddress: '/r/amber-hollow',
      ringBAddress: '/r/cobalt-tide',
      steps: [
        makeResidencyStep(0, 'A', 100_000_000, 80_000_000, 120),
        makeResidencyStep(1, 'B', 136_000_000, 110_000_000, 190),
        makeResidencyStep(2, 'A', 100_120_000, 80_040_000, 121),
        makeResidencyStep(3, 'B', 135_800_000, 110_000_000, 190),
        makeResidencyStep(4, 'A', 100_100_000, 80_030_000, 121),
      ],
    });
    expect(highWater.overallClassification).toBe('high-water-mark');

    const plateau = analyzeResidencySequence({
      feature: 'weather',
      quality: 'high',
      ringAAddress: '/r/amber-hollow',
      ringBAddress: '/r/cobalt-tide',
      steps: [
        makeResidencyStep(0, 'A', 100_000_000, 80_000_000, 120),
        makeResidencyStep(1, 'B', 124_000_000, 100_000_000, 150),
        makeResidencyStep(2, 'A', 110_000_000, 88_000_000, 130),
        makeResidencyStep(3, 'B', 124_200_000, 100_000_000, 150),
        makeResidencyStep(4, 'A', 110_050_000, 88_020_000, 130),
      ],
    });
    expect(plateau.overallClassification).toBe('high-water-plateau');

    const leak = analyzeResidencySequence({
      feature: 'fauna',
      quality: 'high',
      ringAAddress: '/r/amber-hollow',
      ringBAddress: '/r/cobalt-tide',
      steps: [
        makeResidencyStep(0, 'A', 100_000_000, 80_000_000, 120),
        makeResidencyStep(1, 'B', 125_000_000, 100_000_000, 150),
        makeResidencyStep(2, 'A', 106_000_000, 85_000_000, 135),
        makeResidencyStep(3, 'B', 131_000_000, 105_000_000, 165),
        makeResidencyStep(4, 'A', 112_500_000, 90_000_000, 150),
      ],
    });
    expect(leak.overallClassification).toBe('continued-growth');
    expect(leak.metrics.find((m) => m.metric === 'workerWasmMemoryBytes')?.retainedGrowth).toBe(
      12_500_000,
    );
  });

  it('labels software adapters as functional checks, omits GPU metrics, and keeps v1 ledger compatibility', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-attrib-ledger-'));
    try {
      const ledgerPath = join(dir, 'perf-ledger.ndjson');
      const legacy: PerfLedgerEntry = {
        v: 1,
        commit: 'deadbeef00',
        recordedAt: '2026-12-12T10:00:00.000Z',
        hostClass: 'darwin-arm64',
        adapter: 'Apple M3 Pro · apple · metal-3',
        isSoftwareAdapter: false,
        gpuPassesMs: { 'gpu.terrain': { p50: 1.2, p95: 1.4 } },
        frameTotalMs: { 'great-noon-walk': { p50: 4.0, p95: 4.5 } },
      };
      await appendLedgerEntry(ledgerPath, legacy);

      const profile = resolveFeatureProfile('caves-lighting');
      const swResult = evaluateFeatureAttributionBundle({
        profile,
        activeRuns: [
          makeTrial({
            runIndex: 0,
            arm: 'off',
            env: {
              isSoftwareAdapter: true,
              timestamps: false,
              adapter: { vendor: 'google', architecture: 'cpu', description: 'Google SwiftShader' },
            },
          }),
          makeTrial({
            runIndex: 1,
            arm: 'on',
            env: {
              isSoftwareAdapter: true,
              timestamps: false,
              adapter: { vendor: 'google', architecture: 'cpu', description: 'Google SwiftShader' },
            },
          }),
        ],
        rerunCommand: 'cmd',
      });
      expect(swResult.activePair.validity).toBe('functional-check-only');
      expect(swResult.recommendation.verdict).toBe('functional-only-needs-hardware');
      expect(swResult.activePair.metrics.find((m) => m.metric === 'gpuSumP50Ms')?.note).toBe(
        'software-adapter-omitted',
      );

      const swLedger = attributionToPerfLedgerEntry({
        pair: swResult.activePair,
        revision: 'abc123456',
        hostClass: 'linux-x64',
      });
      expect(swLedger.gpuPassesMs).toEqual({});
      await expect(appendLedgerEntry(ledgerPath, swLedger)).rejects.toThrow(/software adapter/i);

      const hwResult = evaluateFeatureAttributionBundle({
        profile,
        activeRuns: [
          makeTrial({ runIndex: 0, arm: 'off', frameP50: 4.0, frameP95: 4.5 }),
          makeTrial({
            runIndex: 1,
            arm: 'on',
            frameP50: 4.6,
            frameP95: 5.2,
            targetPassP50: 0.52,
            targetPassP95: 0.62,
          }),
        ],
        rerunCommand: 'cmd',
      });
      const hwLedger = attributionToPerfLedgerEntry({
        pair: hwResult.activePair,
        revision: 'abc999999',
        hostClass: 'darwin-arm64',
      });
      await appendLedgerEntry(ledgerPath, hwLedger);

      const entries = await readLedger(ledgerPath);
      expect(entries.map((e) => e.commit)).toEqual(['deadbeef00', 'abc999999']);
      expect(detectLedgerRegressions(entries)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('supports matrix presets, CLI arg parsing, and offline --fixture JSON + Markdown end-to-end', async () => {
    expect(resolveFeatureMatrix('living-ring')).toEqual(['caves-lighting', 'weather', 'fauna']);
    expect(resolveFeatureMatrix('caves-lighting,taa')).toEqual(['caves-lighting', 'taa']);
    const parsed = parseAttributionArgs([
      '--matrix',
      'living-ring',
      '--pairs',
      '3',
      '--order',
      'baab',
      '--duration',
      '8',
      '--no-residency',
      '--json',
    ]);
    expect(parsed.matrix).toBe('living-ring');
    expect(parsed.pairs).toBe(3);
    expect(parsed.order).toBe('baab');
    expect(parsed.includeResidency).toBe(false);
    expect(parsed.json).toBe(true);

    const fixture: AttributionFixtureFile = {
      v: 1,
      gitSha: '5ac3403a0',
      branch: 'main',
      matrixName: 'caves-lighting',
      features: [
        {
          feature: 'caves-lighting',
          activeRuns: [
            makeTrial({ runIndex: 0, arm: 'off', frameP50: 4.0 }),
            makeTrial({ runIndex: 1, arm: 'on', frameP50: 4.5 }),
          ],
          dormantRuns: [
            makeTrial({
              runIndex: 0,
              arm: 'off',
              controlKind: 'dormant',
              sceneId: 'orbital-sunset-pan',
              frameP50: 3.0,
              targetPassP50: null,
              targetPassP95: null,
              observedPasses: ['gpu.sky'],
            }),
            makeTrial({
              runIndex: 1,
              arm: 'on',
              controlKind: 'dormant',
              sceneId: 'orbital-sunset-pan',
              frameP50: 3.01,
              targetPassP50: null,
              targetPassP95: null,
              observedPasses: ['gpu.sky'],
            }),
          ],
          residencySteps: [
            makeResidencyStep(0, 'A', 100_000_000, 90_000_000, 120),
            makeResidencyStep(1, 'B', 120_000_000, 110_000_000, 150),
            makeResidencyStep(2, 'A', 100_050_000, 90_020_000, 121),
          ],
        },
      ],
    };

    const evaluated = evaluateAttributionFixture(fixture);
    const md = formatAttributionMarkdownReport(evaluated);
    expect(md).toContain('# Per-Feature Cost Attribution Report');
    expect(md).toContain('Caves Lighting');
    expect(md).toContain('high-water-mark');

    const dir = mkdtempSync(join(tmpdir(), 'bench-attrib-cli-'));
    try {
      const fixPath = join(dir, 'fixture.json');
      const outPath = join(dir, 'out.json');
      const mdPath = join(dir, 'out.md');
      const ledgerPath = join(dir, 'ledger.ndjson');
      writeFileSync(fixPath, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');

      const cliOpts = parseAttributionArgs([
        '--fixture',
        fixPath,
        '--out',
        outPath,
        '--md',
        mdPath,
        '--append-ledger',
        ledgerPath,
        '--host-class',
        'darwin-arm64',
      ]);
      const ran = await runFeatureAttribution(cliOpts);
      expect(ran.ledgerAppended).toBe(1);
      expect(JSON.parse(readFileSync(outPath, 'utf8')).v).toBe(1);
      expect(readFileSync(mdPath, 'utf8')).toContain('Recommendation');
      expect((await readLedger(ledgerPath)).length).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
