/** Schema version for normalized cross-subsystem logic benchmark ledgers (`logic-ledger.json`). */
export const LOGIC_LEDGER_VERSION = 1 as const;

/** Default regression threshold percentage required before `--compare` fails on non-overlapping IQR. */
export const DEFAULT_MAX_REGRESSION_PCT = 5;

/** Object keys rejected on all untrusted JSON inputs to prevent prototype pollution. */
export const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

export type LogicRunnerKind = 'vitest-bench' | 'node-script';

type LogicSourceFormat =
  | 'logic-bench-report'
  | 'vitest-json'
  | 'node-script-stdout'
  | 'sim-tick-stdout';

export type AbVariantVerdict = 'WASM_WINS' | 'TS_WINS' | 'TIE_OVERLAP' | 'PARITY_FAIL';

export interface LogicLifecycleMeta {
  readonly wireBytesGz?: number | null;
  readonly coldInitMs?: number | null;
  readonly linearMemPages?: number | null;
  readonly breakEvenCalls?: number | null;
  readonly heapDeltaBytesPerOp?: number | null;
}

export interface DiscoveredLogicSuite {
  readonly suiteId: string;
  readonly absPath: string;
  readonly packageId: string;
  readonly packageDir: string;
  readonly packageName: string;
  readonly runnerKind: LogicRunnerKind;
  readonly needsVmModules: boolean;
}

export interface LogicTaskResult {
  readonly id: string;
  readonly suiteId: string;
  readonly packageId: string;
  readonly packageName: string;
  readonly group: string;
  readonly benchmark: string;
  readonly rawName: string;
  readonly variant: string;
  readonly sourceFormat: LogicSourceFormat;
  readonly p50Us: number;
  readonly p95Us: number;
  readonly meanUs: number;
  readonly iqrLoUs: number;
  readonly iqrHiUs: number;
  readonly opsPerSec: number;
  readonly samplesCount: number;
  readonly parityOk: boolean;
  readonly lifecycle?: LogicLifecycleMeta;
}

export interface LogicVariantComparison {
  readonly packageId: string;
  readonly suiteId: string;
  readonly benchmark: string;
  readonly baselineVariant: string;
  readonly candidateVariant: string;
  readonly baselineP50Us: number;
  readonly baselineP95Us: number;
  readonly baselineIqrLoUs: number;
  readonly baselineIqrHiUs: number;
  readonly candidateP50Us: number;
  readonly candidateP95Us: number;
  readonly candidateIqrLoUs: number;
  readonly candidateIqrHiUs: number;
  readonly speedupX: number;
  readonly deltaPct: number;
  readonly iqrOverlap: boolean;
  readonly parityOk: boolean;
  readonly verdict: AbVariantVerdict;
  readonly lifecycle?: LogicLifecycleMeta;
}

export interface LogicSuiteOutcome {
  readonly suiteId: string;
  readonly packageId: string;
  readonly packageName: string;
  readonly runnerKind: LogicRunnerKind;
  readonly ok: boolean;
  readonly durationMs: number;
  readonly taskCount: number;
  readonly parityFailures: number;
  readonly error?: string;
}

export interface LogicSubsystemSummary {
  readonly packageId: string;
  readonly benchmarkLabel: string;
  readonly pureTsUs: number | null;
  readonly wasmUs: number | null;
  readonly speedupX: number | null;
  readonly p95Us: number | null;
  readonly taskCount: number;
}

export interface LogicLedgerReport {
  readonly v: typeof LOGIC_LEDGER_VERSION;
  readonly generatedAt: string;
  readonly commit: string;
  readonly filter: string | null;
  readonly variants: readonly string[];
  readonly suites: readonly LogicSuiteOutcome[];
  readonly tasks: readonly LogicTaskResult[];
  readonly comparisons: readonly LogicVariantComparison[];
  readonly bottlenecks: readonly LogicTaskResult[];
  readonly subsystems: Readonly<Record<string, LogicSubsystemSummary>>;
}

type LogicCompareStatus = 'regression' | 'improved' | 'overlap-noise' | 'unchanged' | 'parity-fail';

export interface LogicRegressionItem {
  readonly taskId: string;
  readonly packageId: string;
  readonly benchmark: string;
  readonly variant: string;
  readonly baselineP50Us: number;
  readonly currentP50Us: number;
  readonly baselineIqrLoUs: number;
  readonly baselineIqrHiUs: number;
  readonly currentIqrLoUs: number;
  readonly currentIqrHiUs: number;
  readonly deltaPct: number;
  readonly iqrOverlap: boolean;
  readonly parityRegressed: boolean;
  readonly regressed: boolean;
  readonly status: LogicCompareStatus;
}

export interface LogicBaselineCompareResult {
  readonly ok: boolean;
  readonly maxRegressionPct: number;
  readonly minAbsUs: number;
  readonly comparedCount: number;
  readonly regressions: readonly LogicRegressionItem[];
  readonly improvements: readonly LogicRegressionItem[];
  readonly overlapNoise: readonly LogicRegressionItem[];
  readonly parityRegressions: readonly LogicRegressionItem[];
  readonly items: readonly LogicRegressionItem[];
}

/** Rounds finite numbers to 3 decimal places while preserving zero safely. */
export function round3(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Returns true when two closed IQR intervals `[aLo, aHi]` and `[bLo, bHi]` intersect. */
export function intervalsOverlap(aLo: number, aHi: number, bLo: number, bHi: number): boolean {
  const lowA = Math.min(aLo, aHi);
  const highA = Math.max(aLo, aHi);
  const lowB = Math.min(bLo, bHi);
  const highB = Math.max(bLo, bHi);
  return lowA <= highB && lowB <= highA;
}

/** Validates that a value is a plain object containing no forbidden prototype keys. */
export function assertPlainSafeRecord(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label}: expected plain object`);
  }
  const rec = value as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(rec)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label}: forbidden property "${key}"`);
    }
  }
  return rec;
}
