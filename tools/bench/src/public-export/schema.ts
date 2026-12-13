// Deterministic schema, formulas, and validator for the public `/benchmarks` snapshot (`v: 1`).
// Schema matches `docs/design/69-public-changelog-and-benchmarks.md` §3.3 (issue #5627).
// Layer 8 (`tools/bench`): Node built-ins + local modules only (zero `@arcward/*` imports).

import { isSoftwareAdapter } from '../compare.ts';
import type { AdapterInfo } from '../types.ts';

/** True when a formatted adapter string or `AdapterInfo` object identifies a software/CPU rasteriser. */
export function isSoftwareAdapterLabel(adapter: unknown): boolean {
  if (typeof adapter === 'string') {
    const trimmed = adapter.trim();
    if (!trimmed || trimmed.toLowerCase() === 'unknown') return true;
    return isSoftwareAdapter({ vendor: '', architecture: '', description: trimmed });
  }
  return isSoftwareAdapter(adapter as AdapterInfo);
}

export const PUBLIC_BENCHMARKS_SNAPSHOT_VERSION = 1 as const;
export const MAX_PUBLIC_SNAPSHOT_RAW_BYTES = 64 * 1024;
export const MAX_PUBLIC_SNAPSHOT_GZIP_BYTES = 16 * 1024;
const WASM_LINEAR_PAGE_KIB = 64;
export const FAST_WIFI_MBPS = 50;
export const MOBILE_4G_MBPS = 10;

type HardwareTierId = 'mobile' | 'laptop' | 'desktop' | 'retina';
export type SnapshotQuality = 'low' | 'medium' | 'high' | 'ultra';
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
export type WasmResidencyClass =
  | 'eager-resident'
  | 'lazy-resident'
  | 'ephemeral-disposable'
  | 'shared-memory-candidate';

export interface HardwareBudgetTier {
  readonly id: HardwareTierId;
  readonly target: string;
  readonly resolution: string;
  readonly gpuBudgetMs: number;
  readonly stretchGpuBudgetMs?: number;
}

export interface GpuPassSummary {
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
  readonly quality: SnapshotQuality;
  readonly resolution: string;
  readonly frameP50Ms: number;
  readonly frameP95Ms: number;
  readonly gpuSumP50Ms: number;
  readonly gpuSumP95Ms: number;
  readonly passes: readonly GpuPassSummary[];
}

export interface CoverageSuite {
  readonly package: string;
  readonly files: readonly string[];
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
    readonly residencyClass: WasmResidencyClass;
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

export interface ColdBootTimelinePoint {
  readonly date: string;
  readonly commit: string;
  readonly label: string;
  readonly initialHtmlAndPreloadGz: number;
  readonly onboardingBootGz: number;
  readonly firstFrameP50Ms: number | null;
  readonly note: string;
}

export interface PublicBenchmarksSnapshot {
  readonly v: typeof PUBLIC_BENCHMARKS_SNAPSHOT_VERSION;
  readonly generatedAt: string;
  readonly commit: string;
  readonly hardwareBudgets: {
    readonly frameBudgetMs: number;
    readonly tiers: readonly HardwareBudgetTier[];
    readonly passBudgetsMs: Readonly<Record<'laptop' | 'hero', Readonly<Record<string, number>>>>;
  };
  readonly gpuLedger: readonly GpuLedgerEntry[];
  readonly coverage: {
    readonly benchmarkedPackages: number;
    readonly totalPackages: number;
    readonly pct: number;
    readonly suites: readonly CoverageSuite[];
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
    readonly points: readonly ColdBootTimelinePoint[];
  };
}

const FORBIDDEN_OBJECT_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const VALID_TIER_IDS = new Set<HardwareTierId>(['mobile', 'laptop', 'desktop', 'retina']);
const VALID_QUALITIES = new Set<SnapshotQuality>(['low', 'medium', 'high', 'ultra']);
const VALID_VERDICTS = new Set<PassVerdict>(['pass', 'over', 'unknown']);
const VALID_DOMAINS = new Set<SubsystemDomain>([
  'gpu',
  'worldgen',
  'sim',
  'audio',
  'math-noise',
  'runtime-ui',
  'edge-server',
]);
const VALID_RUNTIME_MODES = new Set<SubsystemRuntimeMode>([
  'pure-ts',
  'wasm+ts-fallback',
  'wgsl-gpu',
]);
const VALID_RESIDENCY_CLASSES = new Set<WasmResidencyClass>([
  'eager-resident',
  'lazy-resident',
  'ephemeral-disposable',
  'shared-memory-candidate',
]);

/** Deterministic 3-decimal rounding helper for serialized metrics. */
export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/** Computes wire transfer latency in ms for a gzip payload over a given Mbps link. */
export function computeColdFetchMs(gzipBytes: number, bandwidthMbps: number): number {
  if (!Number.isFinite(gzipBytes) || gzipBytes < 0) {
    throw new RangeError(`Expected non-negative finite gzipBytes, received ${gzipBytes}`);
  }
  if (!Number.isFinite(bandwidthMbps) || bandwidthMbps <= 0) {
    throw new RangeError(`Expected positive finite bandwidthMbps, received ${bandwidthMbps}`);
  }
  return round3(((gzipBytes * 8) / (bandwidthMbps * 1_000_000)) * 1000);
}

/**
 * Computes amortized call break-even `N_amortize` per Design 69 §3.2:
 * `null` represents `∞` whenever pure TS wins (`tsCallUs <= wasmCallUs`) or lacks a pair.
 */
export function computeAmortizeCalls(
  coldWasmMs: number,
  coldTsMs: number,
  tsCallUs: number | null,
  wasmCallUs: number | null,
): number | null {
  if (
    tsCallUs === null ||
    wasmCallUs === null ||
    !Number.isFinite(coldWasmMs) ||
    !Number.isFinite(coldTsMs) ||
    !Number.isFinite(tsCallUs) ||
    !Number.isFinite(wasmCallUs)
  ) {
    return null;
  }
  const savedUs = tsCallUs - wasmCallUs;
  if (savedUs <= 0) return null;
  const savedMsPerCall = savedUs / 1000;
  return Math.max(0, Math.ceil((coldWasmMs - coldTsMs) / savedMsPerCall));
}

/** Computes total linear WASM memory committed across resident threads in KiB. */
export function computeTotalResidentLinearKiB(
  wasmLinearPages: number,
  residentThreads: number,
): number {
  return wasmLinearPages * WASM_LINEAR_PAGE_KIB * residentThreads;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNonNeg(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function scanSafetyErrors(value: unknown, path: string, errors: string[]): void {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    errors.push(`${path}: expected finite number`);
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanSafetyErrors(value[i], `${path}[${i}]`, errors);
    }
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      errors.push(`${path}: forbidden prototype key "${key}"`);
      continue;
    }
    scanSafetyErrors((value as Record<string, unknown>)[key], `${path}.${key}`, errors);
  }
}

function validateHardwareBudgets(raw: unknown, errors: string[]): void {
  if (!isPlainRecord(raw)) {
    errors.push('hardwareBudgets: must be an object');
    return;
  }
  if (
    typeof raw.frameBudgetMs !== 'number' ||
    !Number.isFinite(raw.frameBudgetMs) ||
    raw.frameBudgetMs <= 0
  ) {
    errors.push('hardwareBudgets.frameBudgetMs: must be positive finite number');
  }
  if (!Array.isArray(raw.tiers) || raw.tiers.length === 0) {
    errors.push('hardwareBudgets.tiers: must be a non-empty array');
  } else {
    for (let i = 0; i < raw.tiers.length; i++) {
      const tier = raw.tiers[i];
      if (!isPlainRecord(tier)) {
        errors.push(`hardwareBudgets.tiers[${i}]: must be an object`);
        continue;
      }
      if (!VALID_TIER_IDS.has(tier.id as HardwareTierId)) {
        errors.push(`hardwareBudgets.tiers[${i}].id: invalid tier`);
      }
      if (!isNonEmptyString(tier.target) || !isNonEmptyString(tier.resolution)) {
        errors.push(`hardwareBudgets.tiers[${i}]: target and resolution required`);
      }
      if (!isFiniteNonNeg(tier.gpuBudgetMs)) {
        errors.push(`hardwareBudgets.tiers[${i}].gpuBudgetMs: must be non-negative`);
      }
    }
  }
  if (
    !isPlainRecord(raw.passBudgetsMs) ||
    !isPlainRecord(raw.passBudgetsMs.laptop) ||
    !isPlainRecord(raw.passBudgetsMs.hero)
  ) {
    errors.push('hardwareBudgets.passBudgetsMs: must include laptop and hero maps');
  }
}

function validateGpuLedger(raw: unknown, errors: string[]): void {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push('gpuLedger: must be a non-empty array of verified hardware runs');
    return;
  }
  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    const prefix = `gpuLedger[${i}]`;
    if (!isPlainRecord(entry)) {
      errors.push(`${prefix}: must be an object`);
      continue;
    }
    if (
      !isNonEmptyString(entry.commit) ||
      !isNonEmptyString(entry.recordedAt) ||
      !isNonEmptyString(entry.scene)
    ) {
      errors.push(`${prefix}: commit, recordedAt, scene required`);
    }
    if (!isNonEmptyString(entry.adapter)) {
      errors.push(`${prefix}.adapter: required`);
    } else if (isSoftwareAdapterLabel(entry.adapter)) {
      errors.push(`${prefix}.adapter: software adapter "${entry.adapter}" is strictly disallowed`);
    }
    if (!VALID_QUALITIES.has(entry.quality as SnapshotQuality)) {
      errors.push(`${prefix}.quality: invalid quality "${String(entry.quality)}"`);
    }
    if (
      !isFiniteNonNeg(entry.frameP50Ms) ||
      !isFiniteNonNeg(entry.frameP95Ms) ||
      !isFiniteNonNeg(entry.gpuSumP50Ms) ||
      !isFiniteNonNeg(entry.gpuSumP95Ms)
    ) {
      errors.push(`${prefix}: timing metrics must be finite non-negative numbers`);
    }
    if (!Array.isArray(entry.passes)) {
      errors.push(`${prefix}.passes: must be an array`);
    } else {
      for (let p = 0; p < entry.passes.length; p++) {
        const pass = entry.passes[p];
        if (
          !isPlainRecord(pass) ||
          !isNonEmptyString(pass.pass) ||
          !VALID_VERDICTS.has(pass.verdict as PassVerdict)
        ) {
          errors.push(`${prefix}.passes[${p}]: invalid pass entry`);
        }
      }
    }
  }
}

function validateCoverage(raw: unknown, errors: string[]): void {
  if (!isPlainRecord(raw)) {
    errors.push('coverage: must be an object');
    return;
  }
  const bench = raw.benchmarkedPackages;
  const total = raw.totalPackages;
  if (
    !Number.isInteger(bench) ||
    !Number.isInteger(total) ||
    (total as number) <= 0 ||
    (bench as number) < 0 ||
    (bench as number) > (total as number)
  ) {
    errors.push('coverage: invalid benchmarkedPackages / totalPackages bounds');
    return;
  }
  const expectedPct = Number((((bench as number) / (total as number)) * 100).toFixed(1));
  if (typeof raw.pct !== 'number' || Math.abs(raw.pct - expectedPct) > 0.11) {
    errors.push(`coverage.pct: expected ${expectedPct}, received ${String(raw.pct)}`);
  }
  if (!Array.isArray(raw.suites) || !Array.isArray(raw.gaps)) {
    errors.push('coverage.suites and coverage.gaps must be arrays');
  }
}

function validateSubsystems(raw: unknown, errors: string[]): void {
  if (!Array.isArray(raw) || raw.length === 0) {
    errors.push('subsystems: must be a non-empty array');
    return;
  }
  const seen = new Set<string>();
  for (let i = 0; i < raw.length; i++) {
    const sub = raw[i];
    const prefix = `subsystems[${i}]`;
    if (!isPlainRecord(sub)) {
      errors.push(`${prefix}: must be an object`);
      continue;
    }
    if (!isNonEmptyString(sub.id)) {
      errors.push(`${prefix}.id: required`);
    } else if (seen.has(sub.id)) {
      errors.push(`${prefix}.id: duplicate subsystem "${sub.id}"`);
    } else {
      seen.add(sub.id);
    }
    if (!VALID_DOMAINS.has(sub.domain as SubsystemDomain)) {
      errors.push(`${prefix}.domain: invalid domain`);
    }
    if (!VALID_RUNTIME_MODES.has(sub.runtimeMode as SubsystemRuntimeMode)) {
      errors.push(`${prefix}.runtimeMode: invalid mode`);
    }
    if (!isNonEmptyString(sub.rationale) || typeof sub.hasBenchSuite !== 'boolean') {
      errors.push(`${prefix}: rationale and hasBenchSuite required`);
    }
    if (
      !isFiniteNonNeg(sub.wasmModules) ||
      !isFiniteNonNeg(sub.wireBytesRaw) ||
      !isFiniteNonNeg(sub.wireBytesGz)
    ) {
      errors.push(`${prefix}: wasmModules and wireBytes must be non-negative`);
    }
    if (
      !isPlainRecord(sub.coldOverheadMs) ||
      !isFiniteNonNeg(sub.coldOverheadMs.fetchFastWifiMs) ||
      !isFiniteNonNeg(sub.coldOverheadMs.fetchMobile4gMs) ||
      !isFiniteNonNeg(sub.coldOverheadMs.jsParseEvalMs) ||
      !isFiniteNonNeg(sub.coldOverheadMs.wasmDecodeCompileInitMs)
    ) {
      errors.push(`${prefix}.coldOverheadMs: invalid timings`);
    }
    if (
      !isPlainRecord(sub.breakEven) ||
      (sub.breakEven.amortizeCalls !== null &&
        (!Number.isInteger(sub.breakEven.amortizeCalls) ||
          (sub.breakEven.amortizeCalls as number) < 0))
    ) {
      errors.push(`${prefix}.breakEven.amortizeCalls: must be null or non-negative integer`);
    }
    if (
      !isPlainRecord(sub.residency) ||
      !VALID_RESIDENCY_CLASSES.has(sub.residency.residencyClass as WasmResidencyClass)
    ) {
      errors.push(`${prefix}.residency: invalid residency block`);
    } else if (
      isFiniteNonNeg(sub.residency.wasmLinearPages) &&
      isFiniteNonNeg(sub.residency.residentThreads) &&
      sub.residency.totalResidentLinearKiB !==
        computeTotalResidentLinearKiB(sub.residency.wasmLinearPages, sub.residency.residentThreads)
    ) {
      errors.push(`${prefix}.residency.totalResidentLinearKiB: formula mismatch`);
    }
  }
}

function validateWasmFleetAndTimeline(fleet: unknown, timeline: unknown, errors: string[]): void {
  if (!isPlainRecord(fleet)) {
    errors.push('wasmFleetSummary: must be an object');
  } else {
    for (const key of [
      'totalModules',
      'maxModuleBytesCap',
      'rawBytes',
      'gzipSumBytes',
      'totalInitialPages',
      'singleInstanceLinearMiB',
      'unboundedMemoryModules',
      'simdModules',
      'zeroImportModules',
    ]) {
      if (!isFiniteNonNeg(fleet[key])) {
        errors.push(`wasmFleetSummary.${key}: must be non-negative number`);
      }
    }
  }
  if (
    !isPlainRecord(timeline) ||
    !isPlainRecord(timeline.budgets) ||
    !Array.isArray(timeline.points) ||
    timeline.points.length === 0
  ) {
    errors.push('coldBootTimeline: must include budgets and non-empty points');
  }
}

/** Validates any parsed value against `PublicBenchmarksSnapshot` (`v: 1`), returning error strings. */
export function validatePublicBenchmarksSnapshot(value: unknown): string[] {
  const errors: string[] = [];
  scanSafetyErrors(value, '$', errors);
  if (!isPlainRecord(value)) {
    errors.push('root: must be a plain object');
    return errors;
  }
  if (value.v !== PUBLIC_BENCHMARKS_SNAPSHOT_VERSION) {
    errors.push(`v: expected ${PUBLIC_BENCHMARKS_SNAPSHOT_VERSION}, received ${String(value.v)}`);
  }
  if (!isNonEmptyString(value.generatedAt) || Number.isNaN(Date.parse(value.generatedAt))) {
    errors.push('generatedAt: must be a valid ISO-8601 timestamp');
  }
  if (!isNonEmptyString(value.commit)) {
    errors.push('commit: must be a non-empty string');
  }
  validateHardwareBudgets(value.hardwareBudgets, errors);
  validateGpuLedger(value.gpuLedger, errors);
  validateCoverage(value.coverage, errors);
  validateSubsystems(value.subsystems, errors);
  validateWasmFleetAndTimeline(value.wasmFleetSummary, value.coldBootTimeline, errors);
  return errors;
}
