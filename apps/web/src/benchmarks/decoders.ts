// Defensive runtime decoders for `/benchmarks/data.json` and `/_/benchmarks/summary` (#5629).
import type {
  ColdBootPoint,
  CommunityBenchmarksSummary,
  CommunityGpuVendor,
  CommunityTierRow,
  GpuLedgerRun,
  GpuPassSample,
  HardwareTierBudget,
  HardwareTierId,
  LedgerQuality,
  PassVerdict,
  PublicBenchmarksSnapshot,
  ResidencyClass,
  RumGpuTierRow,
  SubsystemDomain,
  SubsystemRuntimeMode,
  SubsystemScorecardEntry,
} from './types.ts';

const SOFTWARE_ADAPTER_RE = /\b(swiftshader|llvmpipe|lavapipe|software|warp|basic render)\b/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const HARDWARE_TIERS = new Set<string>(['mobile', 'laptop', 'desktop', 'retina']);
const QUALITIES = new Set<string>(['low', 'medium', 'high', 'ultra']);
const VERDICTS = new Set<string>(['pass', 'over', 'unknown']);
const DOMAINS = new Set<string>([
  'gpu',
  'worldgen',
  'sim',
  'audio',
  'math-noise',
  'runtime-ui',
  'edge-server',
]);
const RUNTIME_MODES = new Set<string>(['pure-ts', 'wasm+ts-fallback', 'wgsl-gpu']);
const RESIDENCY_CLASSES = new Set<string>([
  'eager-resident',
  'lazy-resident',
  'ephemeral-disposable',
  'shared-memory-candidate',
]);
const GPU_VENDORS = new Set<string>([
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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  for (const key of Object.getOwnPropertyNames(v)) {
    if (FORBIDDEN_KEYS.has(key)) return false;
  }
  return true;
}

function asString(v: unknown, maxLen = 400): string | null {
  return typeof v === 'string' && v.length > 0 && v.length <= maxLen ? v : null;
}

function asNonNegNum(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;
}

function asNullableNonNegNum(v: unknown): number | null | undefined {
  if (v === null) return null;
  const n = asNonNegNum(v);
  return n === null ? undefined : n;
}

function decodePassBudgets(raw: unknown): Record<'laptop' | 'hero', Record<string, number>> | null {
  if (!isPlainObject(raw)) return null;
  const out: Record<'laptop' | 'hero', Record<string, number>> = { laptop: {}, hero: {} };
  for (const profile of ['laptop', 'hero'] as const) {
    const mapRaw = raw[profile];
    if (!isPlainObject(mapRaw)) return null;
    for (const [k, val] of Object.entries(mapRaw)) {
      const n = asNonNegNum(val);
      if (n === null) return null;
      out[profile][k] = n;
    }
  }
  return out;
}

function decodeGpuRun(raw: unknown): GpuLedgerRun | null {
  if (!isPlainObject(raw)) return null;
  const commit = asString(raw.commit, 64);
  const recordedAt = asString(raw.recordedAt, 64);
  const adapter = asString(raw.adapter, 120);
  const hostClass = asString(raw.hostClass, 64);
  const scene = asString(raw.scene, 80);
  const quality = asString(raw.quality, 16);
  const resolution = asString(raw.resolution, 32);
  const frameP50Ms = asNonNegNum(raw.frameP50Ms);
  const frameP95Ms = asNonNegNum(raw.frameP95Ms);
  const gpuSumP50Ms = asNonNegNum(raw.gpuSumP50Ms);
  const gpuSumP95Ms = asNonNegNum(raw.gpuSumP95Ms);
  if (
    !commit ||
    !recordedAt ||
    !adapter ||
    SOFTWARE_ADAPTER_RE.test(adapter) ||
    !hostClass ||
    !scene ||
    !quality ||
    !QUALITIES.has(quality) ||
    !resolution ||
    frameP50Ms === null ||
    frameP95Ms === null ||
    gpuSumP50Ms === null ||
    gpuSumP95Ms === null ||
    !Array.isArray(raw.passes)
  ) {
    return null;
  }
  const passes: GpuPassSample[] = [];
  for (const item of raw.passes) {
    if (!isPlainObject(item)) return null;
    const pass = asString(item.pass, 64);
    const p50Ms = asNonNegNum(item.p50Ms);
    const p95Ms = asNonNegNum(item.p95Ms);
    const budgetMs = asNullableNonNegNum(item.budgetMs);
    const verdict = asString(item.verdict, 16);
    if (
      !pass ||
      p50Ms === null ||
      p95Ms === null ||
      budgetMs === undefined ||
      !verdict ||
      !VERDICTS.has(verdict)
    ) {
      return null;
    }
    passes.push({ pass, p50Ms, p95Ms, budgetMs, verdict: verdict as PassVerdict });
  }
  return {
    commit,
    recordedAt,
    adapter,
    hostClass,
    scene,
    quality: quality as LedgerQuality,
    resolution,
    frameP50Ms,
    frameP95Ms,
    gpuSumP50Ms,
    gpuSumP95Ms,
    passes,
  };
}

function decodeSubsystem(raw: unknown): SubsystemScorecardEntry | null {
  if (!isPlainObject(raw)) return null;
  const id = asString(raw.id, 80);
  const domain = asString(raw.domain, 24);
  const runtimeMode = asString(raw.runtimeMode, 24);
  const rationale = asString(raw.rationale, 500);
  const wasmModules = asNonNegNum(raw.wasmModules);
  const wireBytesRaw = asNonNegNum(raw.wireBytesRaw);
  const wireBytesGz = asNonNegNum(raw.wireBytesGz);
  if (
    !id ||
    !domain ||
    !DOMAINS.has(domain) ||
    !runtimeMode ||
    !RUNTIME_MODES.has(runtimeMode) ||
    !rationale ||
    typeof raw.hasBenchSuite !== 'boolean' ||
    wasmModules === null ||
    wireBytesRaw === null ||
    wireBytesGz === null ||
    !isPlainObject(raw.coldOverheadMs) ||
    !isPlainObject(raw.steadyState) ||
    !isPlainObject(raw.breakEven) ||
    !isPlainObject(raw.residency)
  ) {
    return null;
  }

  const cold = raw.coldOverheadMs;
  const fetchFastWifiMs = asNonNegNum(cold.fetchFastWifiMs);
  const fetchMobile4gMs = asNonNegNum(cold.fetchMobile4gMs);
  const jsParseEvalMs = asNonNegNum(cold.jsParseEvalMs);
  const wasmDecodeCompileInitMs = asNonNegNum(cold.wasmDecodeCompileInitMs);
  if (
    fetchFastWifiMs === null ||
    fetchMobile4gMs === null ||
    jsParseEvalMs === null ||
    wasmDecodeCompileInitMs === null
  ) {
    return null;
  }

  const ss = raw.steadyState;
  const benchmarkLabel = asString(ss.benchmarkLabel, 120);
  const pureTsUs = asNullableNonNegNum(ss.pureTsUs);
  const wasmUs = asNullableNonNegNum(ss.wasmUs);
  const speedupX = asNullableNonNegNum(ss.speedupX);
  const budgetLabel = asString(ss.budgetLabel, 120);
  if (
    !benchmarkLabel ||
    pureTsUs === undefined ||
    wasmUs === undefined ||
    speedupX === undefined ||
    !budgetLabel
  ) {
    return null;
  }

  const be = raw.breakEven;
  const amortizeCalls = asNullableNonNegNum(be.amortizeCalls);
  const typicalSessionCalls = asNullableNonNegNum(be.typicalSessionCalls);
  if (
    amortizeCalls === undefined ||
    typicalSessionCalls === undefined ||
    (be.amortizesInSession !== null && typeof be.amortizesInSession !== 'boolean')
  ) {
    return null;
  }

  const res = raw.residency;
  const wasmLinearPages = asNonNegNum(res.wasmLinearPages);
  const unboundedMemoryCount = asNonNegNum(res.unboundedMemoryCount);
  const residentThreads = asNonNegNum(res.residentThreads);
  const threadNote = asString(res.threadNote, 120);
  const totalResidentLinearKiB = asNonNegNum(res.totalResidentLinearKiB);
  const residencyClass = asString(res.residencyClass, 32);
  if (
    wasmLinearPages === null ||
    unboundedMemoryCount === null ||
    residentThreads === null ||
    !threadNote ||
    totalResidentLinearKiB === null ||
    !residencyClass ||
    !RESIDENCY_CLASSES.has(residencyClass)
  ) {
    return null;
  }

  return {
    id,
    domain: domain as SubsystemDomain,
    runtimeMode: runtimeMode as SubsystemRuntimeMode,
    rationale,
    hasBenchSuite: raw.hasBenchSuite,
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
    breakEven: {
      amortizeCalls,
      typicalSessionCalls,
      amortizesInSession: be.amortizesInSession,
    },
    residency: {
      wasmLinearPages,
      unboundedMemoryCount,
      residentThreads,
      threadNote,
      totalResidentLinearKiB,
      residencyClass: residencyClass as ResidencyClass,
    },
  };
}

/** Validates untrusted JSON as a v1 `PublicBenchmarksSnapshot` or returns `null`. */
export function decodePublicBenchmarksSnapshot(raw: unknown): PublicBenchmarksSnapshot | null {
  if (!isPlainObject(raw) || raw.v !== 1) return null;
  const generatedAt = asString(raw.generatedAt, 64);
  const commit = asString(raw.commit, 64);
  if (
    !generatedAt ||
    !commit ||
    !isPlainObject(raw.hardwareBudgets) ||
    !Array.isArray(raw.gpuLedger) ||
    !isPlainObject(raw.coverage) ||
    !Array.isArray(raw.subsystems) ||
    !isPlainObject(raw.wasmFleetSummary) ||
    !isPlainObject(raw.coldBootTimeline)
  ) {
    return null;
  }

  const hb = raw.hardwareBudgets;
  const frameBudgetMs = asNonNegNum(hb.frameBudgetMs);
  const passBudgetsMs = decodePassBudgets(hb.passBudgetsMs);
  if (frameBudgetMs === null || !Array.isArray(hb.tiers) || !passBudgetsMs) return null;
  const tiers: HardwareTierBudget[] = [];
  for (const t of hb.tiers) {
    if (!isPlainObject(t)) return null;
    const id = asString(t.id, 16);
    const target = asString(t.target, 80);
    const resolution = asString(t.resolution, 32);
    const gpuBudgetMs = asNonNegNum(t.gpuBudgetMs);
    const stretch =
      t.stretchGpuBudgetMs === undefined ? undefined : asNonNegNum(t.stretchGpuBudgetMs);
    if (
      !id ||
      !HARDWARE_TIERS.has(id) ||
      !target ||
      !resolution ||
      gpuBudgetMs === null ||
      stretch === null
    ) {
      return null;
    }
    tiers.push({
      id: id as HardwareTierId,
      target,
      resolution,
      gpuBudgetMs,
      ...(stretch !== undefined ? { stretchGpuBudgetMs: stretch } : {}),
    });
  }

  const gpuLedger: GpuLedgerRun[] = [];
  for (const r of raw.gpuLedger) {
    const decoded = decodeGpuRun(r);
    if (!decoded) return null;
    gpuLedger.push(decoded);
  }

  const cov = raw.coverage;
  const benchmarkedPackages = asNonNegNum(cov.benchmarkedPackages);
  const totalPackages = asNonNegNum(cov.totalPackages);
  const pct = asNonNegNum(cov.pct);
  if (
    benchmarkedPackages === null ||
    totalPackages === null ||
    pct === null ||
    !Array.isArray(cov.suites) ||
    !Array.isArray(cov.gaps)
  ) {
    return null;
  }
  const suites: { package: string; files: string[] }[] = [];
  for (const s of cov.suites) {
    if (!isPlainObject(s)) return null;
    const pkg = asString(s.package, 80);
    if (!pkg || !Array.isArray(s.files)) return null;
    const files: string[] = [];
    for (const f of s.files) {
      const str = asString(f, 160);
      if (!str) return null;
      files.push(str);
    }
    suites.push({ package: pkg, files });
  }
  const gaps: string[] = [];
  for (const g of cov.gaps) {
    const str = asString(g, 80);
    if (!str) return null;
    gaps.push(str);
  }

  const subsystems: SubsystemScorecardEntry[] = [];
  for (const s of raw.subsystems) {
    const decoded = decodeSubsystem(s);
    if (!decoded) return null;
    subsystems.push(decoded);
  }

  const wf = raw.wasmFleetSummary;
  const totalModules = asNonNegNum(wf.totalModules);
  const maxModuleBytesCap = asNonNegNum(wf.maxModuleBytesCap);
  const rawBytes = asNonNegNum(wf.rawBytes);
  const gzipSumBytes = asNonNegNum(wf.gzipSumBytes);
  const totalInitialPages = asNonNegNum(wf.totalInitialPages);
  const singleInstanceLinearMiB = asNonNegNum(wf.singleInstanceLinearMiB);
  const unboundedMemoryModules = asNonNegNum(wf.unboundedMemoryModules);
  const simdModules = asNonNegNum(wf.simdModules);
  const zeroImportModules = asNonNegNum(wf.zeroImportModules);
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

  const cb = raw.coldBootTimeline;
  if (!isPlainObject(cb.budgets) || !Array.isArray(cb.points)) return null;
  const initialHtmlAndPreloadGz = asNonNegNum(cb.budgets.initialHtmlAndPreloadGz);
  const onboardingBootGz = asNonNegNum(cb.budgets.onboardingBootGz);
  const firstViewMs = asNonNegNum(cb.budgets.firstViewMs);
  if (initialHtmlAndPreloadGz === null || onboardingBootGz === null || firstViewMs === null) {
    return null;
  }
  const points: ColdBootPoint[] = [];
  for (const p of cb.points) {
    if (!isPlainObject(p)) return null;
    const date = asString(p.date, 32);
    const pCommit = asString(p.commit, 64);
    const label = asString(p.label, 80);
    const initGz = asNonNegNum(p.initialHtmlAndPreloadGz);
    const onbGz = asNonNegNum(p.onboardingBootGz);
    const firstFrameP50Ms = asNullableNonNegNum(p.firstFrameP50Ms);
    const note = asString(p.note, 240);
    if (
      !date ||
      !pCommit ||
      !label ||
      initGz === null ||
      onbGz === null ||
      firstFrameP50Ms === undefined ||
      !note
    ) {
      return null;
    }
    points.push({
      date,
      commit: pCommit,
      label,
      initialHtmlAndPreloadGz: initGz,
      onboardingBootGz: onbGz,
      firstFrameP50Ms,
      note,
    });
  }

  return {
    v: 1,
    generatedAt,
    commit,
    hardwareBudgets: { frameBudgetMs, tiers, passBudgetsMs },
    gpuLedger,
    coverage: { benchmarkedPackages, totalPackages, pct, suites, gaps },
    subsystems,
    wasmFleetSummary: {
      totalModules,
      maxModuleBytesCap,
      rawBytes,
      gzipSumBytes,
      totalInitialPages,
      singleInstanceLinearMiB,
      unboundedMemoryModules,
      simdModules,
      zeroImportModules,
    },
    coldBootTimeline: {
      budgets: { initialHtmlAndPreloadGz, onboardingBootGz, firstViewMs },
      points,
    },
  };
}

/** Validates untrusted JSON from `GET /_/benchmarks/summary` and drops buckets below `k >= 5`. */
export function decodeCommunityBenchmarksSummary(raw: unknown): CommunityBenchmarksSummary | null {
  if (!isPlainObject(raw) || raw.v !== 1) return null;
  const generatedAt = asString(raw.generatedAt, 64);
  const minK = asNonNegNum(raw.minK);
  const source = asString(raw.source, 32);
  const suppressedBuckets = asNonNegNum(raw.suppressedBuckets);
  const windowDays = raw.windowDays;
  if (
    !generatedAt ||
    minK === null ||
    minK < 5 ||
    !source ||
    suppressedBuckets === null ||
    (windowDays !== 7 && windowDays !== 30 && windowDays !== 90) ||
    !Array.isArray(raw.communityTiers) ||
    !Array.isArray(raw.rumGpuTiers)
  ) {
    return null;
  }

  const communityTiers: CommunityTierRow[] = [];
  for (const r of raw.communityTiers) {
    if (!isPlainObject(r)) return null;
    const gpuVendor = asString(r.gpuVendor, 24);
    const deviceClass = asString(r.deviceClass, 32);
    const quality = asString(r.quality, 24);
    const runs = asNonNegNum(r.runs);
    const fpsP50 = asNonNegNum(r.fpsP50);
    const frameP50Ms = asNonNegNum(r.frameP50Ms);
    const frameP95Ms = asNonNegNum(r.frameP95Ms);
    const over20Ratio = asNonNegNum(r.over20Ratio);
    const coldBootP50Ms = asNullableNonNegNum(r.coldBootP50Ms);
    if (
      !gpuVendor ||
      !GPU_VENDORS.has(gpuVendor) ||
      !deviceClass ||
      !quality ||
      runs === null ||
      fpsP50 === null ||
      frameP50Ms === null ||
      frameP95Ms === null ||
      over20Ratio === null ||
      coldBootP50Ms === undefined
    ) {
      return null;
    }
    if (runs < minK) continue;
    communityTiers.push({
      gpuVendor: gpuVendor as CommunityGpuVendor,
      deviceClass,
      quality,
      runs,
      fpsP50,
      frameP50Ms,
      frameP95Ms,
      over20Ratio,
      coldBootP50Ms,
    });
  }

  const rumGpuTiers: RumGpuTierRow[] = [];
  for (const r of raw.rumGpuTiers) {
    if (!isPlainObject(r)) return null;
    const gpuVendor = asString(r.gpuVendor, 24);
    const windows = asNonNegNum(r.windows);
    const samples = asNonNegNum(r.samples);
    const fpsP50 = asNonNegNum(r.fpsP50);
    const frameP50Ms = asNonNegNum(r.frameP50Ms);
    const frameP95Ms = asNonNegNum(r.frameP95Ms);
    if (
      !gpuVendor ||
      !GPU_VENDORS.has(gpuVendor) ||
      windows === null ||
      samples === null ||
      fpsP50 === null ||
      frameP50Ms === null ||
      frameP95Ms === null
    ) {
      return null;
    }
    rumGpuTiers.push({
      gpuVendor: gpuVendor as CommunityGpuVendor,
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
