import type {
  AdapterInfo,
  BenchRunReport,
  CompareResult,
  HistSummary,
  MetricDelta,
  SceneReport,
} from './types.ts';

const SOFTWARE_ADAPTER_RE =
  /swiftshader|llvmpipe|lavapipe|microsoft basic render|software|subzero|cpu/i;

/** Minimum absolute regression (ms) before flagging, to avoid sub-millisecond jitter noise. */
export const MIN_REGRESSION_ABS_MS = 0.2;

/** True when the reported GPU adapter is a software/CPU rasteriser or unknown. */
export function isSoftwareAdapter(adapter: AdapterInfo): boolean {
  if (!adapter || typeof adapter !== 'object') return true;
  const text =
    `${adapter.vendor ?? ''} ${adapter.architecture ?? ''} ${adapter.description ?? ''} ${adapter.device ?? ''}`.trim();
  if (!text || text === 'unknown') return true;
  return SOFTWARE_ADAPTER_RE.test(text);
}

/** Human-readable single-line adapter label. */
export function formatAdapter(adapter: AdapterInfo): string {
  if (!adapter || typeof adapter !== 'object') return 'unknown';
  const parts = [adapter.description || adapter.device, adapter.vendor, adapter.architecture]
    .map((s) => (typeof s === 'string' ? s.trim() : ''))
    .filter(Boolean);
  const unique = [...new Set(parts)];
  return unique.length > 0 ? unique.join(' · ') : 'unknown';
}

const MAX_FINITE_PCT_DELTA = 1e9;

function pctDelta(current: number, baseline: number): number {
  if (baseline <= 0) return current > 0 ? 100 : 0;
  const pct = ((current - baseline) / baseline) * 100;
  if (!Number.isFinite(pct)) {
    return current >= baseline ? MAX_FINITE_PCT_DELTA : -MAX_FINITE_PCT_DELTA;
  }
  const scaled = pct * 10;
  if (!Number.isFinite(scaled)) {
    return Math.sign(pct) * MAX_FINITE_PCT_DELTA;
  }
  return Math.round(scaled) / 10;
}

/**
 * Compares `current` against `baseline` per scene, per thread, and per pass.
 * Software-rendered `gpu.*` metrics are marked `skippedSoftwareGpu` and never
 * flagged as performance regressions (decision `2026-12-08-rr4-real-gpu-checks`).
 */
export function compareReports(
  current: BenchRunReport,
  baseline: BenchRunReport,
  baselineLabel: string,
  thresholdPct = 10,
): CompareResult {
  const safeThresholdPct = Number.isFinite(thresholdPct) && thresholdPct >= 0 ? thresholdPct : 10;
  const baseByScene = new Map<string, SceneReport>();
  const baseScenes = Array.isArray(baseline?.scenes) ? baseline.scenes : [];
  for (const s of baseScenes) {
    if (s && typeof s === 'object' && typeof s.scene === 'string') baseByScene.set(s.scene, s);
  }

  const deltas: MetricDelta[] = [];
  const curScenes = Array.isArray(current?.scenes) ? current.scenes : [];
  for (const cur of curScenes) {
    if (!cur || typeof cur !== 'object' || typeof cur.scene !== 'string') continue;
    const base = baseByScene.get(cur.scene);
    if (!base) continue;

    const curThreads = cur.threads && typeof cur.threads === 'object' ? cur.threads : {};
    const curPasses = cur.passes && typeof cur.passes === 'object' ? cur.passes : {};
    const baseThreads = base.threads && typeof base.threads === 'object' ? base.threads : {};
    const basePasses = base.passes && typeof base.passes === 'object' ? base.passes : {};
    const groups: Array<
      ['thread' | 'pass', Record<string, HistSummary>, Record<string, HistSummary>]
    > = [
      ['thread', curThreads, baseThreads],
      ['pass', curPasses, basePasses],
    ];

    const seenMetrics = new Set<string>();
    const curIsSw = cur.isSoftwareAdapter || (cur.adapter ? isSoftwareAdapter(cur.adapter) : false);
    const baseIsSw =
      base.isSoftwareAdapter || (base.adapter ? isSoftwareAdapter(base.adapter) : false);
    for (const [group, curMap, baseMap] of groups) {
      const altBaseMap = group === 'thread' ? basePasses : baseThreads;
      for (const metric of Object.keys(curMap).sort()) {
        if (seenMetrics.has(metric)) continue;
        const c = Object.hasOwn(curMap, metric) ? curMap[metric] : undefined;
        const b = Object.hasOwn(baseMap, metric)
          ? baseMap[metric]
          : Object.hasOwn(altBaseMap, metric)
            ? altBaseMap[metric]
            : undefined;
        if (
          !c ||
          !b ||
          !Number.isFinite(c.count) ||
          c.count <= 0 ||
          !Number.isFinite(b.count) ||
          b.count <= 0 ||
          !Number.isFinite(c.p50) ||
          !Number.isFinite(c.p95) ||
          !Number.isFinite(b.p50) ||
          !Number.isFinite(b.p95)
        ) {
          continue;
        }
        seenMetrics.add(metric);
        const isGpuMetric = metric.startsWith('gpu.');
        const skippedSoftwareGpu = isGpuMetric && (curIsSw || baseIsSw);
        const deltaP50Pct = pctDelta(c.p50, b.p50);
        const deltaP95Pct = pctDelta(c.p95, b.p95);
        const absP50 = c.p50 - b.p50;
        const absP95 = c.p95 - b.p95;
        const regressed =
          !skippedSoftwareGpu &&
          ((deltaP50Pct > safeThresholdPct && absP50 >= MIN_REGRESSION_ABS_MS) ||
            (deltaP95Pct > safeThresholdPct && absP95 >= MIN_REGRESSION_ABS_MS));

        deltas.push({
          scene: cur.scene,
          group,
          metric,
          baselineP50: b.p50,
          currentP50: c.p50,
          baselineP95: b.p95,
          currentP95: c.p95,
          deltaP50Pct,
          deltaP95Pct,
          regressed,
          skippedSoftwareGpu,
        });
      }
    }
  }

  return {
    baselineLabel,
    thresholdPct: safeThresholdPct,
    deltas,
    regressions: deltas.filter((d) => d.regressed),
  };
}

function fmtMs(n: number): string {
  return typeof n === 'number' && Number.isFinite(n) ? n.toFixed(2) : '—';
}

function fmtDelta(pct: number): string {
  if (typeof pct !== 'number' || !Number.isFinite(pct)) return '—';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

/** Formats a benchmark run (and optional comparison) as a readable terminal report. */
export function formatTable(report: BenchRunReport, compare?: CompareResult): string {
  const lines: string[] = [];
  lines.push(
    `Arcward Bench (${report.gitSha} · ${report.branch} · ${report.gpuMode} · Chrome ${report.chromeVersion})`,
  );
  const deltaByKey = new Map<string, MetricDelta>();
  if (compare) {
    for (const d of compare.deltas) deltaByKey.set(`${d.scene}:${d.metric}`, d);
  }

  for (const s of Array.isArray(report?.scenes) ? report.scenes : []) {
    if (!s || typeof s !== 'object') continue;
    lines.push('');
    const swNote = s.isSoftwareAdapter ? ' [software GPU — GPU timings omitted]' : '';
    const ff =
      s.firstFrameMs !== null && Number.isFinite(s.firstFrameMs)
        ? `first-frame ${s.firstFrameMs.toFixed(0)} ms`
        : 'no first-frame';
    lines.push(
      `Scene: ${s.scene} (${s.quality}, ${s.durationS}s, ${ff}, adapter: ${formatAdapter(s.adapter)}${swNote})`,
    );

    const rows: Array<[string, string, HistSummary]> = [];
    for (const [m, h] of Object.entries(s.threads ?? {})) rows.push(['thread', m, h]);
    for (const [m, h] of Object.entries(s.passes ?? {})) {
      if (m.startsWith('gpu.') && s.isSoftwareAdapter) continue;
      rows.push(['pass', m, h]);
    }

    if (rows.length === 0) {
      lines.push('  (no histograms collected)');
    } else {
      const header = compare
        ? '  group   metric              n      p50     p95     p99     max   vs base'
        : '  group   metric              n      p50     p95     p99     max';
      lines.push(header);
      for (const [group, metric, h] of rows) {
        const baseRow = `  ${group.padEnd(7)} ${metric.padEnd(18)} ${String(h.count).padStart(5)}  ${fmtMs(h.p50).padStart(6)}  ${fmtMs(h.p95).padStart(6)}  ${fmtMs(h.p99).padStart(6)}  ${fmtMs(h.max).padStart(6)}`;
        const d = deltaByKey.get(`${s.scene}:${metric}`);
        if (compare && d) {
          const mark = d.regressed ? ' REGRESSION' : '';
          lines.push(
            `${baseRow}  p50 ${fmtDelta(d.deltaP50Pct)}, p95 ${fmtDelta(d.deltaP95Pct)}${mark}`,
          );
        } else {
          lines.push(baseRow);
        }
      }
    }

    if (s.errors.length > 0) {
      lines.push(`  errors (${s.errors.length}): ${s.errors.slice(0, 3).join(' | ')}`);
    }
  }

  if (compare) {
    lines.push('');
    if (compare.regressions.length > 0) {
      lines.push(
        `REGRESSIONS > ${compare.thresholdPct}% vs ${compare.baselineLabel}: ${compare.regressions.length}`,
      );
      for (const r of compare.regressions) {
        lines.push(
          `  - ${r.scene} ${r.metric}: p50 ${fmtMs(r.baselineP50)} -> ${fmtMs(r.currentP50)} ms (${fmtDelta(r.deltaP50Pct)}), p95 ${fmtMs(r.baselineP95)} -> ${fmtMs(r.currentP95)} ms (${fmtDelta(r.deltaP95Pct)})`,
        );
      }
    } else {
      lines.push(
        `No regressions > ${compare.thresholdPct}% vs ${compare.baselineLabel} (${compare.deltas.length} metrics compared).`,
      );
    }
  }

  return lines.join('\n');
}

/** Formats a GitHub-flavored markdown summary (used by nightly regression issues). */
export function formatMarkdownSummary(report: BenchRunReport, compare?: CompareResult): string {
  const lines: string[] = [];
  lines.push(`## Benchmark summary (\`${report.gitSha}\`, ${report.timestamp})`);
  lines.push('');
  lines.push(
    `- **Platform:** \`${report.platform}\` · **Chrome:** \`${report.chromeVersion}\` · **Mode:** \`${report.gpuMode}\``,
  );
  if (compare) {
    lines.push(
      `- **Baseline:** \`${compare.baselineLabel}\` · **Threshold:** >${compare.thresholdPct}% · **Regressions:** ${compare.regressions.length}`,
    );
  }
  lines.push('');
  lines.push('| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Delta |');
  lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');

  const deltaByKey = new Map<string, MetricDelta>();
  if (compare) {
    for (const d of compare.deltas) deltaByKey.set(`${d.scene}:${d.metric}`, d);
  }

  for (const s of report.scenes) {
    const entries: Array<[string, string, HistSummary]> = [
      ...Object.entries(s.threads).map(([m, h]): [string, string, HistSummary] => ['thread', m, h]),
      ...Object.entries(s.passes)
        .filter(([m]) => !(m.startsWith('gpu.') && s.isSoftwareAdapter))
        .map(([m, h]): [string, string, HistSummary] => ['pass', m, h]),
    ];
    for (const [group, metric, h] of entries) {
      const d = deltaByKey.get(`${s.scene}:${metric}`);
      const deltaText = d
        ? `${fmtDelta(d.deltaP50Pct)} / ${fmtDelta(d.deltaP95Pct)}${d.regressed ? ' **REGRESSION**' : ''}`
        : '—';
      lines.push(
        `| \`${s.scene}\` | ${group} | \`${metric}\` | ${h.count} | ${fmtMs(h.p50)} | ${fmtMs(h.p95)} | ${fmtMs(h.p99)} | ${fmtMs(h.max)} | ${deltaText} |`,
      );
    }
  }

  return lines.join('\n');
}

export interface GpuCheckArtifact {
  kind: 'screenshot' | 'capture';
  name: string;
  relativePath: string;
  caption?: string;
}

/** Formats `docs/log/gpu/<YYYY-MM-DD>-<task-id>.md` for `pnpm bench --gpu-check <task-id>`. */
export function formatGpuCheckMarkdown(opts: {
  taskId: string;
  date: string;
  gitSha: string;
  platform: string;
  chromeVersion: string;
  adapter: AdapterInfo;
  timestamps: boolean;
  needsGpuChecklist: string;
  scenes: readonly SceneReport[];
  artifacts: readonly GpuCheckArtifact[];
  budgetsMs?: Readonly<Record<string, number>>;
  summaryFile?: string;
  comparison?: CompareResult;
}): string {
  const lines: string[] = [];
  lines.push(`# ${opts.date}: real GPU check — \`${opts.taskId}\``);
  lines.push('');
  lines.push(`- **Commit:** \`${opts.gitSha}\``);
  lines.push(`- **Adapter:** ${formatAdapter(opts.adapter)}`);
  lines.push(`- **GPU timestamp queries:** ${opts.timestamps ? 'supported' : 'not supported'}`);
  lines.push(`- **Platform:** \`${opts.platform}\` · **Chrome:** \`${opts.chromeVersion}\``);
  if (opts.summaryFile) {
    lines.push(`- **JSON summary:** \`${opts.summaryFile}\``);
  }
  if (opts.comparison) {
    lines.push(
      `- **Baseline:** \`${opts.comparison.baselineLabel}\` · **Threshold:** >${opts.comparison.thresholdPct}% · **Regressions:** ${opts.comparison.regressions.length}`,
    );
  }
  lines.push('');
  lines.push('## Task checklist ("Needs a real GPU")');
  lines.push('');
  lines.push(opts.needsGpuChecklist);
  lines.push('');

  const deltaByKey = new Map<string, MetricDelta>();
  if (opts.comparison) {
    for (const d of opts.comparison.deltas) deltaByKey.set(`${d.scene}:${d.metric}`, d);
  }

  if (opts.scenes.length > 0) {
    lines.push('## Frame-time and per-pass GPU histograms');
    lines.push('');
    lines.push(
      opts.comparison
        ? '| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget | Delta (p50 / p95) |'
        : '| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget |',
    );
    lines.push(
      opts.comparison
        ? '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |'
        : '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
    );
    for (const s of opts.scenes) {
      const entries: Array<[string, string, HistSummary]> = [
        ...Object.entries(s.threads).map(([m, h]): [string, string, HistSummary] => [
          'thread',
          m,
          h,
        ]),
        ...Object.entries(s.passes).map(([m, h]): [string, string, HistSummary] => ['pass', m, h]),
      ];
      for (const [group, metric, h] of entries) {
        const budget = opts.budgetsMs?.[metric];
        const overBudget = budget !== undefined && h.p95 > budget;
        const budgetStr =
          budget !== undefined ? `${budget} ms (${overBudget ? 'OVER' : 'PASS'})` : '—';
        const baseCols = `| \`${s.scene}\` | ${group} | \`${metric}\` | ${h.count} | ${fmtMs(h.p50)} | ${fmtMs(h.p95)} | ${fmtMs(h.p99)} | ${fmtMs(h.max)} | ${budgetStr} |`;
        if (opts.comparison) {
          const d = deltaByKey.get(`${s.scene}:${metric}`);
          let deltaStr = '—';
          if (d) {
            if (d.skippedSoftwareGpu) {
              deltaStr = 'skipped (software baseline)';
            } else {
              const flags: string[] = [];
              if (overBudget) flags.push('OVER');
              if (d.regressed) flags.push('**REGRESSION**');
              else if (!overBudget) flags.push('PASS');
              deltaStr = `${fmtDelta(d.deltaP50Pct)} / ${fmtDelta(d.deltaP95Pct)} ${flags.join(' ')}`;
            }
          }
          lines.push(`${baseCols} ${deltaStr} |`);
        } else {
          lines.push(baseCols);
        }
      }
    }
    if (opts.comparison && opts.comparison.regressions.length > 0) {
      lines.push('');
      lines.push(
        `> Regressions > ${opts.comparison.thresholdPct}% vs \`${opts.comparison.baselineLabel}\` (flagged even when under budget): ${opts.comparison.regressions.map((r) => `\`${r.scene}:${r.metric}\` (${fmtDelta(r.deltaP95Pct)} p95)`).join(', ')}.`,
      );
    }
    lines.push('');
  }

  const shots = opts.artifacts.filter((a) => a.kind === 'screenshot');
  if (shots.length > 0) {
    lines.push('## Full-resolution screenshots');
    lines.push('');
    for (const shot of shots) {
      const label = shot.caption ? `${shot.name} — ${shot.caption}` : shot.name;
      lines.push(`### ${label}`);
      lines.push('');
      lines.push(`![${shot.name}](${shot.relativePath})`);
      lines.push('');
    }
  }

  const captures = opts.artifacts.filter((a) => a.kind === 'capture');
  if (captures.length > 0) {
    lines.push('## Captures');
    lines.push('');
    for (const cap of captures) {
      const note = cap.caption ? ` — ${cap.caption}` : '';
      lines.push(`- [${cap.name}](${cap.relativePath})${note}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}
