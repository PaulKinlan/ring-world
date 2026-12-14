import { buildInterleavedSchedule, summarizeSamples } from '../auto-research/hillclimb.ts';
import type {
  AaControlSummary,
  AaMetricNoiseSummary,
  ArmDistribution,
  AttributionPhaseId,
  AttributionTrialRecord,
  MetricUnit,
} from './types.ts';

export interface AttributionMetricDef {
  readonly phase: AttributionPhaseId;
  readonly metric: string;
  readonly label: string;
  readonly unit: MetricUnit;
  readonly note: string | null;
  readonly nearZeroDenominatorFloor: number;
  readonly minMeaningfulDelta: number;
  readonly gpuSensitive: boolean;
  readonly extract: (trial: AttributionTrialRecord) => number | null;
}

export const NEAR_ZERO_FLOOR_BY_UNIT: Readonly<Record<MetricUnit, number>> = {
  ms: 0.05,
  bytes: 1024,
  count: 1,
  pct: 0.5,
};

export function finiteOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Object.is(value, -0) ? 0 : value;
}

export function roundMetric(value: number, unit: MetricUnit): number {
  if (unit === 'bytes' || unit === 'count') return Math.round(value);
  if (unit === 'pct') return Math.round(value * 10) / 10;
  return Math.round(value * 1000) / 1000;
}

export const ATTRIBUTION_METRIC_DEFS: readonly AttributionMetricDef[] = [
  {
    phase: 'coldBoot',
    metric: 'transferredJsBytes',
    label: 'Transferred JS',
    unit: 'bytes',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.bytes,
    minMeaningfulDelta: 4 * 1024,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.coldBoot.transferredJsBytes),
  },
  {
    phase: 'coldBoot',
    metric: 'transferredWasmBytes',
    label: 'Transferred WASM',
    unit: 'bytes',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.bytes,
    minMeaningfulDelta: 4 * 1024,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.coldBoot.transferredWasmBytes),
  },
  {
    phase: 'coldBoot',
    metric: 'totalTransferredBytes',
    label: 'Total transferred',
    unit: 'bytes',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.bytes,
    minMeaningfulDelta: 4 * 1024,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.coldBoot.totalTransferredBytes),
  },
  {
    phase: 'coldBoot',
    metric: 'parseCompileMs',
    label: 'Parse & compile',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 1,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.coldBoot.parseCompileMs),
  },
  {
    phase: 'coldBoot',
    metric: 'workerReadinessMs',
    label: 'Worker readiness',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 2,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.coldBoot.workerReadinessMs),
  },
  {
    phase: 'coldBoot',
    metric: 'firstFrameMs',
    label: 'First frame',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 5,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.coldBoot.firstFrameMs),
  },
  {
    phase: 'coldBoot',
    metric: 'firstMovementMs',
    label: 'First movement',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 5,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.coldBoot.firstMovementMs),
  },
  {
    phase: 'coldBoot',
    metric: 'coldLoafMaxMs',
    label: 'Cold max LoAF',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 2,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.coldBoot.coldLoafMaxMs),
  },
  {
    phase: 'coldBoot',
    metric: 'coldLongTaskCount',
    label: 'Cold long tasks',
    unit: 'count',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.count,
    minMeaningfulDelta: 1,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.coldBoot.coldLongTaskCount),
  },
  {
    phase: 'firstUse',
    metric: 'pipelineOrShaderStallMs',
    label: 'Pipeline/shader stall',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 1,
    gpuSensitive: true,
    extract: (t) => finiteOrNull(t.firstUse.pipelineOrShaderStallMs),
  },
  {
    phase: 'firstUse',
    metric: 'firstUseLongestFrameMs',
    label: 'First-use longest frame',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 2,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.firstUse.firstUseLongestFrameMs),
  },
  {
    phase: 'firstUse',
    metric: 'firstUseLoafCount',
    label: 'First-use LoAF count',
    unit: 'count',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.count,
    minMeaningfulDelta: 1,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.firstUse.firstUseLoafCount),
  },
  {
    phase: 'steadyPlay',
    metric: 'frameTimeP50Ms',
    label: 'Frame p50',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.05,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.steadyPlay.frameTimeP50Ms),
  },
  {
    phase: 'steadyPlay',
    metric: 'frameTimeP95Ms',
    label: 'Frame p95',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.08,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.steadyPlay.frameTimeP95Ms),
  },
  {
    phase: 'steadyPlay',
    metric: 'frameTimeP99Ms',
    label: 'Frame p99',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.1,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.steadyPlay.frameTimeP99Ms),
  },
  {
    phase: 'steadyPlay',
    metric: 'frameTimeMaxMs',
    label: 'Frame max',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.25,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.steadyPlay.frameTimeMaxMs),
  },
  {
    phase: 'steadyPlay',
    metric: 'longFrameCount',
    label: 'Long frames (>50 ms)',
    unit: 'count',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.count,
    minMeaningfulDelta: 1,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.steadyPlay.longFrameCount),
  },
  {
    phase: 'steadyPlay',
    metric: 'simTickP50Ms',
    label: 'Sim tick p50',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.05,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.steadyPlay.simTickP50Ms),
  },
  {
    phase: 'steadyPlay',
    metric: 'simTickP95Ms',
    label: 'Sim tick p95',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.08,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.steadyPlay.simTickP95Ms),
  },
  {
    phase: 'steadyPlay',
    metric: 'renderEncodeP50Ms',
    label: 'Render encode p50',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.05,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.steadyPlay.renderEncodeP50Ms),
  },
  {
    phase: 'steadyPlay',
    metric: 'gpuSumP50Ms',
    label: 'GPU passes sum p50',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.05,
    gpuSensitive: true,
    extract: (t) => finiteOrNull(t.steadyPlay.gpuSumP50Ms),
  },
  {
    phase: 'steadyPlay',
    metric: 'gpuSumP95Ms',
    label: 'GPU passes sum p95',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.08,
    gpuSensitive: true,
    extract: (t) => finiteOrNull(t.steadyPlay.gpuSumP95Ms),
  },
  {
    phase: 'steadyPlay',
    metric: 'targetPassP50Ms',
    label: 'Target GPU pass p50',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.05,
    gpuSensitive: true,
    extract: (t) => finiteOrNull(t.steadyPlay.targetPassP50Ms),
  },
  {
    phase: 'steadyPlay',
    metric: 'targetPassP95Ms',
    label: 'Target GPU pass p95',
    unit: 'ms',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.ms,
    minMeaningfulDelta: 0.08,
    gpuSensitive: true,
    extract: (t) => finiteOrNull(t.steadyPlay.targetPassP95Ms),
  },
  {
    phase: 'residency',
    metric: 'workerWasmMemoryBytes',
    label: 'UA / Worker+WASM memory',
    unit: 'bytes',
    note: 'labelled-estimate-when-snapshot',
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.bytes,
    minMeaningfulDelta: 64 * 1024,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.residencyPoint.workerWasmMemoryBytes),
  },
  {
    phase: 'residency',
    metric: 'jsHeapUsedBytes',
    label: 'Main JS heap used',
    unit: 'bytes',
    note: 'labelled-estimate',
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.bytes,
    minMeaningfulDelta: 128 * 1024,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.residencyPoint.jsHeapUsedBytes),
  },
  {
    phase: 'residency',
    metric: 'gpuMemoryEstBytes',
    label: 'GPU memory (VRAM est.)',
    unit: 'bytes',
    note: 'labelled-estimate',
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.bytes,
    minMeaningfulDelta: 64 * 1024,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.residencyPoint.gpuMemoryEstBytes),
  },
  {
    phase: 'residency',
    metric: 'gpuResourceCount',
    label: 'GPU resources',
    unit: 'count',
    note: null,
    nearZeroDenominatorFloor: NEAR_ZERO_FLOOR_BY_UNIT.count,
    minMeaningfulDelta: 1,
    gpuSensitive: false,
    extract: (t) => finiteOrNull(t.residencyPoint.gpuResourceCount),
  },
];

export function buildAlternatingSchedule(
  pairs: number,
  order: 'abba' | 'baab' = 'abba',
): ('off' | 'on')[] {
  const safePairs = Number.isInteger(pairs) && pairs >= 1 ? pairs : 2;
  if (safePairs === 1) return order === 'baab' ? ['on', 'off'] : ['off', 'on'];
  const tokens = buildInterleavedSchedule(
    order === 'baab' ? 'BAAB' : 'ABBA',
    Math.ceil(safePairs / 2),
  );
  return tokens.slice(0, safePairs * 2).map((t) => (t === 'A' ? 'off' : 'on'));
}

export function summarizeArmValues(
  rawValues: readonly (number | null | undefined)[],
  failedCount: number,
  unit: MetricUnit,
): ArmDistribution {
  const finite: number[] = [];
  for (const v of rawValues) {
    const f = finiteOrNull(v);
    if (f !== null) finite.push(f);
  }
  if (finite.length === 0) {
    return {
      n: 0,
      failedCount,
      values: [],
      min: null,
      q1: null,
      median: null,
      q3: null,
      max: null,
      iqr: null,
      spread: null,
      mean: null,
      stddev: null,
      cvPct: null,
    };
  }
  const s = summarizeSamples(finite);
  return {
    n: s.count,
    failedCount,
    values: finite.map((v) => roundMetric(v, unit)),
    min: roundMetric(s.min, unit),
    q1: roundMetric(s.q1, unit),
    median: roundMetric(s.median, unit),
    q3: roundMetric(s.q3, unit),
    max: roundMetric(s.max, unit),
    iqr: roundMetric(s.iqr, unit),
    spread: roundMetric(s.max - s.min, unit),
    mean: roundMetric(s.mean, unit),
    stddev: roundMetric(s.stddev, unit),
    cvPct: roundMetric(s.cvPct, 'pct'),
  };
}

export function analyzeAaControl(runs: readonly AttributionTrialRecord[]): AaControlSummary {
  const safeRuns = Array.isArray(runs) ? runs : [];
  const first = safeRuns[0];
  const groupA = safeRuns.filter((r) => r.ok && r.arm === 'aa-a');
  const groupB = safeRuns.filter((r) => r.ok && r.arm === 'aa-b');
  const okAll = safeRuns.filter((r) => r.ok);
  const splitIdx = Math.ceil(okAll.length / 2);
  const effectiveA = groupA.length > 0 ? groupA : okAll.slice(0, splitIdx);
  const effectiveB = groupB.length > 0 ? groupB : okAll.slice(splitIdx);
  const failedCount = safeRuns.filter((r) => !r.ok).length;

  const metrics: AaMetricNoiseSummary[] = [];
  for (const def of ATTRIBUTION_METRIC_DEFS) {
    const aVals = effectiveA.map(def.extract).filter((v): v is number => v !== null);
    const bVals = effectiveB.map(def.extract).filter((v): v is number => v !== null);
    const distA = summarizeArmValues(aVals, 0, def.unit);
    const distB = summarizeArmValues(bVals, 0, def.unit);
    const allDist = summarizeArmValues([...aVals, ...bVals], failedCount, def.unit);
    const medianDiffAbs =
      distA.median !== null && distB.median !== null
        ? roundMetric(Math.abs(distB.median - distA.median), def.unit)
        : null;
    const pooledIqr = allDist.iqr;
    const candidates = [medianDiffAbs, pooledIqr].filter((v): v is number => v !== null);
    const noiseFloorAbs =
      candidates.length > 0 ? roundMetric(Math.max(...candidates), def.unit) : null;
    metrics.push({
      phase: def.phase,
      metric: def.metric,
      unit: def.unit,
      nA: distA.n,
      nB: distB.n,
      failedCount,
      medianA: distA.median,
      medianB: distB.median,
      medianDiffAbs,
      pooledIqr,
      noiseFloorAbs,
    });
  }

  return {
    sceneId: first?.sceneId ?? 'unknown',
    address: first?.address ?? '',
    quality: first?.environment.quality ?? 'high',
    flags: first?.evidence.requestedFlags ?? [],
    totalRuns: safeRuns.length,
    failedRuns: failedCount,
    metrics,
    runs: safeRuns,
  };
}
