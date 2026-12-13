import type {
  DiscoveredLogicSuite,
  LogicBaselineCompareResult,
  LogicLedgerReport,
  LogicTaskResult,
  LogicVariantComparison,
} from './types.ts';

function pad(text: string, width: number, right = false): string {
  const truncated = text.length > width ? `${text.slice(0, Math.max(1, width - 1))}…` : text;
  return right ? truncated.padStart(width) : truncated.padEnd(width);
}

function formatUs(us: number): string {
  if (us >= 1000) return `${(us / 1000).toFixed(2)} ms`;
  if (us >= 1) return `${us.toFixed(2)} us`;
  return `${(us * 1000).toFixed(1)} ns`;
}

function formatOps(ops: number): string {
  if (ops >= 1_000_000) return `${(ops / 1_000_000).toFixed(1)}M/s`;
  if (ops >= 1_000) return `${(ops / 1_000).toFixed(1)}k/s`;
  return `${ops.toFixed(0)}/s`;
}

/** Formats discovered suites for `--list` dry inspection. */
export function formatSuiteDiscoveryList(suites: readonly DiscoveredLogicSuite[]): string {
  const pkgs = new Set(suites.map((s) => s.packageId));
  const lines = [`Discovered ${suites.length} logic bench suites across ${pkgs.size} packages:`];
  for (const s of suites) {
    lines.push(
      `  ${pad(s.packageId, 24)} ${pad(s.runnerKind, 14)} ${s.suiteId}${s.needsVmModules ? ' [vm-modules]' : ''}`,
    );
  }
  return lines.join('\n');
}

/** Formats the ranked bottleneck scoreboard (slowest kernels first). */
function formatBottleneckScoreboard(bottlenecks: readonly LogicTaskResult[], limit = 25): string {
  const rows = bottlenecks.slice(0, Math.max(1, limit));
  const lines = [
    `Ranked Bottleneck Scoreboard (top ${rows.length} of ${bottlenecks.length} tasks by p50 latency):`,
    `  ${pad('Package', 20)} ${pad('Benchmark', 36)} ${pad('Variant', 14)} ${pad('p50', 11, true)} ${pad('p95', 11, true)} ${pad('IQR', 19, true)} ${pad('Rate', 10, true)}`,
    `  ${'-'.repeat(20)} ${'-'.repeat(36)} ${'-'.repeat(14)} ${'-'.repeat(11)} ${'-'.repeat(11)} ${'-'.repeat(19)} ${'-'.repeat(10)}`,
  ];
  for (const t of rows) {
    const iqr = `[${t.iqrLoUs.toFixed(1)},${t.iqrHiUs.toFixed(1)}]`;
    lines.push(
      `  ${pad(t.packageId, 20)} ${pad(t.benchmark, 36)} ${pad(t.variant, 14)} ${pad(formatUs(t.p50Us), 11, true)} ${pad(formatUs(t.p95Us), 11, true)} ${pad(iqr, 19, true)} ${pad(formatOps(t.opsPerSec), 10, true)}`,
    );
  }
  return lines.join('\n');
}

/** Formats A/B variant comparison rows (`pure-ts` vs `wasm` / `algo-ts`). */
function formatAbComparisonTable(comparisons: readonly LogicVariantComparison[]): string {
  if (comparisons.length === 0) {
    return 'A/B Variant Comparison: (no paired multi-variant benchmarks found)';
  }
  const lines = [
    `A/B Variant Comparison (${comparisons.length} pairs):`,
    `  ${pad('Package', 20)} ${pad('Benchmark', 32)} ${pad('Pair', 20)} ${pad('Base', 10, true)} ${pad('Cand', 10, true)} ${pad('Speedup', 8, true)} ${pad('Overlap', 8)} ${pad('Verdict', 12)}`,
    `  ${'-'.repeat(20)} ${'-'.repeat(32)} ${'-'.repeat(20)} ${'-'.repeat(10)} ${'-'.repeat(10)} ${'-'.repeat(8)} ${'-'.repeat(8)} ${'-'.repeat(12)}`,
  ];
  for (const c of comparisons) {
    const pair = `${c.baselineVariant}->${c.candidateVariant}`;
    lines.push(
      `  ${pad(c.packageId, 20)} ${pad(c.benchmark, 32)} ${pad(pair, 20)} ${pad(formatUs(c.baselineP50Us), 10, true)} ${pad(formatUs(c.candidateP50Us), 10, true)} ${pad(`${c.speedupX.toFixed(2)}x`, 8, true)} ${pad(c.iqrOverlap ? 'yes' : 'no', 8)} ${pad(c.verdict, 12)}`,
    );
  }
  return lines.join('\n');
}

/** Formats `--compare` baseline diff & regression gate summary. */
function formatBaselineCompareSummary(diff: LogicBaselineCompareResult): string {
  const header = `Baseline Comparison (${diff.comparedCount} matched, threshold >${diff.maxRegressionPct}% non-overlapping IQR): regressions=${diff.regressions.length} parityFails=${diff.parityRegressions.length} overlapNoise=${diff.overlapNoise.length} improved=${diff.improvements.length}`;
  const interesting = diff.items.filter((i) => i.status !== 'unchanged');
  if (interesting.length === 0) return `${header}\n  All matched tasks within baseline tolerance.`;

  const lines = [
    header,
    `  ${pad('Status', 13)} ${pad('Package', 20)} ${pad('Benchmark', 30)} ${pad('Variant', 12)} ${pad('Base', 10, true)} ${pad('Cur', 10, true)} ${pad('Delta', 9, true)} ${pad('IQR-Ov', 6)}`,
  ];
  for (const item of interesting) {
    const sign = item.deltaPct > 0 ? '+' : '';
    lines.push(
      `  ${pad(item.status.toUpperCase(), 13)} ${pad(item.packageId, 20)} ${pad(item.benchmark, 30)} ${pad(item.variant, 12)} ${pad(formatUs(item.baselineP50Us), 10, true)} ${pad(formatUs(item.currentP50Us), 10, true)} ${pad(`${sign}${item.deltaPct.toFixed(1)}%`, 9, true)} ${pad(item.iqrOverlap ? 'yes' : 'no', 6)}`,
    );
  }
  return lines.join('\n');
}

/** Formats full console output for a `bench:logic` run. */
export function formatLogicRunSummary(
  report: LogicLedgerReport,
  options: { readonly top?: number; readonly compareDiff?: LogicBaselineCompareResult } = {},
): string {
  const okSuites = report.suites.filter((s) => s.ok).length;
  const lines = [
    `[bench:logic] commit=${report.commit} suites=${okSuites}/${report.suites.length} passed tasks=${report.tasks.length} pairs=${report.comparisons.length}`,
  ];
  for (const s of report.suites) {
    if (!s.ok || s.parityFailures > 0) {
      lines.push(
        `  FAIL ${s.suiteId} (${s.packageName}): parityFailures=${s.parityFailures}${s.error ? ` — ${s.error}` : ''}`,
      );
    }
  }
  if (report.tasks.length > 0) {
    lines.push('', formatBottleneckScoreboard(report.bottlenecks, options.top ?? 25));
  }
  if (report.comparisons.length > 0) {
    lines.push('', formatAbComparisonTable(report.comparisons));
  }
  if (options.compareDiff) {
    lines.push('', formatBaselineCompareSummary(options.compareDiff));
  }
  return lines.join('\n');
}
