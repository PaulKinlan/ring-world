// Strict runtime JSON decoders for `/benchmarks/data.json` and `GET /_/benchmarks/summary`
// (Design 69 §3.3–3.4, Task web-public-benchmarks-page #5629).
import type {
  CanonicalGpuVendor,
  ColdBootPoint,
  ColdBootTimeline,
  CommunityBenchmarksSummary,
  CommunityTierRow,
  CoverageSuite,
  CoverageSummary,
  GpuLedgerEntry,
  GpuPassMetric,
  HardwareBudgets,
  HardwareTierBudget,
  HardwareTierId,
  PassVerdict,
  PublicBenchmarksSnapshot,
  QualityTier,
  ResidencyClass,
  RumGpuTierRow,
  RuntimeMode,
  SubsystemDomain,
  SubsystemEntry,
  WasmFleetSummary,
} from './types.ts';

const TIER_IDS = new Set<HardwareTierId>(['mobile', 'laptop', 'desktop', 'retina']);
const QUALITY_TIERS = new Set<QualityTier>(['low', 'medium', 'high', 'ultra']);
const VERDICTS = new Set<PassVerdict>(['pass', 'over', 'unknown']);
const DOMAINS = new Set<SubsystemDomain>([
  'gpu',
  'worldgen',
  'sim',
  'audio',
  'math-noise',
  'runtime-ui',
  'edge-server',
]);
const RUNTIME_MODES = new Set<RuntimeMode>(['pure-ts', 'wasm+ts-fallback', 'wgsl-gpu']);
const RESIDENCY_CLASSES = new Set<ResidencyClass>([
  'eager-resident',
  'lazy-resident',
  'ephemeral-disposable',
  'shared-memory-candidate',
]);
const GPU_VENDORS = new Set<CanonicalGpuVendor>([
  'apple',
  'nvidia',
  'amd',
  'intel',
  'qualcomm',
  'arm',
  'google',
  'mesa',
  'other',
]);
const SOFTWARE_ADAPTER_RE =
  /\b(swiftshader|llvmpipe|softpipe|lavapipe|warp|microsoft basic render|software)\b/i;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function asString(v: unknown, maxLen = 512): string | null {
  return typeof v === 'string' ? (v.length <= maxLen ? v : v.slice(0, maxLen)) : null;
}

function asNonEmptyString(v: unknown, maxLen = 512): string | null {
  const s = asString(v, maxLen);
  return s !== null && s.trim().length > 0 ? s : null;
}

function asFiniteNumber(v: unknown, min = -Infinity): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= min ? v : null;
}

function asNonNegInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : null;
}

function asNullableNumber(v: unknown, min = 0): number | null | undefined {
  return v === null ? null : (asFiniteNumber(v, min) ?? undefined);
}

function asEnum<T extends string>(v: unknown, set: ReadonlySet<T>): T | null {
  return typeof v === 'string' && set.has(v as T) ? (v as T) : null;
}

function decodePassBudgetMap(raw: unknown): Record<string, number> | null {
  if (!isRecord(raw)) return null;
  const out: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const key of Object.keys(raw)) {
    const val = asFiniteNumber(own(raw, key), 0);
    if (val === null) return null;
    out[key] = val;
  }
  return out;
}

function decodeArray<T>(raw: unknown, decodeItem: (item: unknown) => T | null): T[] | null {
  if (!Array.isArray(raw)) return null;
  const out: T[] = [];
  for (const item of raw) {
    const decoded = decodeItem(item);
    if (decoded === null) return null;
    out.push(decoded);
  }
  return out;
}

function decodeHardwareBudgets(raw: unknown): HardwareBudgets | null {
  if (!isRecord(raw)) return null;
  const frameBudgetMs = asFiniteNumber(own(raw, 'frameBudgetMs'), 0.1);
  const passBudgetsRaw = own(raw, 'passBudgetsMs');
  if (frameBudgetMs === null || !isRecord(passBudgetsRaw)) return null;

  const tiers = decodeArray<HardwareTierBudget>(own(raw, 'tiers'), (item) => {
    if (!isRecord(item)) return null;
    const id = asEnum(own(item, 'id'), TIER_IDS);
    const target = asNonEmptyString(own(item, 'target'), 120);
    const resolution = asNonEmptyString(own(item, 'resolution'), 80);
    const gpuBudgetMs = asFiniteNumber(own(item, 'gpuBudgetMs'), 0.1);
    const stretchRaw = own(item, 'stretchGpuBudgetMs');
    const stretchGpuBudgetMs =
      stretchRaw === undefined ? undefined : (asFiniteNumber(stretchRaw, 0.1) ?? undefined);
    if (!id || !target || !resolution || gpuBudgetMs === null) return null;
    if (stretchRaw !== undefined && stretchGpuBudgetMs === undefined) return null;
    return {
      id,
      target,
      resolution,
      gpuBudgetMs,
      ...(stretchGpuBudgetMs !== undefined ? { stretchGpuBudgetMs } : {}),
    };
  });
  const laptop = decodePassBudgetMap(own(passBudgetsRaw, 'laptop'));
  const hero = decodePassBudgetMap(own(passBudgetsRaw, 'hero'));
  return tiers && laptop && hero ? { frameBudgetMs, tiers, passBudgetsMs: { laptop, hero } } : null;
}

function decodeGpuPass(raw: unknown): GpuPassMetric | null {
  if (!isRecord(raw)) return null;
  const pass = asNonEmptyString(own(raw, 'pass'), 80);
  const p50Ms = asFiniteNumber(own(raw, 'p50Ms'), 0);
  const p95Ms = asFiniteNumber(own(raw, 'p95Ms'), 0);
  const budgetMs = asNullableNumber(own(raw, 'budgetMs'), 0);
  const verdict = asEnum(own(raw, 'verdict'), VERDICTS);
  if (!pass || p50Ms === null || p95Ms === null || budgetMs === undefined || !verdict) return null;
  return { pass, p50Ms, p95Ms, budgetMs, verdict };
}

function decodeGpuLedgerEntry(raw: unknown): GpuLedgerEntry | null {
  if (!isRecord(raw)) return null;
  const commit = asNonEmptyString(own(raw, 'commit'), 64);
  const recordedAt = asNonEmptyString(own(raw, 'recordedAt'), 64);
  const adapter = asNonEmptyString(own(raw, 'adapter'), 160);
  const hostClass = asNonEmptyString(own(raw, 'hostClass'), 120);
  const scene = asNonEmptyString(own(raw, 'scene'), 120);
  const quality = asEnum(own(raw, 'quality'), QUALITY_TIERS);
  const resolution = asNonEmptyString(own(raw, 'resolution'), 64);
  const frameP50Ms = asFiniteNumber(own(raw, 'frameP50Ms'), 0);
  const frameP95Ms = asFiniteNumber(own(raw, 'frameP95Ms'), 0);
  const gpuSumP50Ms = asFiniteNumber(own(raw, 'gpuSumP50Ms'), 0);
  const gpuSumP95Ms = asFiniteNumber(own(raw, 'gpuSumP95Ms'), 0);
  const passes = decodeArray(own(raw, 'passes'), decodeGpuPass);
  if (
    !commit ||
    !recordedAt ||
    !adapter ||
    SOFTWARE_ADAPTER_RE.test(adapter) ||
    !hostClass ||
    !scene ||
    !quality ||
    !resolution ||
    frameP50Ms === null ||
    frameP95Ms === null ||
    gpuSumP50Ms === null ||
    gpuSumP95Ms === null ||
    !passes
  ) {
    return null;
  }
  return {
    commit,
    recordedAt,
    adapter,
    hostClass,
    scene,
    quality,
    resolution,
    frameP50Ms,
    frameP95Ms,
    gpuSumP50Ms,
    gpuSumP95Ms,
    passes,
  };
}

function decodeCoverage(raw: unknown): CoverageSummary | null {
  if (!isRecord(raw)) return null;
  const benchmarkedPackages = asNonNegInt(own(raw, 'benchmarkedPackages'));
  const totalPackages = asNonNegInt(own(raw, 'totalPackages'));
  const pct = asFiniteNumber(own(raw, 'pct'), 0);
  const suites = decodeArray<CoverageSuite>(own(raw, 'suites'), (s) => {
    if (!isRecord(s)) return null;
    const pkg = asNonEmptyString(own(s, 'package'), 120);
    const files = decodeArray(own(s, 'files'), (f) => asNonEmptyString(f, 200));
    return pkg && files ? { package: pkg, files } : null;
  });
  const gaps = decodeArray(own(raw, 'gaps'), (g) => asNonEmptyString(g, 120));
  if (
    benchmarkedPackages === null ||
    totalPackages === null ||
    pct === null ||
    pct > 100 ||
    !suites ||
    !gaps
  ) {
    return null;
  }
  return { benchmarkedPackages, totalPackages, pct, suites, gaps };
}

function decodeSubsystem(raw: unknown): SubsystemEntry | null {
  if (!isRecord(raw)) return null;
  const id = asNonEmptyString(own(raw, 'id'), 120);
  const domain = asEnum(own(raw, 'domain'), DOMAINS);
  const runtimeMode = asEnum(own(raw, 'runtimeMode'), RUNTIME_MODES);
  const rationale = asNonEmptyString(own(raw, 'rationale'), 600);
  const hasBenchSuite = own(raw, 'hasBenchSuite');
  const wasmModules = asNonNegInt(own(raw, 'wasmModules'));
  const wireBytesRaw = asNonNegInt(own(raw, 'wireBytesRaw'));
  const wireBytesGz = asNonNegInt(own(raw, 'wireBytesGz'));
  const coldRaw = own(raw, 'coldOverheadMs');
  const steadyRaw = own(raw, 'steadyState');
  const breakEvenRaw = own(raw, 'breakEven');
  const residencyRaw = own(raw, 'residency');
  if (
    !id ||
    !domain ||
    !runtimeMode ||
    !rationale ||
    typeof hasBenchSuite !== 'boolean' ||
    wasmModules === null ||
    wireBytesRaw === null ||
    wireBytesGz === null ||
    !isRecord(coldRaw) ||
    !isRecord(steadyRaw) ||
    !isRecord(breakEvenRaw) ||
    !isRecord(residencyRaw)
  ) {
    return null;
  }

  const fetchFastWifiMs = asFiniteNumber(own(coldRaw, 'fetchFastWifiMs'), 0);
  const fetchMobile4gMs = asFiniteNumber(own(coldRaw, 'fetchMobile4gMs'), 0);
  const jsParseEvalMs = asFiniteNumber(own(coldRaw, 'jsParseEvalMs'), 0);
  const wasmDecodeCompileInitMs = asFiniteNumber(own(coldRaw, 'wasmDecodeCompileInitMs'), 0);
  const benchmarkLabel = asString(own(steadyRaw, 'benchmarkLabel'), 240);
  const pureTsUs = asNullableNumber(own(steadyRaw, 'pureTsUs'), 0);
  const wasmUs = asNullableNumber(own(steadyRaw, 'wasmUs'), 0);
  const speedupX = asNullableNumber(own(steadyRaw, 'speedupX'), 0);
  const budgetLabel = asString(own(steadyRaw, 'budgetLabel'), 160);
  const amortizeCalls = asNullableNumber(own(breakEvenRaw, 'amortizeCalls'), 0);
  const typicalSessionCalls = asNullableNumber(own(breakEvenRaw, 'typicalSessionCalls'), 0);
  const amortizesRaw = own(breakEvenRaw, 'amortizesInSession');
  const amortizesInSession =
    amortizesRaw === null ? null : typeof amortizesRaw === 'boolean' ? amortizesRaw : undefined;
  const wasmLinearPages = asNonNegInt(own(residencyRaw, 'wasmLinearPages'));
  const unboundedMemoryCount = asNonNegInt(own(residencyRaw, 'unboundedMemoryCount'));
  const residentThreads = asNonNegInt(own(residencyRaw, 'residentThreads'));
  const threadNote = asString(own(residencyRaw, 'threadNote'), 160);
  const totalResidentLinearKiB = asFiniteNumber(own(residencyRaw, 'totalResidentLinearKiB'), 0);
  const residencyClass = asEnum(own(residencyRaw, 'residencyClass'), RESIDENCY_CLASSES);

  if (
    fetchFastWifiMs === null ||
    fetchMobile4gMs === null ||
    jsParseEvalMs === null ||
    wasmDecodeCompileInitMs === null ||
    benchmarkLabel === null ||
    pureTsUs === undefined ||
    wasmUs === undefined ||
    speedupX === undefined ||
    budgetLabel === null ||
    amortizeCalls === undefined ||
    typicalSessionCalls === undefined ||
    amortizesInSession === undefined ||
    wasmLinearPages === null ||
    unboundedMemoryCount === null ||
    residentThreads === null ||
    threadNote === null ||
    totalResidentLinearKiB === null ||
    !residencyClass
  ) {
    return null;
  }

  return {
    id,
    domain,
    runtimeMode,
    rationale,
    hasBenchSuite,
    wasmModules,
    wireBytesRaw,
    wireBytesGz,
    coldOverheadMs: {
      fetchFastWifiMs,
      fetchMobile4gMs,
      jsParseEvalMs,
      wasmDecodeCompileInitMs,
    },
    steadyState: { benchmarkLabel, pureTsUs, wasmUs, speedupX, budgetLabel },
    breakEven: { amortizeCalls, typicalSessionCalls, amortizesInSession },
    residency: {
      wasmLinearPages,
      unboundedMemoryCount,
      residentThreads,
      threadNote,
      totalResidentLinearKiB,
      residencyClass,
    },
  };
}

function decodeWasmFleetSummary(raw: unknown): WasmFleetSummary | null {
  if (!isRecord(raw)) return null;
  const totalModules = asNonNegInt(own(raw, 'totalModules'));
  const maxModuleBytesCap = asNonNegInt(own(raw, 'maxModuleBytesCap'));
  const rawBytes = asNonNegInt(own(raw, 'rawBytes'));
  const gzipSumBytes = asNonNegInt(own(raw, 'gzipSumBytes'));
  const totalInitialPages = asNonNegInt(own(raw, 'totalInitialPages'));
  const singleInstanceLinearMiB = asFiniteNumber(own(raw, 'singleInstanceLinearMiB'), 0);
  const unboundedMemoryModules = asNonNegInt(own(raw, 'unboundedMemoryModules'));
  const simdModules = asNonNegInt(own(raw, 'simdModules'));
  const zeroImportModules = asNonNegInt(own(raw, 'zeroImportModules'));
  if (
    totalModules === null ||
    maxModuleBytesCap === null ||
    rawBytes === null ||
    gzipSumBytes === null ||
    totalInitialPages === null ||
    singleInstanceLinearMiB === null ||
    unboundedMemoryModules === null ||
    simdModules === null ||
    zeroImportModules === null
  ) {
    return null;
  }
  return {
    totalModules,
    maxModuleBytesCap,
    rawBytes,
    gzipSumBytes,
    totalInitialPages,
    singleInstanceLinearMiB,
    unboundedMemoryModules,
    simdModules,
    zeroImportModules,
  };
}

function decodeColdBootTimeline(raw: unknown): ColdBootTimeline | null {
  if (!isRecord(raw)) return null;
  const budgetsRaw = own(raw, 'budgets');
  const pointsRaw = own(raw, 'points');
  if (!isRecord(budgetsRaw) || !Array.isArray(pointsRaw)) return null;

  const initialHtmlAndPreloadGz = asNonNegInt(own(budgetsRaw, 'initialHtmlAndPreloadGz'));
  const onboardingBootGz = asNonNegInt(own(budgetsRaw, 'onboardingBootGz'));
  const firstViewMs = asFiniteNumber(own(budgetsRaw, 'firstViewMs'), 1);
  if (initialHtmlAndPreloadGz === null || onboardingBootGz === null || firstViewMs === null) {
    return null;
  }

  const points: ColdBootPoint[] = [];
  for (const pt of pointsRaw) {
    if (!isRecord(pt)) return null;
    const date = asNonEmptyString(own(pt, 'date'), 32);
    const commit = asNonEmptyString(own(pt, 'commit'), 64);
    const label = asNonEmptyString(own(pt, 'label'), 120);
    const initGz = asNonNegInt(own(pt, 'initialHtmlAndPreloadGz'));
    const onbGz = asNonNegInt(own(pt, 'onboardingBootGz'));
    const firstFrameP50Ms = asNullableNumber(own(pt, 'firstFrameP50Ms'), 0);
    const note = asString(own(pt, 'note'), 240);
    if (
      date === null ||
      commit === null ||
      label === null ||
      initGz === null ||
      onbGz === null ||
      firstFrameP50Ms === undefined ||
      note === null
    ) {
      return null;
    }
    points.push({
      date,
      commit,
      label,
      initialHtmlAndPreloadGz: initGz,
      onboardingBootGz: onbGz,
      firstFrameP50Ms,
      note,
    });
  }

  return {
    budgets: { initialHtmlAndPreloadGz, onboardingBootGz, firstViewMs },
    points,
  };
}

/**
 * Strictly validates and decodes an untrusted `/benchmarks/data.json` payload into a
 * `PublicBenchmarksSnapshot` (`v: 1`), returning `null` if invalid.
 */
export function decodePublicBenchmarksSnapshot(raw: unknown): PublicBenchmarksSnapshot | null {
  if (!isRecord(raw) || own(raw, 'v') !== 1) return null;
  const generatedAt = asNonEmptyString(own(raw, 'generatedAt'), 64);
  const commit = asNonEmptyString(own(raw, 'commit'), 64);
  const hardwareBudgets = decodeHardwareBudgets(own(raw, 'hardwareBudgets'));
  const gpuLedgerRaw = own(raw, 'gpuLedger');
  const coverage = decodeCoverage(own(raw, 'coverage'));
  const subsystemsRaw = own(raw, 'subsystems');
  const wasmFleetSummary = decodeWasmFleetSummary(own(raw, 'wasmFleetSummary'));
  const coldBootTimeline = decodeColdBootTimeline(own(raw, 'coldBootTimeline'));

  if (
    generatedAt === null ||
    commit === null ||
    hardwareBudgets === null ||
    !Array.isArray(gpuLedgerRaw) ||
    coverage === null ||
    !Array.isArray(subsystemsRaw) ||
    wasmFleetSummary === null ||
    coldBootTimeline === null
  ) {
    return null;
  }

  const gpuLedger: GpuLedgerEntry[] = [];
  for (const item of gpuLedgerRaw) {
    const decoded = decodeGpuLedgerEntry(item);
    if (decoded === null) return null;
    gpuLedger.push(decoded);
  }

  const subsystems: SubsystemEntry[] = [];
  for (const item of subsystemsRaw) {
    const decoded = decodeSubsystem(item);
    if (decoded === null) return null;
    subsystems.push(decoded);
  }

  return {
    v: 1,
    generatedAt,
    commit,
    hardwareBudgets,
    gpuLedger,
    coverage,
    subsystems,
    wasmFleetSummary,
    coldBootTimeline,
  };
}

/**
 * Strictly validates and decodes an untrusted `GET /_/benchmarks/summary` payload (`v: 1`),
 * enforcing `minK >= 5` and closed canonical `gpuVendor` values. Returns `null` if invalid.
 */
export function decodeCommunityBenchmarksSummary(raw: unknown): CommunityBenchmarksSummary | null {
  if (!isRecord(raw) || own(raw, 'v') !== 1) return null;
  const generatedAt = asNonEmptyString(own(raw, 'generatedAt'), 64);
  const windowDays = asNonNegInt(own(raw, 'windowDays'));
  const minK = asNonNegInt(own(raw, 'minK'));
  const source = asNonEmptyString(own(raw, 'source'), 64);
  const tiersRaw = own(raw, 'communityTiers');
  const rumRaw = own(raw, 'rumGpuTiers');
  const suppressedBuckets = asNonNegInt(own(raw, 'suppressedBuckets'));

  if (
    generatedAt === null ||
    windowDays === null ||
    windowDays <= 0 ||
    minK === null ||
    minK < 5 ||
    source === null ||
    !Array.isArray(tiersRaw) ||
    !Array.isArray(rumRaw) ||
    suppressedBuckets === null
  ) {
    return null;
  }

  const communityTiers: CommunityTierRow[] = [];
  for (const row of tiersRaw) {
    if (!isRecord(row)) return null;
    const gpuVendor = own(row, 'gpuVendor');
    const deviceClass = asNonEmptyString(own(row, 'deviceClass'), 32);
    const quality = own(row, 'quality');
    const runs = asNonNegInt(own(row, 'runs'));
    const fpsP50 = asFiniteNumber(own(row, 'fpsP50'), 0);
    const frameP50Ms = asFiniteNumber(own(row, 'frameP50Ms'), 0);
    const frameP95Ms = asFiniteNumber(own(row, 'frameP95Ms'), 0);
    const over20Ratio = asFiniteNumber(own(row, 'over20Ratio'), 0);
    const coldBootRaw = own(row, 'coldBootP50Ms');
    const coldBootP50Ms =
      coldBootRaw === undefined || coldBootRaw === null ? null : asFiniteNumber(coldBootRaw, 0);

    if (
      typeof gpuVendor !== 'string' ||
      !GPU_VENDORS.has(gpuVendor as CanonicalGpuVendor) ||
      deviceClass === null ||
      typeof quality !== 'string' ||
      !QUALITY_TIERS.has(quality as QualityTier) ||
      runs === null ||
      runs < minK ||
      fpsP50 === null ||
      frameP50Ms === null ||
      frameP95Ms === null ||
      over20Ratio === null ||
      over20Ratio > 1 ||
      (coldBootRaw !== undefined && coldBootRaw !== null && coldBootP50Ms === null)
    ) {
      return null;
    }
    communityTiers.push({
      gpuVendor: gpuVendor as CanonicalGpuVendor,
      deviceClass,
      quality: quality as QualityTier,
      runs,
      fpsP50,
      frameP50Ms,
      frameP95Ms,
      over20Ratio,
      coldBootP50Ms,
    });
  }

  const rumGpuTiers: RumGpuTierRow[] = [];
  for (const row of rumRaw) {
    if (!isRecord(row)) return null;
    const gpuVendor = own(row, 'gpuVendor');
    const windows = asNonNegInt(own(row, 'windows'));
    const samples = asNonNegInt(own(row, 'samples'));
    const fpsP50 = asFiniteNumber(own(row, 'fpsP50'), 0);
    const frameP50Ms = asFiniteNumber(own(row, 'frameP50Ms'), 0);
    const frameP95Ms = asFiniteNumber(own(row, 'frameP95Ms'), 0);
    if (
      typeof gpuVendor !== 'string' ||
      !GPU_VENDORS.has(gpuVendor as CanonicalGpuVendor) ||
      windows === null ||
      windows < 1 ||
      samples === null ||
      samples < 1 ||
      fpsP50 === null ||
      frameP50Ms === null ||
      frameP95Ms === null
    ) {
      return null;
    }
    rumGpuTiers.push({
      gpuVendor: gpuVendor as CanonicalGpuVendor,
      windows,
      samples,
      fpsP50,
      frameP50Ms,
      frameP95Ms,
    });
  }

  return {
    v: 1,
    generatedAt,
    windowDays,
    minK,
    source,
    communityTiers,
    rumGpuTiers,
    suppressedBuckets,
  };
}
