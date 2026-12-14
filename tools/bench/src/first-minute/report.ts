// Markdown and XSS-safe HTML report formatters for First-Minute Arrival Benchmark (#5981).
import { FIRST_MINUTE_SIGNALS, type FirstMinuteReport, type SignalDistribution } from './types.ts';

function fmtMs(v: number | null): string {
  return v !== null && Number.isFinite(v) ? `${v.toFixed(1)} ms` : '—';
}

function fmtPct(v: number): string {
  return `${Math.round(v * 1000) / 10}%`;
}

function fmtDist(d: SignalDistribution): string {
  const tail = d.p95Ms !== null ? ` / p95 ${fmtMs(d.p95Ms)}` : '';
  return `${d.successCount}/${d.sampleCount} (${fmtPct(d.successFraction)}) · p50 ${fmtMs(d.p50Ms)}${tail}`;
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatFirstMinuteMarkdown(report: FirstMinuteReport): string {
  const lines: string[] = [];
  lines.push('# First-Minute Arrival & Playability Report (#5981)');
  lines.push('');
  lines.push(`- **Revision:** \`${report.revision}\``);
  lines.push(`- **Generated:** ${report.generatedAtIso}`);
  lines.push(`- **Observation Window:** ${Math.round(report.observationWindowMs / 1000)} s`);
  lines.push(`- **Total Samples:** ${report.sampleCount}`);
  lines.push(`- **Negative Controls Passed:** ${report.controlsPassed ? 'PASS' : 'FAIL'}`);
  lines.push('');
  lines.push('## Commands');
  lines.push('');
  lines.push('```bash');
  lines.push(
    'node tools/bench/src/first-minute/cli.ts --out .logs/bench/first-minute.json --md .logs/bench/first-minute.md',
  );
  lines.push('node tools/bench/src/first-minute/cli.ts --verify-controls --json');
  lines.push('```');
  lines.push('');
  lines.push('## Cohort Baseline Table');
  lines.push('');
  lines.push(
    '| Cohort | N | firstFrame | firstPlayableMovement | visibleLandmark | reachableDiscovery | firstInteraction |',
  );
  lines.push('| --- | ---: | --- | --- | --- | --- | --- |');
  for (const c of report.cohorts) {
    const cells = FIRST_MINUTE_SIGNALS.map((s) => fmtDist(c.signals[s]));
    lines.push(`| ${c.label} | ${c.sampleCount} | ${cells.join(' | ')} |`);
  }
  lines.push('');
  lines.push('## Failed / Missing Signal Breakdown');
  lines.push('');
  const nonControl = report.cohorts.find((c) => c.key === 'all-non-control');
  if (nonControl) {
    lines.push('| Signal | Missing/Failed | Reasons | Failed Addresses |');
    lines.push('| --- | ---: | --- | --- |');
    for (const s of FIRST_MINUTE_SIGNALS) {
      const d = nonControl.signals[s];
      const failed = d.sampleCount - d.successCount;
      const reasons =
        Object.entries(d.failuresByReason)
          .map(([k, v]) => `${k} (${v})`)
          .join(', ') || 'none';
      const addrs =
        d.failedAddresses.length > 0 ? Array.from(new Set(d.failedAddresses)).join(', ') : '—';
      lines.push(`| ${s} | ${failed}/${d.sampleCount} | ${reasons} | ${addrs} |`);
    }
  }
  lines.push('');
  lines.push('## Proposed Regression Thresholds');
  lines.push('');
  lines.push('| Signal | Baseline p50 | IQR | Max p50 | Max p95 | Min Success | Rationale |');
  lines.push('| --- | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const t of report.proposedThresholds) {
    lines.push(
      `| ${t.signal} | ${fmtMs(t.baselineP50Ms)} | ${fmtMs(t.baselineIqrMs)} | ${fmtMs(t.maxP50Ms)} | ${fmtMs(t.maxP95Ms)} | ${fmtPct(t.minSuccessFraction)} | ${t.rationale} |`,
    );
  }
  lines.push('');
  lines.push('## Worst-3 Arrivals & Next Actions');
  lines.push('');
  for (const w of report.worstArrivals) {
    lines.push(
      `${w.rank}. **${w.sampleId}** (\`${w.address}\`, ${w.device}/${w.inputMode}/${w.tier}) — failed: ${w.failedSignals.join(', ') || 'none'} (${w.failureReasons.join(', ') || 'tail latency'})`,
    );
    lines.push(`   - **Diagnosis:** ${w.diagnosis}`);
    lines.push(`   - **Next action:** ${w.nextAction} (${w.linkedFeedbackOrIssue})`);
  }
  lines.push('');
  lines.push('## Arrival Quality vs Feature Cost (#5979 & #5993)');
  lines.push('');
  lines.push('| Feature | Cost (#5993) | First-Minute Arrival Impact (#5981) | Notes |');
  lines.push('| --- | ---: | --- | --- |');
  for (const f of report.featureCostComparison) {
    lines.push(
      `| ${f.flag} | ${fmtMs(f.runtimeCostMs)} | ${f.arrivalImpact} | ${f.attributionNote} |`,
    );
  }
  lines.push('');
  lines.push('## Representative Captures & Human Composition Review Checklist');
  lines.push('');
  lines.push(
    '- **Human review rubric:** Confirm clear horizon/landmark silhouette above terrain occlusion, readable non-overlapping HUD (Tools & Foot/Fly grouped right per `#4827`, zero `#arcward-ui` pill occlusion per `#6030`), and distinct directional motion cues on both Desktop (`1440x900@2x`) and Emulated Phone (`390x844@3x`).',
  );
  for (const r of report.records.filter((row) => row.screenshotPath)) {
    lines.push(`- \`${r.sampleId}\` (${r.device}, ${r.tier}): \`${r.screenshotPath}\``);
  }
  return `${lines.join('\n')}\n`;
}

export function formatFirstMinuteHtml(report: FirstMinuteReport): string {
  const rows = report.records
    .map((r) => {
      const cells = FIRST_MINUTE_SIGNALS.map((s) => {
        const m = r.signals[s];
        const txt = m.ok ? fmtMs(m.latencyMs) : `FAIL (${m.failureReason ?? 'missing'})`;
        return `<td>${escapeHtml(txt)}</td>`;
      }).join('');
      return `<tr><td>${escapeHtml(r.sampleId)}</td><td>${escapeHtml(r.cohort)}</td><td>${escapeHtml(r.device)}/${escapeHtml(r.inputMode)}</td><td>${escapeHtml(r.address)}</td>${cells}</tr>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>First-Minute Arrival Benchmark (${escapeHtml(report.revision)})</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 24px; background: #0f141b; color: #e6edf3; }
  table { border-collapse: collapse; width: 100%; font-size: 13px; }
  th, td { border: 1px solid #2b3440; padding: 6px 8px; text-align: left; }
  th { background: #18202b; }
</style>
</head>
<body>
  <h1>First-Minute Arrival &amp; Playability Report (#5981)</h1>
  <p>Revision: <code>${escapeHtml(report.revision)}</code> &middot; Samples: ${report.sampleCount} &middot; Controls: ${report.controlsPassed ? 'PASS' : 'FAIL'}</p>
  <table>
    <thead><tr><th>Sample</th><th>Cohort</th><th>Device/Input</th><th>Address</th><th>firstFrame</th><th>firstPlayableMovement</th><th>visibleLandmark</th><th>reachableDiscovery</th><th>firstInteraction</th></tr></thead>
    <tbody>
${rows}
    </tbody>
  </table>
</body>
</html>
`;
}
