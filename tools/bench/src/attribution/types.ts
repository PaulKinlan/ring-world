import type { AdapterInfo, BenchQuality, BenchViewport } from '../types.ts';

export type MetricUnit = 'ms' | 'bytes' | 'count' | 'pct';

export type AttributionPhaseId = 'coldBoot' | 'firstUse' | 'steadyPlay' | 'residency';

export type MetricDeltaVerdict =
  | 'cost-increase'
  | 'cost-decrease'
  | 'neutral'
  | 'inconclusive'
  | 'missing-data'
  | 'near-zero-base';

export type PairExperimentStatus =
  | 'measured'
  | 'inconclusive'
  | 'ineffective-toggle'
  | 'unsupported-tier'
  | 'failed'
  | 'functional-check-only';

export type ResidencyClassification =
  | 'flat'
  | 'high-water-mark'
  | 'high-water-plateau'
  | 'possible-retained-growth'
  | 'continued-growth'
  | 'missing-data';

export interface FeatureTierSupport {
  readonly high: boolean;
  readonly low: boolean;
}

export interface AttributionFeatureProfile {
  readonly feature: string;
  readonly label: string;
  readonly onFlags: readonly string[];
  readonly offFlags: readonly string[];
  readonly coupledDependencies: readonly string[];
  readonly coupledNotes: string;
  readonly activeSceneId: string;
  readonly dormantSceneId: string;
  readonly tierSupport: FeatureTierSupport;
  readonly expectedPassMetrics: readonly string[];
  readonly expectedCoalescedNames: readonly string[];
  readonly expectedCpuOrWorkerMetrics: readonly string[];
  readonly evidenceNotes: string;
}

export interface TrialEnvironment {
  readonly revision: string;
  readonly branch: string;
  readonly platform: string;
  readonly chromeVersion: string;
  readonly adapter: AdapterInfo;
  readonly adapterLabel: string;
  readonly isSoftwareAdapter: boolean;
  readonly timestamps: boolean;
  readonly quality: BenchQuality;
  readonly viewport: Required<BenchViewport>;
  readonly inputPath: string;
  readonly samplingWindowS: number;
  readonly throttling: string;
  readonly cacheState: 'cold-fresh-context' | 'warm-reuse';
}

export interface ColdBootPhaseMetrics {
  readonly transferredJsBytes: number | null;
  readonly transferredWasmBytes: number | null;
  readonly totalTransferredBytes: number | null;
  readonly parseCompileMs: number | null;
  readonly workerReadinessMs: number | null;
  readonly firstFrameMs: number | null;
  readonly firstMovementMs: number | null;
  readonly coldLoafMaxMs: number | null;
  readonly coldLongTaskCount: number | null;
}

export interface FirstUsePhaseMetrics {
  readonly pipelineOrShaderStallMs: number | null;
  readonly firstUseLongestFrameMs: number | null;
  readonly firstUseLoafCount: number | null;
  readonly firstUseRenderMaxMs: number | null;
}

export interface SteadyPlayPhaseMetrics {
  readonly frameTimeP50Ms: number | null;
  readonly frameTimeP95Ms: number | null;
  readonly frameTimeP99Ms: number | null;
  readonly frameTimeMaxMs: number | null;
  readonly longFrameCount: number | null;
  readonly simTickP50Ms: number | null;
  readonly simTickP95Ms: number | null;
  readonly renderEncodeP50Ms: number | null;
  readonly renderEncodeP95Ms: number | null;
  readonly gpuSumP50Ms: number | null;
  readonly gpuSumP95Ms: number | null;
  readonly targetPassP50Ms: number | null;
  readonly targetPassP95Ms: number | null;
  readonly gpuPassesP50: Readonly<Record<string, number>>;
  readonly gpuPassesP95: Readonly<Record<string, number>>;
}

export type ResidencyMemoryMethod = 'ua-memory' | 'wasm-snapshot-estimate' | 'unavailable';

export interface ResidencyPointMetrics {
  readonly workerWasmMemoryBytes: number | null;
  readonly workerWasmMemoryMethod: ResidencyMemoryMethod;
  readonly jsHeapUsedBytes: number | null;
  readonly gpuMemoryEstBytes: number | null;
  readonly gpuResourceCount: number | null;
  readonly resourceCount: number | null;
}

export interface ResidencyStepSample {
  readonly stepIndex: number;
  readonly ringLabel: 'A' | 'B';
  readonly ringId: string;
  readonly address: string;
  readonly settledAfterMs: number | null;
  readonly metrics: ResidencyPointMetrics;
  readonly ok: boolean;
  readonly error: string | null;
}

export interface TrialEvidence {
  readonly requestedFlags: readonly string[];
  readonly effectiveFlags: readonly string[];
  readonly observedPasses: readonly string[];
  readonly observedCoalescedPasses: Readonly<Record<string, readonly string[]>>;
  readonly observedCounts: Readonly<Record<string, number>>;
  readonly observedWorkers: readonly string[];
}

export interface AttributionTrialRecord {
  readonly runIndex: number;
  readonly arm: 'off' | 'on' | 'aa-a' | 'aa-b';
  readonly controlKind: 'active' | 'dormant' | 'aa';
  readonly sceneId: string;
  readonly address: string;
  readonly ok: boolean;
  readonly error: string | null;
  readonly elapsedMs: number | null;
  readonly coldBoot: ColdBootPhaseMetrics;
  readonly firstUse: FirstUsePhaseMetrics;
  readonly steadyPlay: SteadyPlayPhaseMetrics;
  readonly residencyPoint: ResidencyPointMetrics;
  readonly evidence: TrialEvidence;
  readonly environment: TrialEnvironment;
}

export interface ArmDistribution {
  readonly n: number;
  readonly failedCount: number;
  readonly values: readonly number[];
  readonly min: number | null;
  readonly q1: number | null;
  readonly median: number | null;
  readonly q3: number | null;
  readonly max: number | null;
  readonly iqr: number | null;
  readonly spread: number | null;
  readonly mean: number | null;
  readonly stddev: number | null;
  readonly cvPct: number | null;
}

export interface MetricAttributionRow {
  readonly phase: AttributionPhaseId;
  readonly metric: string;
  readonly unit: MetricUnit;
  readonly label: string;
  readonly note: string | null;
  readonly off: ArmDistribution;
  readonly on: ArmDistribution;
  readonly aaNoiseAbs: number | null;
  readonly deltaAbs: number | null;
  readonly deltaPct: number | null;
  readonly deltaPctReason: 'computed' | 'near-zero-denominator' | 'missing-data';
  readonly uncertaintyAbs: number | null;
  readonly verdict: MetricDeltaVerdict;
  readonly reason: string;
}

export interface ToggleEvidenceProof {
  readonly effectiveOnFlags: readonly string[];
  readonly effectiveOffFlags: readonly string[];
  readonly flagsDiffer: boolean;
  readonly onPassesFound: readonly string[];
  readonly offPassesFound: readonly string[];
  readonly expectedEvidenceMatched: boolean;
  readonly toggleVerified: boolean;
  readonly detail: string;
}

export interface PairComparisonSummary {
  readonly feature: string;
  readonly controlKind: 'active' | 'dormant';
  readonly sceneId: string;
  readonly address: string;
  readonly quality: BenchQuality;
  readonly status: PairExperimentStatus;
  readonly validity: 'hardware-comparable' | 'functional-check-only';
  readonly statusReason: string;
  readonly schedule: readonly ('off' | 'on')[];
  readonly totalRuns: number;
  readonly failedRuns: number;
  readonly coupledDependencies: readonly string[];
  readonly coupledNotes: string;
  readonly evidenceProof: ToggleEvidenceProof;
  readonly metrics: readonly MetricAttributionRow[];
  readonly runs: readonly AttributionTrialRecord[];
}

export interface AaMetricNoiseSummary {
  readonly phase: AttributionPhaseId;
  readonly metric: string;
  readonly unit: MetricUnit;
  readonly nA: number;
  readonly nB: number;
  readonly failedCount: number;
  readonly medianA: number | null;
  readonly medianB: number | null;
  readonly medianDiffAbs: number | null;
  readonly pooledIqr: number | null;
  readonly noiseFloorAbs: number | null;
}

export interface AaControlSummary {
  readonly sceneId: string;
  readonly address: string;
  readonly quality: BenchQuality;
  readonly flags: readonly string[];
  readonly totalRuns: number;
  readonly failedRuns: number;
  readonly metrics: readonly AaMetricNoiseSummary[];
  readonly runs: readonly AttributionTrialRecord[];
}

export interface ResidencyMetricAnalysis {
  readonly metric: keyof Omit<ResidencyPointMetrics, 'workerWasmMemoryMethod'>;
  readonly label: string;
  readonly unit: MetricUnit;
  readonly methodNote: string;
  readonly aValues: readonly (number | null)[];
  readonly bValues: readonly (number | null)[];
  readonly initialA: number | null;
  readonly peakB: number | null;
  readonly finalA: number | null;
  readonly highWaterDelta: number | null;
  readonly retainedGrowth: number | null;
  readonly retainedGrowthPct: number | null;
  readonly stepDeltasA: readonly (number | null)[];
  readonly classification: ResidencyClassification;
  readonly reason: string;
}

export interface ResidencySequenceAnalysis {
  readonly feature: string;
  readonly quality: BenchQuality;
  readonly ringAAddress: string;
  readonly ringBAddress: string;
  readonly cycles: number;
  readonly steps: readonly ResidencyStepSample[];
  readonly metrics: readonly ResidencyMetricAnalysis[];
  readonly overallClassification: ResidencyClassification;
  readonly detail: string;
}

export interface AttributionRecommendation {
  readonly verdict:
    | 'accept-within-budget'
    | 'optimize-or-guard'
    | 'inconclusive-rerun'
    | 'functional-only-needs-hardware'
    | 'invalid-experiment';
  readonly summary: string;
  readonly supportingNumbers: readonly string[];
  readonly uncertainty: string;
  readonly rerunCommand: string;
  readonly downstreamTargets: readonly string[];
}

export interface FeatureAttributionResult {
  readonly profile: AttributionFeatureProfile;
  readonly activePair: PairComparisonSummary;
  readonly dormantPair: PairComparisonSummary | null;
  readonly aaControl: AaControlSummary | null;
  readonly residency: ResidencySequenceAnalysis | null;
  readonly recommendation: AttributionRecommendation;
}

export interface AttributionReport {
  readonly v: 1;
  readonly generatedAt: string;
  readonly gitSha: string;
  readonly branch: string;
  readonly matrixName: string | null;
  readonly validity: 'hardware-comparable' | 'functional-check-only';
  readonly environment: TrialEnvironment | null;
  readonly rerunCommand: string;
  readonly features: readonly FeatureAttributionResult[];
}
