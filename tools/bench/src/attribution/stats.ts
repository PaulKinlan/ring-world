import { buildInterleavedSchedule, summarizeSamples } from '../auto-research/hillclimb.ts';
import { formatAdapter, isSoftwareAdapter } from '../compare.ts';
import { type PassTiming, type PerfLedgerEntry, validateLedgerEntry } from '../ledger/schema.ts';
import type {
  AaControlSummary,
  AaMetricNoiseSummary,
  ArmDistribution,
  AttributionFeatureProfile,
  AttributionPhaseId,
  AttributionRecommendation,
  AttributionTrialRecord,
  MetricAttributionRow,
  MetricDeltaVerdict,
  MetricUnit,
  PairComparisonSummary,
  PairExperimentStatus,
  ResidencyClassification,
  ResidencyMetricAnalysis,
  ResidencyPointMetrics,
  ResidencySequenceAnalysis,
  ResidencyStepSample,
  ToggleEvidenceProof,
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

const NEAR_ZERO_FLOOR_BY_UNIT: Readonly<Record<MetricUnit, number>> = {
  ms: 0.05,
  bytes: 1024,
  count: 1,
  pct: 0.5,
};

export function finiteOrNull(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Object.is(value, -0) ? 0 : value;
}

function roundMetric(value: number, unit: MetricUnit): number {
  if (unit === 'bytes' || unit === 'count') return Math.round(value);
  if (unit === 'pct') return Math.round(value * 10) / 10;
  return Math.round(value * 1000) / 1000;
}

export const ATTRIBUTION_METRIC_DEFS: readonly AttributionMetricDef[] = [
  // Cold boot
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
  // First use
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
  // Steady play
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
  // Residency point snapshot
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
  if (safePairs === 1) {
    return order === 'baab' ? ['on', 'off'] : ['off', 'on'];
  }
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

function compareMetricRow(
  def: AttributionMetricDef,
  offRuns: readonly AttributionTrialRecord[],
  onRuns: readonly AttributionTrialRecord[],
  aaNoiseAbs: number | null,
  isSoftwareRun: boolean,
): MetricAttributionRow {
  const offFailed = offRuns.filter((r) => !r.ok).length;
  const onFailed = onRuns.filter((r) => !r.ok).length;
  const skipGpu = isSoftwareRun && def.gpuSensitive;
  const offDist = summarizeArmValues(
    skipGpu ? [] : offRuns.filter((r) => r.ok).map(def.extract),
    offFailed,
    def.unit,
  );
  const onDist = summarizeArmValues(
    skipGpu ? [] : onRuns.filter((r) => r.ok).map(def.extract),
    onFailed,
    def.unit,
  );

  if (skipGpu) {
    return {
      phase: def.phase,
      metric: def.metric,
      unit: def.unit,
      label: def.label,
      note: 'software-adapter-omitted',
      off: offDist,
      on: onDist,
      aaNoiseAbs: null,
      deltaAbs: null,
      deltaPct: null,
      deltaPctReason: 'missing-data',
      uncertaintyAbs: null,
      verdict: 'missing-data',
      reason: 'GPU metric omitted on software rasterizer (functional check only)',
    };
  }

  if (offDist.median === null || onDist.median === null) {
    return {
      phase: def.phase,
      metric: def.metric,
      unit: def.unit,
      label: def.label,
      note: def.note ?? 'unavailable',
      off: offDist,
      on: onDist,
      aaNoiseAbs,
      deltaAbs: null,
      deltaPct: null,
      deltaPctReason: 'missing-data',
      uncertaintyAbs: null,
      verdict: 'missing-data',
      reason: 'Unavailable in one or both arms (unknown never coerced to 0)',
    };
  }

  const deltaAbs = roundMetric(onDist.median - offDist.median, def.unit);
  const nearZero = Math.abs(offDist.median) < def.nearZeroDenominatorFloor;
  const deltaPct = nearZero
    ? null
    : roundMetric(((onDist.median - offDist.median) / Math.abs(offDist.median)) * 100, 'pct');
  const deltaPctReason: MetricAttributionRow['deltaPctReason'] = nearZero
    ? 'near-zero-denominator'
    : 'computed';

  const combinedIqr = Math.max(offDist.iqr ?? 0, onDist.iqr ?? 0);
  const noiseFloor = Math.max(aaNoiseAbs ?? 0, combinedIqr);
  const uncertaintyAbs = roundMetric(noiseFloor, def.unit);
  const iqrOverlaps =
    offDist.n >= 2 &&
    onDist.n >= 2 &&
    offDist.q1 !== null &&
    offDist.q3 !== null &&
    onDist.q1 !== null &&
    onDist.q3 !== null &&
    onDist.q1 <= offDist.q3 &&
    offDist.q1 <= onDist.q3;

  const absDelta = Math.abs(deltaAbs);
  let verdict: MetricDeltaVerdict;
  let reason: string;

  if (
    noiseFloor > def.minMeaningfulDelta &&
    absDelta <= noiseFloor * 1.25 &&
    (iqrOverlaps || offDist.n < 2 || onDist.n < 2 || (aaNoiseAbs ?? 0) >= absDelta)
  ) {
    verdict = 'inconclusive';
    reason = `Variation dominates (${absDelta} ${def.unit} delta <= ${roundMetric(noiseFloor * 1.25, def.unit)} ${def.unit} spread/A-A noise bound)`;
  } else if (iqrOverlaps && absDelta < Math.max(def.minMeaningfulDelta, noiseFloor * 1.25)) {
    verdict = 'inconclusive';
    reason = 'IQRs overlap inside noise floor';
  } else if (absDelta < def.minMeaningfulDelta) {
    verdict = nearZero && absDelta === 0 ? 'neutral' : nearZero ? 'near-zero-base' : 'neutral';
    reason = `Within negligible ${def.minMeaningfulDelta} ${def.unit} threshold`;
  } else if (deltaAbs > 0) {
    verdict = 'cost-increase';
    reason = `Exceeds noise floor (${roundMetric(noiseFloor, def.unit)} ${def.unit})`;
  } else {
    verdict = 'cost-decrease';
    reason = `Reduction exceeds noise floor (${roundMetric(noiseFloor, def.unit)} ${def.unit})`;
  }

  return {
    phase: def.phase,
    metric: def.metric,
    unit: def.unit,
    label: def.label,
    note: def.note,
    off: offDist,
    on: onDist,
    aaNoiseAbs,
    deltaAbs,
    deltaPct,
    deltaPctReason,
    uncertaintyAbs,
    verdict,
    reason,
  };
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values.map((s) => s.trim()).filter(Boolean))].sort();
}

function collectRunPassEvidence(runs: readonly AttributionTrialRecord[]): {
  effectiveFlags: string[];
  passes: string[];
  coalesced: string[];
  counts: string[];
  workers: string[];
} {
  const flags: string[] = [];
  const passes: string[] = [];
  const coalesced: string[] = [];
  const counts: string[] = [];
  const workers: string[] = [];
  for (const r of runs) {
    if (!r.ok) continue;
    flags.push(...r.evidence.effectiveFlags);
    passes.push(...r.evidence.observedPasses);
    for (const children of Object.values(r.evidence.observedCoalescedPasses)) {
      coalesced.push(...children);
    }
    counts.push(...Object.keys(r.evidence.observedCounts));
    workers.push(...r.evidence.observedWorkers);
  }
  return {
    effectiveFlags: uniqueSorted(flags),
    passes: uniqueSorted(passes),
    coalesced: uniqueSorted(coalesced),
    counts: uniqueSorted(counts),
    workers: uniqueSorted(workers),
  };
}

export function verifyToggleEvidence(
  profile: AttributionFeatureProfile,
  controlKind: 'active' | 'dormant',
  quality: 'low' | 'high',
  offRuns: readonly AttributionTrialRecord[],
  onRuns: readonly AttributionTrialRecord[],
  metrics: readonly MetricAttributionRow[],
): {
  readonly proof: ToggleEvidenceProof;
  readonly overrideStatus: PairExperimentStatus | null;
  readonly overrideReason: string | null;
} {
  if (quality === 'low' && !profile.tierSupport.low) {
    return {
      proof: {
        effectiveOnFlags: collectRunPassEvidence(onRuns).effectiveFlags,
        effectiveOffFlags: collectRunPassEvidence(offRuns).effectiveFlags,
        flagsDiffer: false,
        onPassesFound: collectRunPassEvidence(onRuns).passes,
        offPassesFound: collectRunPassEvidence(offRuns).passes,
        expectedEvidenceMatched: false,
        toggleVerified: false,
        detail: `Feature "${profile.feature}" is skipped by tier "${quality}"`,
      },
      overrideStatus: 'unsupported-tier',
      overrideReason: `Feature "${profile.feature}" is skipped on "${quality}" tier (dropOnLowStart); comparison is unsupported on low quality.`,
    };
  }

  const onEv = collectRunPassEvidence(onRuns);
  const offEv = collectRunPassEvidence(offRuns);
  const flagsDiffer =
    onEv.effectiveFlags.length !== offEv.effectiveFlags.length ||
    onEv.effectiveFlags.some((f, idx) => f !== offEv.effectiveFlags[idx]);

  const expectedSet = new Set([
    ...profile.expectedPassMetrics,
    ...profile.expectedCoalescedNames,
    ...profile.expectedCpuOrWorkerMetrics,
  ]);
  const onMatchedExpected =
    onEv.passes.some((p) => expectedSet.has(p)) ||
    onEv.coalesced.some((c) => expectedSet.has(c)) ||
    onEv.counts.some((k) => expectedSet.has(k) || k.includes(profile.feature.replace(/-/g, '_')));

  const passSetsDiffer =
    onEv.passes.join('|') !== offEv.passes.join('|') ||
    onEv.coalesced.join('|') !== offEv.coalesced.join('|');
  const anyDirectionalDelta = metrics.some(
    (m) => m.verdict === 'cost-increase' || m.verdict === 'cost-decrease',
  );

  if (!flagsDiffer) {
    return {
      proof: {
        effectiveOnFlags: onEv.effectiveFlags,
        effectiveOffFlags: offEv.effectiveFlags,
        flagsDiffer: false,
        onPassesFound: onEv.passes,
        offPassesFound: offEv.passes,
        expectedEvidenceMatched: onMatchedExpected,
        toggleVerified: false,
        detail: `Identical effective flags between ON and OFF arms (${onEv.effectiveFlags.join(', ') || 'none'})`,
      },
      overrideStatus: 'ineffective-toggle',
      overrideReason: 'Effective flags identical across ON and OFF arms; toggle had no effect.',
    };
  }

  if (
    controlKind === 'active' &&
    !onMatchedExpected &&
    !passSetsDiffer &&
    !anyDirectionalDelta &&
    onRuns.some((r) => r.ok) &&
    offRuns.some((r) => r.ok)
  ) {
    return {
      proof: {
        effectiveOnFlags: onEv.effectiveFlags,
        effectiveOffFlags: offEv.effectiveFlags,
        flagsDiffer: true,
        onPassesFound: onEv.passes,
        offPassesFound: offEv.passes,
        expectedEvidenceMatched: false,
        toggleVerified: false,
        detail:
          'Effective flags changed, but ON arm showed zero expected pass/coalesced/worker evidence and zero measurable delta vs OFF',
      },
      overrideStatus: 'ineffective-toggle',
      overrideReason: `Ineffective toggle on active scene: flags differed (${profile.feature}), yet pass/worker evidence and timing/transfer metrics showed no active effect.`,
    };
  }

  const toggleVerified =
    flagsDiffer &&
    (controlKind === 'dormant' || onMatchedExpected || passSetsDiffer || anyDirectionalDelta);
  return {
    proof: {
      effectiveOnFlags: onEv.effectiveFlags,
      effectiveOffFlags: offEv.effectiveFlags,
      flagsDiffer,
      onPassesFound: onEv.passes,
      offPassesFound: offEv.passes,
      expectedEvidenceMatched: onMatchedExpected,
      toggleVerified,
      detail: onMatchedExpected
        ? `Verified active flag + pass/worker evidence (${
            onEv.passes
              .filter((p) => expectedSet.has(p))
              .concat(onEv.coalesced.filter((c) => expectedSet.has(c)))
              .join(', ') || 'matched'
          })`
        : 'Verified effective flag separation across arms',
    },
    overrideStatus: null,
    overrideReason: null,
  };
}

export function analyzePairComparison(opts: {
  readonly profile: AttributionFeatureProfile;
  readonly controlKind: 'active' | 'dormant';
  readonly runs: readonly AttributionTrialRecord[];
  readonly aaControl?: AaControlSummary | null;
}): PairComparisonSummary {
  const safeRuns = Array.isArray(opts.runs) ? opts.runs : [];
  const offRuns = safeRuns.filter((r) => r.arm === 'off');
  const onRuns = safeRuns.filter((r) => r.arm === 'on');
  const first = safeRuns[0];
  const quality = first?.environment.quality ?? 'high';
  const sceneId =
    first?.sceneId ??
    (opts.controlKind === 'active' ? opts.profile.activeSceneId : opts.profile.dormantSceneId);
  const address = first?.address ?? '';
  const isSoftwareRun = safeRuns.some((r) => {
    const sw = r.environment.isSoftwareAdapter || isSoftwareAdapter(r.environment.adapter);
    return sw;
  });
  const validity = isSoftwareRun ? 'functional-check-only' : 'hardware-comparable';
  const aaMap = new Map<string, number | null>();
  for (const a of opts.aaControl?.metrics ?? []) {
    aaMap.set(`${a.phase}:${a.metric}`, a.noiseFloorAbs);
  }

  const rows = ATTRIBUTION_METRIC_DEFS.map((def) =>
    compareMetricRow(
      def,
      offRuns,
      onRuns,
      aaMap.get(`${def.phase}:${def.metric}`) ?? null,
      isSoftwareRun,
    ),
  );

  const failedRuns = safeRuns.filter((r) => !r.ok).length;
  const okOff = offRuns.filter((r) => r.ok).length;
  const okOn = onRuns.filter((r) => r.ok).length;

  const { proof, overrideStatus, overrideReason } = verifyToggleEvidence(
    opts.profile,
    opts.controlKind,
    quality,
    offRuns,
    onRuns,
    rows,
  );

  let status: PairExperimentStatus;
  let statusReason: string;
  if (overrideStatus === 'unsupported-tier' || overrideStatus === 'ineffective-toggle') {
    status = overrideStatus;
    statusReason = overrideReason ?? 'Toggle did not activate under test conditions';
  } else if (okOff === 0 || okOn === 0) {
    status = 'failed';
    statusReason = `Missing valid completed runs (off ok=${okOff}/${offRuns.length}, on ok=${okOn}/${onRuns.length})`;
  } else if (isSoftwareRun) {
    status = 'functional-check-only';
    statusReason =
      'Software WebGPU adapter detected; CPU/transfer checks verified functionally, GPU timings omitted per 2026-12-08-rr4-real-gpu-checks';
  } else {
    const directionalCount = rows.filter(
      (r) => r.verdict === 'cost-increase' || r.verdict === 'cost-decrease',
    ).length;
    const inconclusiveCount = rows.filter((r) => r.verdict === 'inconclusive').length;
    if (directionalCount === 0 && inconclusiveCount > 0) {
      status = 'inconclusive';
      statusReason = `Variation dominates across ${inconclusiveCount} metric(s); rerun with more pairs or quieter host`;
    } else {
      status = 'measured';
      statusReason =
        inconclusiveCount > 0
          ? `Measured (${directionalCount} directional delta(s), ${inconclusiveCount} inconclusive)`
          : `Measured (${directionalCount} directional delta(s))`;
    }
  }

  return {
    feature: opts.profile.feature,
    controlKind: opts.controlKind,
    sceneId,
    address,
    quality,
    status,
    validity,
    statusReason,
    schedule: safeRuns.map((r) => (r.arm === 'on' ? 'on' : 'off')),
    totalRuns: safeRuns.length,
    failedRuns,
    coupledDependencies: opts.profile.coupledDependencies,
    coupledNotes: opts.profile.coupledNotes,
    evidenceProof: proof,
    metrics: rows,
    runs: safeRuns,
  };
}

interface ResidencyFieldDef {
  readonly key: keyof Omit<ResidencyPointMetrics, 'workerWasmMemoryMethod'>;
  readonly label: string;
  readonly unit: MetricUnit;
  readonly noiseFloor: number;
}

const RESIDENCY_FIELD_DEFS: readonly ResidencyFieldDef[] = [
  {
    key: 'workerWasmMemoryBytes',
    label: 'Worker + WASM / UA Memory',
    unit: 'bytes',
    noiseFloor: 256 * 1024,
  },
  {
    key: 'jsHeapUsedBytes',
    label: 'JS Heap Used (estimate)',
    unit: 'bytes',
    noiseFloor: 256 * 1024,
  },
  {
    key: 'gpuMemoryEstBytes',
    label: 'GPU VRAM (estimate)',
    unit: 'bytes',
    noiseFloor: 128 * 1024,
  },
  {
    key: 'gpuResourceCount',
    label: 'GPU Resource Count',
    unit: 'count',
    noiseFloor: 2,
  },
  {
    key: 'resourceCount',
    label: 'Network/Page Resource Entries',
    unit: 'count',
    noiseFloor: 2,
  },
];

export function analyzeResidencySequence(opts: {
  readonly feature: string;
  readonly quality: 'low' | 'high';
  readonly ringAAddress: string;
  readonly ringBAddress: string;
  readonly steps: readonly ResidencyStepSample[];
}): ResidencySequenceAnalysis {
  const safeSteps = Array.isArray(opts.steps) ? opts.steps : [];
  const onlyA = safeSteps.filter((s) => s.ok && s.ringLabel === 'A');
  const onlyB = safeSteps.filter((s) => s.ok && s.ringLabel === 'B');

  const firstMethod = safeSteps.find((s) => s.ok)?.metrics.workerWasmMemoryMethod ?? 'unavailable';

  const metricAnalyses: ResidencyMetricAnalysis[] = RESIDENCY_FIELD_DEFS.map((field) => {
    const aVals = onlyA.map((s) => finiteOrNull(s.metrics[field.key]));
    const bVals = onlyB.map((s) => finiteOrNull(s.metrics[field.key]));
    const finiteA = aVals.filter((v): v is number => v !== null);
    const finiteB = bVals.filter((v): v is number => v !== null);
    const initialA = finiteA[0] ?? null;
    const finalA = finiteA.length >= 2 ? (finiteA[finiteA.length - 1] ?? null) : null;
    const peakB = finiteB.length > 0 ? Math.max(...finiteB) : null;

    const stepDeltasA: (number | null)[] = [];
    for (let i = 1; i < aVals.length; i++) {
      const prev = aVals[i - 1];
      const cur = aVals[i];
      stepDeltasA.push(
        prev !== null && prev !== undefined && cur !== null && cur !== undefined
          ? roundMetric(cur - prev, field.unit)
          : null,
      );
    }

    const methodNote =
      field.key === 'workerWasmMemoryBytes'
        ? firstMethod
        : field.key === 'jsHeapUsedBytes' || field.key === 'gpuMemoryEstBytes'
          ? 'labelled-estimate'
          : 'measured';

    if (initialA === null || finalA === null || peakB === null) {
      return {
        metric: field.key,
        label: field.label,
        unit: field.unit,
        methodNote,
        aValues: aVals,
        bValues: bVals,
        initialA,
        peakB,
        finalA,
        highWaterDelta: null,
        retainedGrowth: null,
        retainedGrowthPct: null,
        stepDeltasA,
        classification: 'missing-data',
        reason: 'Missing A0, B, or settled return A sample',
      };
    }

    const highWaterDelta = roundMetric(peakB - initialA, field.unit);
    const retainedGrowth = roundMetric(finalA - initialA, field.unit);
    const nearZero = Math.abs(initialA) < NEAR_ZERO_FLOOR_BY_UNIT[field.unit];
    const retainedGrowthPct = nearZero
      ? null
      : roundMetric((retainedGrowth / Math.abs(initialA)) * 100, 'pct');

    let classification: ResidencyClassification;
    let reason: string;

    if (finiteA.length >= 3) {
      const laterStepDeltas = stepDeltasA.slice(1).filter((d): d is number => d !== null);
      const continuedIncrease = laterStepDeltas.some((d) => d > field.noiseFloor);
      const firstJump = stepDeltasA[0] ?? 0;
      if (retainedGrowth > field.noiseFloor && continuedIncrease) {
        classification = 'continued-growth';
        reason = `Sustained retained growth across visits (${stepDeltasA.map((d) => (d === null ? 'n/a' : String(d))).join(' -> ')})`;
      } else if (
        retainedGrowth > field.noiseFloor &&
        firstJump > field.noiseFloor &&
        !continuedIncrease
      ) {
        classification = 'high-water-plateau';
        reason = `One-time warm-cache retention on A1 (+${firstJump}), then settled flat across subsequent cycles`;
      } else if (
        highWaterDelta > field.noiseFloor &&
        Math.abs(retainedGrowth) <= field.noiseFloor
      ) {
        classification = 'high-water-mark';
        reason = `Peak B +${highWaterDelta} above A0, returned within ${field.noiseFloor} noise floor on return to A`;
      } else {
        classification = 'flat';
        reason = `No significant peak or retained shift across ${finiteA.length} A visits`;
      }
    } else if (retainedGrowth > field.noiseFloor) {
      classification = 'possible-retained-growth';
      reason = `Single A->B->A cycle retained +${retainedGrowth}; run >=2 cycles to separate warm-cache plateau from true leak`;
    } else if (highWaterDelta > field.noiseFloor) {
      classification = 'high-water-mark';
      reason = `Peak B +${highWaterDelta} settled back within ${field.noiseFloor} tolerance on return A`;
    } else {
      classification = 'flat';
      reason = 'Flat residency within tolerance';
    }

    return {
      metric: field.key,
      label: field.label,
      unit: field.unit,
      methodNote,
      aValues: aVals,
      bValues: bVals,
      initialA,
      peakB,
      finalA,
      highWaterDelta,
      retainedGrowth,
      retainedGrowthPct,
      stepDeltasA,
      classification,
      reason,
    };
  });

  const priority: readonly ResidencyClassification[] = [
    'continued-growth',
    'possible-retained-growth',
    'high-water-plateau',
    'high-water-mark',
    'flat',
    'missing-data',
  ];
  let overallClassification: ResidencyClassification = 'missing-data';
  for (const p of priority) {
    if (metricAnalyses.some((m) => m.classification === p)) {
      overallClassification = p;
      break;
    }
  }

  return {
    feature: opts.feature,
    quality: opts.quality,
    ringAAddress: opts.ringAAddress,
    ringBAddress: opts.ringBAddress,
    cycles: Math.max(1, onlyB.length),
    steps: safeSteps,
    metrics: metricAnalyses,
    overallClassification,
    detail:
      metricAnalyses.find((m) => m.classification === overallClassification)?.reason ??
      'Residency analysis incomplete',
  };
}

function findRow(pair: PairComparisonSummary, metric: string): MetricAttributionRow | undefined {
  return pair.metrics.find((m) => m.metric === metric);
}

function fmtSupport(row: MetricAttributionRow | undefined, fallbackLabel: string): string | null {
  if (!row || row.off.median === null || row.on.median === null || row.deltaAbs === null) {
    return null;
  }
  const pct =
    row.deltaPct !== null
      ? ` (${row.deltaPct >= 0 ? '+' : ''}${row.deltaPct}%)`
      : ' (pct n/a: near-zero base)';
  return `${fallbackLabel}: ${row.off.median} -> ${row.on.median} ${row.unit} (delta ${row.deltaAbs >= 0 ? '+' : ''}${row.deltaAbs} ${row.unit}${pct}, verdict=${row.verdict})`;
}

export function buildAttributionRecommendation(opts: {
  readonly profile: AttributionFeatureProfile;
  readonly activePair: PairComparisonSummary;
  readonly dormantPair: PairComparisonSummary | null;
  readonly residency: ResidencySequenceAnalysis | null;
  readonly rerunCommand: string;
}): AttributionRecommendation {
  const { activePair, dormantPair, residency, profile, rerunCommand } = opts;
  const supporting: string[] = [];
  for (const m of [
    'frameTimeP50Ms',
    'frameTimeP95Ms',
    'targetPassP50Ms',
    'gpuSumP50Ms',
    'firstFrameMs',
    'totalTransferredBytes',
  ]) {
    const line = fmtSupport(findRow(activePair, m), findRow(activePair, m)?.label ?? m);
    if (line) supporting.push(line);
  }
  if (dormantPair) {
    const dormantFrame = fmtSupport(
      findRow(dormantPair, 'frameTimeP50Ms'),
      'Dormant control Frame p50',
    );
    if (dormantFrame) supporting.push(dormantFrame);
  }
  if (residency) {
    supporting.push(
      `Residency (A->B->A): ${residency.overallClassification} — ${residency.detail}`,
    );
  }

  const frameRow = findRow(activePair, 'frameTimeP50Ms');
  const uncertaintyParts: string[] = [];
  if (frameRow?.aaNoiseAbs !== null && frameRow?.aaNoiseAbs !== undefined) {
    uncertaintyParts.push(`A/A frame p50 noise floor +/-${frameRow.aaNoiseAbs} ms`);
  }
  if (frameRow?.uncertaintyAbs !== null && frameRow?.uncertaintyAbs !== undefined) {
    uncertaintyParts.push(`paired spread +/-${frameRow.uncertaintyAbs} ms`);
  }
  if (activePair.failedRuns > 0) {
    uncertaintyParts.push(`${activePair.failedRuns}/${activePair.totalRuns} failed run(s)`);
  }
  if (profile.coupledDependencies.length > 0) {
    uncertaintyParts.push(`coupled bundle includes [${profile.coupledDependencies.join(', ')}]`);
  }

  const downstreamTargets = ['#5991', '#5982'];

  if (
    activePair.status === 'failed' ||
    activePair.status === 'ineffective-toggle' ||
    activePair.status === 'unsupported-tier'
  ) {
    return {
      verdict: 'invalid-experiment',
      summary: `Do not draw performance or default-shipping conclusions from this run (${activePair.status}: ${activePair.statusReason}).`,
      supportingNumbers: supporting,
      uncertainty: uncertaintyParts.join('; ') || activePair.statusReason,
      rerunCommand,
      downstreamTargets,
    };
  }

  if (activePair.validity === 'functional-check-only') {
    return {
      verdict: 'functional-only-needs-hardware',
      summary:
        'Functional check only (software WebGPU adapter): flag toggle, CPU/transfer delta, and teardown executed without error, but hardware GPU pass budgets remain unverified until measured on real Apple Metal / discrete GPU hardware.',
      supportingNumbers: supporting,
      uncertainty:
        uncertaintyParts.join('; ') || 'Software adapter disables GPU timestamp conclusions.',
      rerunCommand,
      downstreamTargets,
    };
  }

  if (activePair.status === 'inconclusive') {
    return {
      verdict: 'inconclusive-rerun',
      summary: `Inconclusive on hardware: observed deltas are inside run-to-run / A-A noise (${activePair.statusReason}). Increase --pairs or verify dormant vs active placement before updating #5982/#5991.`,
      supportingNumbers: supporting,
      uncertainty: uncertaintyParts.join('; ') || 'Variation exceeds signal.',
      rerunCommand,
      downstreamTargets,
    };
  }

  const leakDetected =
    residency?.overallClassification === 'continued-growth' ||
    residency?.overallClassification === 'possible-retained-growth';
  const targetPass = findRow(activePair, 'targetPassP95Ms');
  const highFrameCost =
    (frameRow?.verdict === 'cost-increase' && (frameRow.deltaAbs ?? 0) > 1.0) ||
    (targetPass?.verdict === 'cost-increase' && (targetPass.on.median ?? 0) > 1.5);

  if (leakDetected || highFrameCost) {
    return {
      verdict: 'optimize-or-guard',
      summary: leakDetected
        ? `Keep toggle opt-out documented in #5982 and investigate retained memory growth across A->B->A ring switches before treating ${profile.feature} as leak-free.`
        : `Attributed cost exceeds 1 ms frame/pass budget impact on High; surface qualitative High-cost guidance in #5982 or optimize before broadening defaults.`,
      supportingNumbers: supporting,
      uncertainty: uncertaintyParts.join('; ') || 'Comparable hardware measurements complete.',
      rerunCommand,
      downstreamTargets,
    };
  }

  return {
    verdict: 'accept-within-budget',
    summary: `${profile.label} stays within hardware frame budget on tested scene and shows no continued residency growth across A->B->A switches.`,
    supportingNumbers: supporting,
    uncertainty: uncertaintyParts.join('; ') || 'Comparable hardware measurements complete.',
    rerunCommand,
    downstreamTargets,
  };
}

/** Converts a hardware-comparable attribution summary into an optional `PerfLedgerEntry` without breaking v1 history. */
export function attributionToPerfLedgerEntry(opts: {
  readonly pair: PairComparisonSummary;
  readonly revision: string;
  readonly hostClass: string;
  readonly timestamp?: string;
}): PerfLedgerEntry {
  const { pair } = opts;
  const firstEnv = pair.runs.find((r) => r.ok)?.environment;
  if (!firstEnv) {
    throw new Error(
      'Cannot convert failed attribution pair with zero valid runs into PerfLedgerEntry',
    );
  }
  const gpuPassesMs: Record<string, PassTiming> = {};
  const frameTotalMs: Record<string, PassTiming> = {};
  const frameP50 = pair.metrics.find((m) => m.metric === 'frameTimeP50Ms')?.on.median;
  const frameP95 = pair.metrics.find((m) => m.metric === 'frameTimeP95Ms')?.on.median;
  if (frameP50 !== null && frameP50 !== undefined && frameP95 !== null && frameP95 !== undefined) {
    frameTotalMs[`${pair.sceneId}:${pair.feature}`] = { p50: frameP50, p95: frameP95 };
  }
  const onPassesP50 = new Map<string, number[]>();
  const onPassesP95 = new Map<string, number[]>();
  for (const r of pair.runs) {
    if (!r.ok || r.arm !== 'on') continue;
    for (const [pass, val] of Object.entries(r.steadyPlay.gpuPassesP50)) {
      const list = onPassesP50.get(pass) ?? [];
      list.push(val);
      onPassesP50.set(pass, list);
    }
    for (const [pass, val] of Object.entries(r.steadyPlay.gpuPassesP95)) {
      const list = onPassesP95.get(pass) ?? [];
      list.push(val);
      onPassesP95.set(pass, list);
    }
  }
  if (!firstEnv.isSoftwareAdapter) {
    for (const [pass, vals50] of onPassesP50.entries()) {
      const vals95 = onPassesP95.get(pass) ?? vals50;
      const s50 = summarizeSamples(vals50);
      const s95 = summarizeSamples(vals95);
      if (s50.count > 0 && s95.count > 0) {
        gpuPassesMs[pass] = {
          p50: roundMetric(s50.median, 'ms'),
          p95: roundMetric(s95.median, 'ms'),
        };
      }
    }
  }

  return validateLedgerEntry({
    v: 1,
    commit: opts.revision || firstEnv.revision || 'unknown',
    recordedAt: opts.timestamp ?? new Date().toISOString(),
    hostClass: opts.hostClass,
    adapter: formatAdapter(firstEnv.adapter),
    isSoftwareAdapter: pair.validity === 'functional-check-only',
    gpuPassesMs,
    frameTotalMs,
  });
}
