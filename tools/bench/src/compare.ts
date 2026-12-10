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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownHist(map: unknown, key: string): HistSummary | undefined {
  if (!isRecord(map) || !Object.hasOwn(map, key)) return undefined;
  const val = map[key];
  return isRecord(val) ? (val as unknown as HistSummary) : undefined;
}

function histEntries(map: unknown): Array<[string, HistSummary]> {
  if (!isRecord(map)) return [];
  const out: Array<[string, HistSummary]> = [];
  for (const [k, v] of Object.entries(map)) {
    if (isRecord(v)) out.push([k, v as unknown as HistSummary]);
  }
  return out;
}

/** True when the reported GPU adapter is a software/CPU rasteriser or unknown. */
export function isSoftwareAdapter(adapter: AdapterInfo): boolean {
  if (!adapter || typeof adapter !== 'object') return true;
  const vendor = typeof adapter.vendor === 'string' ? adapter.vendor : '';
  const arch = typeof adapter.architecture === 'string' ? adapter.architecture : '';
  const desc = typeof adapter.description === 'string' ? adapter.description : '';
  const device = typeof adapter.device === 'string' ? adapter.device : '';
  const text = `${vendor} ${arch} ${desc} ${device}`.trim();
  if (!text || text === 'unknown') return true;
  return SOFTWARE_ADAPTER_RE.test(text);
}

/** Human-readable single-line adapter label. */
export function formatAdapter(adapter: AdapterInfo): string {
  if (!adapter || typeof adapter !== 'object') return 'unknown';
  const primary =
    (typeof adapter.description === 'string' && adapter.description.trim()) ||
    (typeof adapter.device === 'string' && adapter.device.trim()) ||
    '';
  const parts = [primary, adapter.vendor, adapter.architecture]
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
  const safeBaselineLabel = typeof baselineLabel === 'string' ? baselineLabel : '';
  const baseScenes = Array.isArray(baseline?.scenes) ? baseline.scenes : [];
  const curScenes = Array.isArray(current?.scenes) ? current.scenes : [];
  const baseByScene = new Map<string, SceneReport>();
  for (const s of baseScenes) {
    if (s && typeof s.scene === 'string') baseByScene.set(s.scene, s);
  }

  const deltas: MetricDelta[] = [];
  for (const cur of curScenes) {
    if (!cur || typeof cur.scene !== 'string') continue;
    const base = baseByScene.get(cur.scene);
    if (!base) continue;

    const groups: Array<['thread' | 'pass', unknown, unknown]> = [
      ['thread', cur.threads, base.threads],
      ['pass', cur.passes, base.passes],
    ];

    const seenMetrics = new Set<string>();
    const curIsSw = cur.isSoftwareAdapter || (cur.adapter ? isSoftwareAdapter(cur.adapter) : false);
    const baseIsSw =
      base.isSoftwareAdapter || (base.adapter ? isSoftwareAdapter(base.adapter) : false);
    for (const [group, curMap, baseMap] of groups) {
      if (!isRecord(curMap)) continue;
      const altBaseMap = group === 'thread' ? base.passes : base.threads;
      for (const metric of Object.keys(curMap).sort()) {
        if (seenMetrics.has(metric)) continue;
        const c = ownHist(curMap, metric);
        const b = ownHist(baseMap, metric) ?? ownHist(altBaseMap, metric);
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
    baselineLabel: safeBaselineLabel,
    thresholdPct: safeThresholdPct,
    deltas,
    regressions: deltas.filter((d) => d.regressed),
  };
}

function fmtMs(n: number): string {
  return Number.isFinite(n) ? n.toFixed(2) : 'n/a';
}

function fmtDelta(pct: number): string {
  if (!Number.isFinite(pct)) return 'n/a';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

/** Formats a benchmark run (and optional comparison) as a readable terminal report. */
export function formatTable(report: BenchRunReport, compare?: CompareResult): string {
  const lines: string[] = [];
  const gitSha = report?.gitSha ?? 'unknown';
  const branch = report?.branch ?? 'unknown';
  const gpuMode = report?.gpuMode ?? 'unknown';
  const chromeVersion = report?.chromeVersion ?? 'unknown';
  lines.push(`Arcward Bench (${gitSha} · ${branch} · ${gpuMode} · Chrome ${chromeVersion})`);
  const deltaByKey = new Map<string, MetricDelta>();
  const compareDeltas = Array.isArray(compare?.deltas) ? compare.deltas : [];
  if (compare) {
    for (const d of compareDeltas) {
      if (d) deltaByKey.set(`${d.scene}:${d.metric}`, d);
    }
  }

  const reportScenes = Array.isArray(report?.scenes) ? report.scenes : [];
  for (const s of reportScenes) {
    if (!s || typeof s !== 'object') continue;
    lines.push('');
    const swNote = s.isSoftwareAdapter ? ' [software GPU — GPU timings omitted]' : '';
    const ff =
      typeof s.firstFrameMs === 'number' && Number.isFinite(s.firstFrameMs)
        ? `first-frame ${s.firstFrameMs.toFixed(0)} ms`
        : 'no first-frame';
    lines.push(
      `Scene: ${s.scene ?? 'unknown'} (${s.quality ?? 'unknown'}, ${Number.isFinite(s.durationS) ? s.durationS : 0}s, ${ff}, adapter: ${formatAdapter(s.adapter)}${swNote})`,
    );

    const rows: Array<[string, string, HistSummary]> = [];
    for (const [m, h] of histEntries(s.threads)) rows.push(['thread', m, h]);
    for (const [m, h] of histEntries(s.passes)) {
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
        const countStr = Number.isFinite(h.count) ? String(h.count) : '0';
        const baseRow = `  ${group.padEnd(7)} ${metric.padEnd(18)} ${countStr.padStart(5)}  ${fmtMs(h.p50).padStart(6)}  ${fmtMs(h.p95).padStart(6)}  ${fmtMs(h.p99).padStart(6)}  ${fmtMs(h.max).padStart(6)}`;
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

    const errors = Array.isArray(s.errors) ? s.errors : [];
    const detailParts: string[] = [];
    const interval = ownHist(s.threads, 'render.interval');
    if (interval) {
      detailParts.push(`render.interval p50/p95: ${fmtMs(interval.p50)}/${fmtMs(interval.p95)} ms`);
    }
    if (!s.isSoftwareAdapter) {
      let gpuP50 = typeof s.gpuSumP50Ms === 'number' ? s.gpuSumP50Ms : 0;
      let gpuP95 = typeof s.gpuSumP95Ms === 'number' ? s.gpuSumP95Ms : 0;
      let hasGpuSum = typeof s.gpuSumP50Ms === 'number';
      if (!hasGpuSum) {
        for (const [metric, hist] of histEntries(s.passes)) {
          if (!metric.startsWith('gpu.')) continue;
          hasGpuSum = true;
          gpuP50 += hist.p50;
          gpuP95 += hist.p95;
        }
      }
      if (hasGpuSum) {
        detailParts.push(`gpu.* sum p50/p95: ${fmtMs(gpuP50)}/${fmtMs(gpuP95)} ms`);
      }
    }
    if (s.renderSize) {
      const rs = s.renderSize;
      const settled = `${rs.settledInternalWidth}x${rs.settledInternalHeight}`;
      const initial = `${rs.initialInternalWidth}x${rs.initialInternalHeight}`;
      const resText = initial !== settled ? `${initial} -> ${settled}` : settled;
      detailParts.push(
        `internal: ${resText} (out ${rs.outputWidth}x${rs.outputHeight}, cap=${rs.capPixels ? 'on' : 'off'})`,
      );
    }
    if (detailParts.length > 0) {
      lines.push(`  ${detailParts.join(' · ')}`);
    }
    if (errors.length > 0) {
      lines.push(`  errors (${errors.length}): ${errors.slice(0, 3).join(' | ')}`);
    }
  }

  if (compare) {
    const regressions = Array.isArray(compare.regressions) ? compare.regressions : [];
    lines.push('');
    if (regressions.length > 0) {
      lines.push(
        `REGRESSIONS > ${compare.thresholdPct}% vs ${compare.baselineLabel}: ${regressions.length}`,
      );
      for (const r of regressions) {
        if (!r) continue;
        lines.push(
          `  - ${r.scene} ${r.metric}: p50 ${fmtMs(r.baselineP50)} -> ${fmtMs(r.currentP50)} ms (${fmtDelta(r.deltaP50Pct)}), p95 ${fmtMs(r.baselineP95)} -> ${fmtMs(r.currentP95)} ms (${fmtDelta(r.deltaP95Pct)})`,
        );
      }
    } else {
      lines.push(
        `No regressions > ${compare.thresholdPct}% vs ${compare.baselineLabel} (${compareDeltas.length} metrics compared).`,
      );
    }
  }

  return lines.join('\n');
}

/** Formats a GitHub-flavored markdown summary (used by nightly regression issues). */
export function formatMarkdownSummary(report: BenchRunReport, compare?: CompareResult): string {
  const lines: string[] = [];
  lines.push(
    `## Benchmark summary (\`${report?.gitSha ?? 'unknown'}\`, ${report?.timestamp ?? ''})`,
  );
  lines.push('');
  lines.push(
    `- **Platform:** \`${report?.platform ?? 'unknown'}\` · **Chrome:** \`${report?.chromeVersion ?? 'unknown'}\` · **Mode:** \`${report?.gpuMode ?? 'unknown'}\``,
  );
  const compareRegressions = Array.isArray(compare?.regressions) ? compare.regressions : [];
  if (compare) {
    lines.push(
      `- **Baseline:** \`${compare.baselineLabel}\` · **Threshold:** >${compare.thresholdPct}% · **Regressions:** ${compareRegressions.length}`,
    );
  }
  lines.push('');
  lines.push('| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Delta |');
  lines.push('| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');

  const deltaByKey = new Map<string, MetricDelta>();
  if (compare && Array.isArray(compare.deltas)) {
    for (const d of compare.deltas) {
      if (d) deltaByKey.set(`${d.scene}:${d.metric}`, d);
    }
  }

  const reportScenes = Array.isArray(report?.scenes) ? report.scenes : [];
  for (const s of reportScenes) {
    if (!s || typeof s !== 'object') continue;
    const entries: Array<[string, string, HistSummary]> = [
      ...histEntries(s.threads).map(([m, h]): [string, string, HistSummary] => ['thread', m, h]),
      ...histEntries(s.passes)
        .filter(([m]) => !(m.startsWith('gpu.') && s.isSoftwareAdapter))
        .map(([m, h]): [string, string, HistSummary] => ['pass', m, h]),
    ];
    for (const [group, metric, h] of entries) {
      const d = deltaByKey.get(`${s.scene}:${metric}`);
      const deltaText = d
        ? `${fmtDelta(d.deltaP50Pct)} / ${fmtDelta(d.deltaP95Pct)}${d.regressed ? ' **REGRESSION**' : ''}`
        : '—';
      const countVal = Number.isFinite(h.count) ? h.count : 0;
      lines.push(
        `| \`${s.scene}\` | ${group} | \`${metric}\` | ${countVal} | ${fmtMs(h.p50)} | ${fmtMs(h.p95)} | ${fmtMs(h.p99)} | ${fmtMs(h.max)} | ${deltaText} |`,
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
  const safeOpts = opts && typeof opts === 'object' ? opts : ({} as typeof opts);
  const compRegressions = Array.isArray(safeOpts.comparison?.regressions)
    ? safeOpts.comparison.regressions
    : [];
  const compDeltas = Array.isArray(safeOpts.comparison?.deltas) ? safeOpts.comparison.deltas : [];
  const scenes = Array.isArray(safeOpts.scenes) ? safeOpts.scenes : [];
  const artifacts = Array.isArray(safeOpts.artifacts) ? safeOpts.artifacts : [];
  lines.push(`# ${safeOpts.date ?? ''}: real GPU check — \`${safeOpts.taskId ?? 'unknown'}\``);
  lines.push('');
  lines.push(`- **Commit:** \`${safeOpts.gitSha ?? 'unknown'}\``);
  lines.push(`- **Adapter:** ${formatAdapter(safeOpts.adapter)}`);
  lines.push(`- **GPU timestamp queries:** ${safeOpts.timestamps ? 'supported' : 'not supported'}`);
  lines.push(
    `- **Platform:** \`${safeOpts.platform ?? 'unknown'}\` · **Chrome:** \`${safeOpts.chromeVersion ?? 'unknown'}\``,
  );
  if (safeOpts.summaryFile) {
    lines.push(`- **JSON summary:** \`${safeOpts.summaryFile}\``);
  }
  if (safeOpts.comparison) {
    lines.push(
      `- **Baseline:** \`${safeOpts.comparison.baselineLabel}\` · **Threshold:** >${safeOpts.comparison.thresholdPct}% · **Regressions:** ${compRegressions.length}`,
    );
  }
  lines.push('');
  lines.push('## Task checklist ("Needs a real GPU")');
  lines.push('');
  lines.push(safeOpts.needsGpuChecklist ?? '');
  lines.push('');

  const deltaByKey = new Map<string, MetricDelta>();
  if (safeOpts.comparison) {
    for (const d of compDeltas) {
      if (d) deltaByKey.set(`${d.scene}:${d.metric}`, d);
    }
  }

  if (scenes.length > 0) {
    lines.push('## Frame-time and per-pass GPU histograms');
    lines.push('');
    lines.push(
      safeOpts.comparison
        ? '| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget | Delta (p50 / p95) |'
        : '| Scene | Group | Metric | n | p50 (ms) | p95 (ms) | p99 (ms) | max (ms) | Budget |',
    );
    lines.push(
      safeOpts.comparison
        ? '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |'
        : '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- |',
    );
    for (const s of scenes) {
      if (!s || typeof s !== 'object') continue;
      const entries: Array<[string, string, HistSummary]> = [
        ...histEntries(s.threads).map(([m, h]): [string, string, HistSummary] => ['thread', m, h]),
        ...histEntries(s.passes).map(([m, h]): [string, string, HistSummary] => ['pass', m, h]),
      ];
      for (const [group, metric, h] of entries) {
        const rawBudget =
          isRecord(safeOpts.budgetsMs) && Object.hasOwn(safeOpts.budgetsMs, metric)
            ? safeOpts.budgetsMs[metric]
            : undefined;
        const budget =
          typeof rawBudget === 'number' && Number.isFinite(rawBudget) ? rawBudget : undefined;
        const overBudget = budget !== undefined && Number.isFinite(h.p95) && h.p95 > budget;
        const budgetStr =
          budget !== undefined ? `${budget} ms (${overBudget ? 'OVER' : 'PASS'})` : '—';
        const countVal = Number.isFinite(h.count) ? h.count : 0;
        const baseCols = `| \`${s.scene}\` | ${group} | \`${metric}\` | ${countVal} | ${fmtMs(h.p50)} | ${fmtMs(h.p95)} | ${fmtMs(h.p99)} | ${fmtMs(h.max)} | ${budgetStr} |`;
        if (safeOpts.comparison) {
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
    if (safeOpts.comparison && compRegressions.length > 0) {
      lines.push('');
      lines.push(
        `> Regressions > ${safeOpts.comparison.thresholdPct}% vs \`${safeOpts.comparison.baselineLabel}\` (flagged even when under budget): ${compRegressions
          .filter(Boolean)
          .map((r) => `\`${r.scene}:${r.metric}\` (${fmtDelta(r.deltaP95Pct)} p95)`)
          .join(', ')}.`,
      );
    }
    lines.push('');
  }

  const shots = artifacts.filter((a) => a && a.kind === 'screenshot');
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

  const captures = artifacts.filter((a) => a && a.kind === 'capture');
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
