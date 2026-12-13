// Strict types and pure formatting/math helpers for `/benchmarks`
// (Design 69 §3.2–3.4, Task web-public-benchmarks-page #5629).
// Zero imports from game engine packages or `@arcward/core`.

export type HardwareTierId = 'mobile' | 'laptop' | 'desktop' | 'retina';
export type QualityTier = 'low' | 'medium' | 'high' | 'ultra';
export type PassVerdict = 'pass' | 'over' | 'unknown';
export type SubsystemDomain =
  | 'gpu'
  | 'worldgen'
  | 'sim'
  | 'audio'
  | 'math-noise'
  | 'runtime-ui'
  | 'edge-server';
export type RuntimeMode = 'pure-ts' | 'wasm+ts-fallback' | 'wgsl-gpu';
export type ResidencyClass =
  | 'eager-resident'
  | 'lazy-resident'
  | 'ephemeral-disposable'
  | 'shared-memory-candidate';
export type CanonicalGpuVendor =
  | 'apple'
  | 'nvidia'
  | 'amd'
  | 'intel'
  | 'qualcomm'
  | 'arm'
  | 'google'
  | 'mesa'
  | 'other';
export type NetworkTier = 'wifi50' | 'mobile4g';
export type CommunityWindow = '7d' | '30d' | '90d';

export interface HardwareTierBudget {
  readonly id: HardwareTierId;
  readonly target: string;
  readonly resolution: string;
  readonly gpuBudgetMs: number;
  readonly stretchGpuBudgetMs?: number;
}

export interface HardwareBudgets {
  readonly frameBudgetMs: number;
  readonly tiers: readonly HardwareTierBudget[];
  readonly passBudgetsMs: Readonly<Record<'laptop' | 'hero', Readonly<Record<string, number>>>>;
}

export interface GpuPassMetric {
  readonly pass: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly budgetMs: number | null;
  readonly verdict: PassVerdict;
}

export interface GpuLedgerEntry {
  readonly commit: string;
  readonly recordedAt: string;
  readonly adapter: string;
  readonly hostClass: string;
  readonly scene: string;
  readonly quality: QualityTier;
  readonly resolution: string;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
  readonly gpuSumP50Ms: number;
  readonly gpuSumP95Ms: number;
  readonly passes: readonly GpuPassMetric[];
}

export interface CoverageSuite {
  readonly package: string;
  readonly files: readonly string[];
}

export interface CoverageSummary {
  readonly benchmarkedPackages: number;
  readonly totalPackages: number;
  readonly pct: number;
  readonly suites: readonly CoverageSuite[];
  readonly gaps: readonly string[];
}

export interface SubsystemEntry {
  readonly id: string;
  readonly domain: SubsystemDomain;
  readonly runtimeMode: RuntimeMode;
  readonly rationale: string;
  readonly hasBenchSuite: boolean;
  readonly wasmModules: number;
  readonly wireBytesRaw: number;
  readonly wireBytesGz: number;
  readonly coldOverheadMs: {
    readonly fetchFastWifiMs: number;
    readonly fetchMobile4gMs: number;
    readonly jsParseEvalMs: number;
    readonly wasmDecodeCompileInitMs: number;
  };
  readonly steadyState: {
    readonly benchmarkLabel: string;
    readonly pureTsUs: number | null;
    readonly wasmUs: number | null;
    readonly speedupX: number | null;
    readonly budgetLabel: string;
  };
  readonly breakEven: {
    readonly amortizeCalls: number | null;
    readonly typicalSessionCalls: number | null;
    readonly amortizesInSession: boolean | null;
  };
  readonly residency: {
    readonly wasmLinearPages: number;
    readonly unboundedMemoryCount: number;
    readonly residentThreads: number;
    readonly threadNote: string;
    readonly totalResidentLinearKiB: number;
    readonly residencyClass: ResidencyClass;
  };
}

export interface WasmFleetSummary {
  readonly totalModules: number;
  readonly maxModuleBytesCap: number;
  readonly rawBytes: number;
  readonly gzipSumBytes: number;
  readonly totalInitialPages: number;
  readonly singleInstanceLinearMiB: number;
  readonly unboundedMemoryModules: number;
  readonly simdModules: number;
  readonly zeroImportModules: number;
}

export interface ColdBootPoint {
  readonly date: string;
  readonly commit: string;
  readonly label: string;
  readonly initialHtmlAndPreloadGz: number;
  readonly onboardingBootGz: number;
  readonly firstFrameP50Ms: number | null;
  readonly note: string;
}

export interface ColdBootTimeline {
  readonly budgets: {
    readonly initialHtmlAndPreloadGz: number;
    readonly onboardingBootGz: number;
    readonly firstViewMs: number;
  };
  readonly points: readonly ColdBootPoint[];
}

export interface PublicBenchmarksSnapshot {
  readonly v: 1;
  readonly generatedAt: string;
  readonly commit: string;
  readonly hardwareBudgets: HardwareBudgets;
  readonly gpuLedger: readonly GpuLedgerEntry[];
  readonly coverage: CoverageSummary;
  readonly subsystems: readonly SubsystemEntry[];
  readonly wasmFleetSummary: WasmFleetSummary;
  readonly coldBootTimeline: ColdBootTimeline;
}

export interface CommunityTierRow {
  readonly gpuVendor: CanonicalGpuVendor;
  readonly deviceClass: string;
  readonly quality: QualityTier;
  readonly runs: number;
  readonly fpsP50: number;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
  readonly over20Ratio: number;
  readonly coldBootP50Ms: number | null;
}

export interface RumGpuTierRow {
  readonly gpuVendor: CanonicalGpuVendor;
  readonly windows: number;
  readonly samples: number;
  readonly fpsP50: number;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
}

export interface CommunityBenchmarksSummary {
  readonly v: 1;
  readonly generatedAt: string;
  readonly windowDays: number;
  readonly minK: number;
  readonly source: string;
  readonly communityTiers: readonly CommunityTierRow[];
  readonly rumGpuTiers: readonly RumGpuTierRow[];
  readonly suppressedBuckets: number;
}

/** Formats byte counts using decimal SI units (`B`, `kB`, `MB`). */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1000) return `${Math.round(bytes)} B`;
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} kB`;
  return `${(bytes / 1_000_000).toFixed(2)} MB`;
}

/** Formats linear memory KiB into `KiB` or `MiB`. */
export function formatLinearKiB(kib: number): string {
  if (!Number.isFinite(kib) || kib <= 0) return '0 KiB';
  if (kib < 1024) return `${Math.round(kib)} KiB`;
  return `${(kib / 1024).toFixed(2)} MiB`;
}

/** Formats millisecond durations cleanly with tabular precision. */
export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms >= 100) return `${Math.round(ms)} ms`;
  if (ms >= 10) return `${ms.toFixed(1)} ms`;
  return `${ms.toFixed(2)} ms`;
}

/** Formats microsecond durations into `µs` or `ms`. */
export function formatUs(us: number): string {
  if (!Number.isFinite(us)) return '—';
  if (us >= 1000) return `${(us / 1000).toFixed(2)} ms`;
  if (us >= 100) return `${Math.round(us)} µs`;
  return `${us.toFixed(1)} µs`;
}

/** Formats amortized break-even call count (`∞ (JS/TS wins)` when `null`). */
export function formatAmortizeCalls(calls: number | null): string {
  if (calls === null) return '∞ (JS/TS wins)';
  if (calls === 0) return '0 (immediate)';
  return `${calls.toLocaleString('en-US')} ${calls === 1 ? 'call' : 'calls'}`;
}

/** Computes total cold overhead (ms) for a subsystem on the chosen reference network tier. */
export function computeColdTotalMs(sub: SubsystemEntry, networkTier: NetworkTier): number {
  const fetchMs =
    networkTier === 'mobile4g'
      ? sub.coldOverheadMs.fetchMobile4gMs
      : sub.coldOverheadMs.fetchFastWifiMs;
  return fetchMs + sub.coldOverheadMs.jsParseEvalMs + sub.coldOverheadMs.wasmDecodeCompileInitMs;
}
