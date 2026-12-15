import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateLogicLedger } from '../logic/compare.ts';
import type { LogicLedgerReport, LogicSubsystemSummary } from '../logic/types.ts';

/** Default repository path checked when `public-export` looks for measured logic benchmarks. */
const DEFAULT_LOGIC_LEDGER_REL_PATH = 'docs/perf/logic-ledger.json';

export interface MeasuredSubsystemMetrics {
  readonly benchmarkLabel: string;
  readonly pureTsUs: number | null;
  readonly wasmUs: number | null;
}

const SCALAR_BENCH_RE = /\bscalar\b/i;

/**
 * Extracts validated per-subsystem steady-state timings from a normalized `LogicLedgerReport`
 * payload (`v: 1`), rejecting forbidden prototype keys or non-finite values.
 */
function extractMeasuredSubsystemsFromLogicLedger(
  raw: unknown,
): ReadonlyMap<string, MeasuredSubsystemMetrics> {
  const report: LogicLedgerReport = validateLogicLedger(raw);
  const out = new Map<string, MeasuredSubsystemMetrics>();
  for (const [pkgId, entry] of Object.entries(report.subsystems) as Array<
    [string, LogicSubsystemSummary]
  >) {
    // If an older ledger captured an unbatched `scalar` loop as a pure-TS package summary,
    // prefer the representative non-scalar batched/tile task from `report.tasks` (#6304).
    if (entry.wasmUs === null && SCALAR_BENCH_RE.test(entry.benchmarkLabel)) {
      const replacement = report.tasks
        .filter(
          (t) =>
            t.packageId === pkgId &&
            (t.variant === 'pure-ts' || t.variant === 'ts') &&
            !SCALAR_BENCH_RE.test(t.benchmark),
        )
        .sort((a, b) => b.p50Us - a.p50Us)[0];
      if (replacement) {
        out.set(pkgId, {
          benchmarkLabel: replacement.benchmark,
          pureTsUs: replacement.p50Us,
          wasmUs: null,
        });
        continue;
      }
    }
    out.set(pkgId, {
      benchmarkLabel: entry.benchmarkLabel,
      pureTsUs: entry.pureTsUs,
      wasmUs: entry.wasmUs,
    });
  }
  return out;
}

/**
 * Loads measured subsystem metrics from `logicLedgerPath` if present (or returns `null` when
 * absent so `public-export` falls back cleanly to static `SUBSYSTEM_CATALOG` baselines).
 * Throws if an existing file is malformed or fails schema validation.
 */
export function loadMeasuredSubsystems(options: {
  readonly repoRoot: string;
  readonly logicLedgerPath?: string;
  readonly logicLedger?: unknown;
}): ReadonlyMap<string, MeasuredSubsystemMetrics> | null {
  if (options.logicLedger !== undefined) {
    return options.logicLedger === null
      ? null
      : extractMeasuredSubsystemsFromLogicLedger(options.logicLedger);
  }

  const targetPath =
    options.logicLedgerPath !== undefined
      ? options.logicLedgerPath
      : join(options.repoRoot, DEFAULT_LOGIC_LEDGER_REL_PATH);

  if (!existsSync(targetPath)) {
    return null;
  }

  const parsed = JSON.parse(readFileSync(targetPath, 'utf8')) as unknown;
  return extractMeasuredSubsystemsFromLogicLedger(parsed);
}
