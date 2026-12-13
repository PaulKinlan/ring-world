// Pure TypeScript interfaces and UI helper functions for `/benchmarks` (Design 69 §3.3–3.4, #5629).

export type HardwareTierId = 'mobile' | 'laptop' | 'desktop' | 'retina';
export type LedgerQuality = 'low' | 'medium' | 'high' | 'ultra';
export type PassVerdict = 'pass' | 'over' | 'unknown';
export type SubsystemDomain =
  | 'gpu'
  | 'worldgen'
  | 'sim'
  | 'audio'
  | 'math-noise'
  | 'runtime-ui'
  | 'edge-server';
export type SubsystemRuntimeMode = 'pure-ts' | 'wasm+ts-fallback' | 'wgsl-gpu';
export type ResidencyClass =
  | 'eager-resident'
  | 'lazy-resident'
  | 'ephemeral-disposable'
  | 'shared-memory-candidate';
export type NetworkReference = 'wifi50' | 'mobile4g';
export type SubsystemSortKey = 'default' | 'wireGz' | 'residentMem' | 'speedup' | 'breakEven';

export interface HardwareTierBudget {
  readonly id: HardwareTierId;
  readonly target: string;
  readonly resolution: string;
  readonly gpuBudgetMs: number;
  readonly stretchGpuBudgetMs?: number;
}

export interface GpuPassSample {
  readonly pass: string;
  readonly p50Ms: number;
  readonly p95Ms: number;
  readonly budgetMs: number | null;
  readonly verdict: PassVerdict;
}

export interface GpuLedgerRun {
  readonly commit: string;
  readonly recordedAt: string;
  readonly adapter: string;
  readonly hostClass: string;
  readonly scene: string;
  readonly quality: LedgerQuality;
  readonly resolution: string;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
  readonly gpuSumP50Ms: number;
  readonly gpuSumP95Ms: number;
  readonly passes: readonly GpuPassSample[];
}

export interface SubsystemScorecardEntry {
  readonly id: string;
  readonly domain: SubsystemDomain;
  readonly runtimeMode: SubsystemRuntimeMode;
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

export interface PublicBenchmarksSnapshot {
  readonly v: 1;
  readonly generatedAt: string;
  readonly commit: string;
  readonly hardwareBudgets: {
    readonly frameBudgetMs: number;
    readonly tiers: readonly HardwareTierBudget[];
    readonly passBudgetsMs: Readonly<Record<'laptop' | 'hero', Readonly<Record<string, number>>>>;
  };
  readonly gpuLedger: readonly GpuLedgerRun[];
  readonly coverage: {
    readonly benchmarkedPackages: number;
    readonly totalPackages: number;
    readonly pct: number;
    readonly suites: readonly { readonly package: string; readonly files: readonly string[] }[];
    readonly gaps: readonly string[];
  };
  readonly subsystems: readonly SubsystemScorecardEntry[];
  readonly wasmFleetSummary: WasmFleetSummary;
  readonly coldBootTimeline: {
    readonly budgets: {
      readonly initialHtmlAndPreloadGz: number;
      readonly onboardingBootGz: number;
      readonly firstViewMs: number;
    };
    readonly points: readonly ColdBootPoint[];
  };
}

export type CommunityWindow = '7d' | '30d' | '90d';
export type CommunityGpuVendor =
  | 'apple'
  | 'nvidia'
  | 'amd'
  | 'intel'
  | 'qualcomm'
  | 'arm'
  | 'google'
  | 'mesa'
  | 'other';

export interface CommunityTierRow {
  readonly gpuVendor: CommunityGpuVendor;
  readonly deviceClass: string;
  readonly quality: string;
  readonly runs: number;
  readonly fpsP50: number;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
  readonly over20Ratio: number;
  readonly coldBootP50Ms: number | null;
}

export interface RumGpuTierRow {
  readonly gpuVendor: CommunityGpuVendor;
  readonly windows: number;
  readonly samples: number;
  readonly fpsP50: number;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
}

export interface CommunityBenchmarksSummary {
  readonly v: 1;
  readonly generatedAt: string;
  readonly windowDays: 7 | 30 | 90;
  readonly minK: number;
  readonly source: string;
  readonly communityTiers: readonly CommunityTierRow[];
  readonly rumGpuTiers: readonly RumGpuTierRow[];
  readonly suppressedBuckets: number;
}

export function formatAmortizeCalls(calls: number | null): string {
  if (calls === null) return '∞ (JS/TS wins)';
  return Math.round(calls).toLocaleString('en-US');
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

export function totalColdCostMs(entry: SubsystemScorecardEntry, net: NetworkReference): number {
  const fetchMs =
    net === 'wifi50' ? entry.coldOverheadMs.fetchFastWifiMs : entry.coldOverheadMs.fetchMobile4gMs;
  return (
    fetchMs + entry.coldOverheadMs.jsParseEvalMs + entry.coldOverheadMs.wasmDecodeCompileInitMs
  );
}

export function filterSubsystems(
  entries: readonly SubsystemScorecardEntry[],
  mode: 'all' | SubsystemRuntimeMode,
): SubsystemScorecardEntry[] {
  if (mode === 'all') return [...entries];
  return entries.filter((entry) => entry.runtimeMode === mode);
}

export function sortSubsystems(
  entries: readonly SubsystemScorecardEntry[],
  key: SubsystemSortKey,
): SubsystemScorecardEntry[] {
  const copy = [...entries];
  if (key === 'default') return copy;
  copy.sort((a, b) => {
    if (key === 'wireGz') return b.wireBytesGz - a.wireBytesGz;
    if (key === 'residentMem') {
      return b.residency.totalResidentLinearKiB - a.residency.totalResidentLinearKiB;
    }
    if (key === 'speedup') {
      return (b.steadyState.speedupX ?? -1) - (a.steadyState.speedupX ?? -1);
    }
    const aBreak = a.breakEven.amortizeCalls ?? Number.POSITIVE_INFINITY;
    const bBreak = b.breakEven.amortizeCalls ?? Number.POSITIVE_INFINITY;
    return aBreak - bBreak;
  });
  return copy;
}
