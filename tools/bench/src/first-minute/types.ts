// Contracts for First-Minute Arrival & Playability Benchmark (#5981).
// Pure Layer-8 types (zero workspace `@arcward/*` imports).

export const FIRST_MINUTE_SIGNALS = [
  'firstFrame',
  'firstPlayableMovement',
  'visibleLandmark',
  'reachableDiscovery',
  'firstInteraction',
] as const;

export type FirstMinuteSignalName = (typeof FIRST_MINUTE_SIGNALS)[number];

export type DeviceKind = 'desktop' | 'phone';
export type InputMode = 'keyboard' | 'touch';
export type CacheState = 'cold' | 'warm';
export type QualityTier = 'high' | 'low';
export type CohortKind =
  | 'default-launch'
  | 'random-arrival'
  | 'deep-link'
  | 'gallery-ref'
  | 'synthetic-control';

export type ControlKind = 'occluded-landmark' | 'no-effective-input';

export interface ViewportSpec {
  readonly width: number;
  readonly height: number;
  readonly deviceScaleFactor: number;
}

export interface SignalMeasurement {
  readonly signal: FirstMinuteSignalName;
  readonly ok: boolean;
  /** Observed latency in ms from navigation start, or `null` when missing/failed (never faked as 60,000 ms). */
  readonly latencyMs: number | null;
  readonly failureReason: string | null;
  /** Controlled-input start timestamp (ms since nav start), for `firstPlayableMovement`. */
  readonly inputAtMs?: number | null;
  /** Input-to-pose-change response latency (ms), reported separately from `latencyMs`. */
  readonly responseLatencyMs?: number | null;
  /** Projected landmark pixel size, for `visibleLandmark`. */
  readonly projectedPx?: number | null;
  /** Decoded canvas ROI contrast [0..1], for `visibleLandmark` / `firstFrame`. */
  readonly roiContrast?: number | null;
  /** Reachability attempt step count, for `reachableDiscovery`. */
  readonly attemptSteps?: number;
  readonly detail?: string;
}

export interface FirstMinuteSampleSpec {
  readonly id: string;
  readonly label: string;
  readonly address: string;
  readonly cohort: CohortKind;
  readonly tier: QualityTier;
  readonly device: DeviceKind;
  readonly inputMode: InputMode;
  readonly cacheState: CacheState;
  readonly emulated: boolean;
  readonly viewport: ViewportSpec;
  readonly repeats: number;
  readonly flags?: readonly string[];
  readonly controlKind?: ControlKind;
  readonly notes?: string;
}

export interface FirstMinuteRunRecord {
  readonly sampleId: string;
  readonly cohort: CohortKind;
  readonly address: string;
  readonly seed: string | null;
  readonly resolvedGen: string | null;
  readonly flags: readonly string[];
  readonly tier: QualityTier;
  readonly viewport: ViewportSpec;
  readonly inputMode: InputMode;
  readonly device: DeviceKind;
  readonly revision: string;
  readonly cacheState: CacheState;
  readonly emulated: boolean;
  readonly repeatIndex: number;
  readonly observationWindowMs: number;
  readonly adapter: string;
  readonly isSoftwareAdapter: boolean;
  readonly controlKind?: ControlKind;
  readonly signals: Readonly<Record<FirstMinuteSignalName, SignalMeasurement>>;
  readonly menuOpensIgnored: number;
  readonly screenshotPath: string | null;
  readonly errors: readonly string[];
}

export interface SignalDistribution {
  readonly signal: FirstMinuteSignalName;
  readonly sampleCount: number;
  readonly successCount: number;
  readonly successFraction: number;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly iqrMs: number | null;
  readonly minMs: number | null;
  readonly maxMs: number | null;
  readonly failuresByReason: Readonly<Record<string, number>>;
  readonly failedAddresses: readonly string[];
}

export interface CohortSummary {
  readonly key: string;
  readonly label: string;
  readonly sampleCount: number;
  readonly signals: Readonly<Record<FirstMinuteSignalName, SignalDistribution>>;
}

export interface RegressionThreshold {
  readonly signal: FirstMinuteSignalName;
  readonly scope: string;
  readonly baselineP50Ms: number | null;
  readonly baselineIqrMs: number | null;
  readonly maxP50Ms: number | null;
  readonly maxP95Ms: number | null;
  readonly minSuccessFraction: number;
  readonly rationale: string;
}

export interface WorstArrivalDiagnosis {
  readonly rank: number;
  readonly sampleId: string;
  readonly address: string;
  readonly cohort: CohortKind;
  readonly device: DeviceKind;
  readonly inputMode: InputMode;
  readonly tier: QualityTier;
  readonly failedSignals: readonly FirstMinuteSignalName[];
  readonly failureReasons: readonly string[];
  readonly diagnosis: string;
  readonly nextAction: string;
  readonly linkedFeedbackOrIssue: string;
}

export interface FeatureCostVsArrivalEntry {
  readonly flag: string;
  readonly runtimeCostMs: number | null;
  readonly arrivalImpact: string;
  readonly attributionNote: string;
}

export interface FirstMinuteReport {
  readonly v: 1;
  readonly generatedAtIso: string;
  readonly revision: string;
  readonly observationWindowMs: number;
  readonly sampleCount: number;
  readonly records: readonly FirstMinuteRunRecord[];
  readonly cohorts: readonly CohortSummary[];
  readonly controlsPassed: boolean;
  readonly proposedThresholds: readonly RegressionThreshold[];
  readonly worstArrivals: readonly WorstArrivalDiagnosis[];
  readonly featureCostComparison: readonly FeatureCostVsArrivalEntry[];
}
