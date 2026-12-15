import {
  type AbVariantVerdict,
  assertPlainSafeRecord,
  DEFAULT_MAX_REGRESSION_PCT,
  FORBIDDEN_KEYS,
  intervalsOverlap,
  LOGIC_LEDGER_VERSION,
  type LogicBaselineCompareResult,
  type LogicLedgerReport,
  type LogicRegressionItem,
  type LogicSubsystemSummary,
  type LogicTaskResult,
  type LogicVariantComparison,
  round3,
} from './types.ts';

const VARIANT_BASELINE_PRIORITY: readonly string[] = [
  'pure-ts',
  'ts',
  'algo-ts',
  'math-ref',
  'default',
];

function nonNegFinite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

function classifyAbVerdict(
  parityOk: boolean,
  speedupX: number,
  iqrOverlap: boolean,
): AbVariantVerdict {
  if (!parityOk) return 'PARITY_FAIL';
  if (iqrOverlap) return 'TIE_OVERLAP';
  if (speedupX >= 1.35) return 'WASM_WINS';
  if (speedupX <= 0.95) return 'TS_WINS';
  return 'TIE_OVERLAP';
}

function pickBaselineTask(tasks: readonly LogicTaskResult[]): LogicTaskResult {
  for (const preferred of VARIANT_BASELINE_PRIORITY) {
    const found = tasks.find((t) => t.variant === preferred);
    if (found) return found;
  }
  return tasks[0] as LogicTaskResult;
}

/** Builds paired A/B comparisons when a benchmark reports two or more variants. */
export function buildAbComparisons(
  tasks: readonly LogicTaskResult[],
): readonly LogicVariantComparison[] {
  const groups = new Map<string, LogicTaskResult[]>();
  for (const task of tasks) {
    const key = `${task.suiteId}::${task.benchmark}`;
    const bucket = groups.get(key);
    if (bucket) bucket.push(task);
    else groups.set(key, [task]);
  }

  const out: LogicVariantComparison[] = [];
  for (const groupTasks of groups.values()) {
    if (groupTasks.length < 2) continue;
    const baseline = pickBaselineTask(groupTasks);
    for (const candidate of groupTasks) {
      if (candidate === baseline) continue;
      const speedupX =
        candidate.p50Us > 0 && baseline.p50Us > 0 ? round3(baseline.p50Us / candidate.p50Us) : 0;
      const deltaPct =
        baseline.p50Us > 0
          ? round3(((candidate.p50Us - baseline.p50Us) / baseline.p50Us) * 100)
          : 0;
      const iqrOverlap = intervalsOverlap(
        baseline.iqrLoUs,
        baseline.iqrHiUs,
        candidate.iqrLoUs,
        candidate.iqrHiUs,
      );
      const parityOk = baseline.parityOk && candidate.parityOk;
      out.push({
        packageId: candidate.packageId,
        suiteId: candidate.suiteId,
        benchmark: candidate.benchmark,
        baselineVariant: baseline.variant,
        candidateVariant: candidate.variant,
        baselineP50Us: baseline.p50Us,
        baselineP95Us: baseline.p95Us,
        baselineIqrLoUs: baseline.iqrLoUs,
        baselineIqrHiUs: baseline.iqrHiUs,
        candidateP50Us: candidate.p50Us,
        candidateP95Us: candidate.p95Us,
        candidateIqrLoUs: candidate.iqrLoUs,
        candidateIqrHiUs: candidate.iqrHiUs,
        speedupX,
        deltaPct,
        iqrOverlap,
        parityOk,
        verdict: classifyAbVerdict(parityOk, speedupX, iqrOverlap),
        ...(candidate.lifecycle ? { lifecycle: candidate.lifecycle } : {}),
      });
    }
  }

  return out.sort((a, b) =>
    b.baselineP50Us !== a.baselineP50Us
      ? b.baselineP50Us - a.baselineP50Us
      : a.packageId.localeCompare(b.packageId),
  );
}

/** Ranks tasks descending by median `p50Us` latency so top bottlenecks surface first. */
export function buildRankedBottlenecks(
  tasks: readonly LogicTaskResult[],
): readonly LogicTaskResult[] {
  return [...tasks].sort((a, b) =>
    b.p50Us !== a.p50Us
      ? b.p50Us - a.p50Us
      : b.p95Us !== a.p95Us
        ? b.p95Us - a.p95Us
        : a.id.localeCompare(b.id),
  );
}

/** Aggregates representative pure-TS / WASM measurements per package for `public-export`. */
export function buildSubsystemSummaries(
  tasks: readonly LogicTaskResult[],
  comparisons: readonly LogicVariantComparison[],
): Readonly<Record<string, LogicSubsystemSummary>> {
  const pkgTasks = new Map<string, LogicTaskResult[]>();
  for (const t of tasks) {
    const list = pkgTasks.get(t.packageId);
    if (list) list.push(t);
    else pkgTasks.set(t.packageId, [t]);
  }

  const pkgComps = new Map<string, LogicVariantComparison[]>();
  for (const c of comparisons) {
    const list = pkgComps.get(c.packageId);
    if (list) list.push(c);
    else pkgComps.set(c.packageId, [c]);
  }

  const out: Record<string, LogicSubsystemSummary> = {};
  for (const packageId of [...pkgTasks.keys()].sort()) {
    const list = pkgTasks.get(packageId) ?? [];
    const comps = pkgComps.get(packageId) ?? [];
    const bestComp = comps
      .filter((c) => c.candidateVariant.startsWith('wasm'))
      .sort((a, b) => b.baselineP50Us - a.baselineP50Us)[0];

    if (bestComp) {
      out[packageId] = {
        packageId,
        benchmarkLabel: bestComp.benchmark,
        pureTsUs: bestComp.baselineP50Us,
        wasmUs: bestComp.candidateP50Us,
        speedupX: bestComp.speedupX,
        p95Us: Math.max(bestComp.baselineP95Us, bestComp.candidateP95Us),
        taskCount: list.length,
      };
      continue;
    }

    const pureTs = list.filter((t) => t.variant === 'pure-ts' || t.variant === 'ts');
    // Prefer batched/tile benchmarks over unbatched `scalar` comparison loops when both exist (#6304).
    const nonScalar = pureTs.filter((t) => !/\bscalar\b/i.test(t.benchmark));
    const tsPool = nonScalar.length > 0 ? nonScalar : pureTs.length > 0 ? pureTs : list;
    const tsTop = tsPool.slice().sort((a, b) => b.p50Us - a.p50Us)[0];
    if (tsTop) {
      out[packageId] = {
        packageId,
        benchmarkLabel: tsTop.benchmark,
        pureTsUs: tsTop.p50Us,
        wasmUs: null,
        speedupX: null,
        p95Us: tsTop.p95Us,
        taskCount: list.length,
      };
    }
  }
  return out;
}

function assertValidTaskItem(raw: unknown, index: number): LogicTaskResult {
  const rec = assertPlainSafeRecord(raw, `tasks[${index}]`);
  for (const reqStr of ['id', 'suiteId', 'packageId', 'benchmark', 'variant'] as const) {
    if (typeof rec[reqStr] !== 'string' || !(rec[reqStr] as string).trim()) {
      throw new Error(`tasks[${index}].${reqStr}: must be a non-empty string`);
    }
  }
  for (const numField of ['p50Us', 'p95Us', 'meanUs', 'iqrLoUs', 'iqrHiUs'] as const) {
    const v = rec[numField];
    if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new Error(`tasks[${index}].${numField}: must be finite non-negative number`);
    }
  }
  return {
    id: String(rec.id),
    suiteId: String(rec.suiteId),
    packageId: String(rec.packageId),
    packageName: typeof rec.packageName === 'string' ? rec.packageName : String(rec.packageId),
    group: typeof rec.group === 'string' ? rec.group : String(rec.benchmark),
    benchmark: String(rec.benchmark),
    rawName: typeof rec.rawName === 'string' ? rec.rawName : String(rec.benchmark),
    variant: String(rec.variant),
    sourceFormat:
      rec.sourceFormat === 'logic-bench-report' ||
      rec.sourceFormat === 'vitest-json' ||
      rec.sourceFormat === 'node-script-stdout' ||
      rec.sourceFormat === 'sim-tick-stdout'
        ? rec.sourceFormat
        : 'vitest-json',
    p50Us: rec.p50Us as number,
    p95Us: rec.p95Us as number,
    meanUs: rec.meanUs as number,
    iqrLoUs: rec.iqrLoUs as number,
    iqrHiUs: rec.iqrHiUs as number,
    opsPerSec: nonNegFinite(rec.opsPerSec, 0),
    samplesCount: Math.max(1, Math.round(nonNegFinite(rec.samplesCount, 1))),
    parityOk: rec.parityOk !== false,
  };
}

/** Validates an untrusted `LogicLedgerReport` payload cleanly against schema & safety bounds. */
export function validateLogicLedger(raw: unknown): LogicLedgerReport {
  const root = assertPlainSafeRecord(raw, 'logicLedger');
  if (root.v !== LOGIC_LEDGER_VERSION) {
    throw new Error(`logicLedger.v: expected ${LOGIC_LEDGER_VERSION}, received ${String(root.v)}`);
  }
  if (!Array.isArray(root.tasks)) {
    throw new Error('logicLedger.tasks: expected array');
  }
  const tasks = root.tasks.map((item, i) => assertValidTaskItem(item, i));
  const subsystemsRaw = root.subsystems;
  const subsystems: Record<string, LogicSubsystemSummary> = {};
  if (subsystemsRaw !== undefined) {
    const subRec = assertPlainSafeRecord(subsystemsRaw, 'logicLedger.subsystems');
    for (const [pkgId, entryRaw] of Object.entries(subRec)) {
      if (FORBIDDEN_KEYS.has(pkgId)) throw new Error(`forbidden subsystem key "${pkgId}"`);
      const entry = assertPlainSafeRecord(entryRaw, `subsystems.${pkgId}`);
      const pureTsUs =
        entry.pureTsUs === null
          ? null
          : typeof entry.pureTsUs === 'number' &&
              Number.isFinite(entry.pureTsUs) &&
              entry.pureTsUs >= 0
            ? entry.pureTsUs
            : null;
      const wasmUs =
        entry.wasmUs === null
          ? null
          : typeof entry.wasmUs === 'number' && Number.isFinite(entry.wasmUs) && entry.wasmUs >= 0
            ? entry.wasmUs
            : null;
      const speedupX =
        pureTsUs !== null && wasmUs !== null && wasmUs > 0
          ? round3(pureTsUs / wasmUs)
          : entry.speedupX === null
            ? null
            : typeof entry.speedupX === 'number' && Number.isFinite(entry.speedupX)
              ? round3(entry.speedupX)
              : null;
      subsystems[pkgId] = {
        packageId: pkgId,
        benchmarkLabel:
          typeof entry.benchmarkLabel === 'string' && entry.benchmarkLabel.trim()
            ? entry.benchmarkLabel.trim()
            : 'package benchmark',
        pureTsUs,
        wasmUs,
        speedupX,
        p95Us:
          typeof entry.p95Us === 'number' && Number.isFinite(entry.p95Us) && entry.p95Us >= 0
            ? entry.p95Us
            : null,
        taskCount: Math.max(0, Math.round(nonNegFinite(entry.taskCount, 0))),
      };
    }
  }
  const comparisons = buildAbComparisons(tasks);
  const bottlenecks = buildRankedBottlenecks(tasks);
  return {
    v: LOGIC_LEDGER_VERSION,
    generatedAt:
      typeof root.generatedAt === 'string' ? root.generatedAt : new Date(0).toISOString(),
    commit: typeof root.commit === 'string' ? root.commit : 'unknown',
    filter: typeof root.filter === 'string' ? root.filter : null,
    variants: Array.isArray(root.variants) ? root.variants.map(String) : [],
    suites: Array.isArray(root.suites) ? (root.suites as LogicLedgerReport['suites']) : [],
    tasks,
    comparisons,
    bottlenecks,
    subsystems:
      Object.keys(subsystems).length > 0 ? subsystems : buildSubsystemSummaries(tasks, comparisons),
  };
}

/**
 * Compares a current logic ledger against a baseline ledger.
 * Flags regressions only when `deltaPct > maxRegressionPct` (default `5%`) AND IQRs are
 * non-overlapping (`!intervalsOverlap`), or whenever variant parity fails (`!cur.parityOk`).
 */
export function compareLogicReports(
  current: LogicLedgerReport,
  baseline: LogicLedgerReport,
  options: { readonly maxRegressionPct?: number; readonly minAbsUs?: number } = {},
): LogicBaselineCompareResult {
  const maxRegressionPct =
    typeof options.maxRegressionPct === 'number' &&
    Number.isFinite(options.maxRegressionPct) &&
    options.maxRegressionPct >= 0
      ? options.maxRegressionPct
      : DEFAULT_MAX_REGRESSION_PCT;
  const minAbsUs =
    typeof options.minAbsUs === 'number' &&
    Number.isFinite(options.minAbsUs) &&
    options.minAbsUs >= 0
      ? options.minAbsUs
      : 0;

  const baseById = new Map<string, LogicTaskResult>();
  const baseByKey = new Map<string, LogicTaskResult>();
  for (const b of baseline.tasks) {
    baseById.set(b.id, b);
    baseByKey.set(`${b.packageId}::${b.benchmark}::${b.variant}`, b);
  }

  const items: LogicRegressionItem[] = [];
  for (const cur of current.tasks) {
    const base =
      baseById.get(cur.id) ?? baseByKey.get(`${cur.packageId}::${cur.benchmark}::${cur.variant}`);
    if (!base) continue;

    const deltaPct = base.p50Us > 0 ? round3(((cur.p50Us - base.p50Us) / base.p50Us) * 100) : 0;
    const iqrOverlap = intervalsOverlap(base.iqrLoUs, base.iqrHiUs, cur.iqrLoUs, cur.iqrHiUs);
    const parityRegressed = !cur.parityOk && base.parityOk;
    const timingRegressed =
      base.p50Us > 0 &&
      cur.p50Us - base.p50Us > minAbsUs &&
      deltaPct > maxRegressionPct &&
      !iqrOverlap;
    const regressed = parityRegressed || timingRegressed;
    const improved =
      !regressed &&
      base.p50Us > 0 &&
      base.p50Us - cur.p50Us > minAbsUs &&
      deltaPct < -maxRegressionPct &&
      !iqrOverlap;

    const status = parityRegressed
      ? 'parity-fail'
      : timingRegressed
        ? 'regression'
        : improved
          ? 'improved'
          : iqrOverlap && Math.abs(deltaPct) > maxRegressionPct
            ? 'overlap-noise'
            : 'unchanged';

    items.push({
      taskId: cur.id,
      packageId: cur.packageId,
      benchmark: cur.benchmark,
      variant: cur.variant,
      baselineP50Us: base.p50Us,
      currentP50Us: cur.p50Us,
      baselineIqrLoUs: base.iqrLoUs,
      baselineIqrHiUs: base.iqrHiUs,
      currentIqrLoUs: cur.iqrLoUs,
      currentIqrHiUs: cur.iqrHiUs,
      deltaPct,
      iqrOverlap,
      parityRegressed,
      regressed,
      status,
    });
  }

  const regressions = items.filter((item) => item.status === 'regression');
  const parityRegressions = items.filter((item) => item.status === 'parity-fail');
  const improvements = items.filter((item) => item.status === 'improved');
  const overlapNoise = items.filter((item) => item.status === 'overlap-noise');

  return {
    ok: regressions.length === 0 && parityRegressions.length === 0,
    maxRegressionPct,
    minAbsUs,
    comparedCount: items.length,
    regressions,
    improvements,
    overlapNoise,
    parityRegressions,
    items,
  };
}
