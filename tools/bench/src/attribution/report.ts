import type {
  AttributionReport,
  FeatureAttributionResult,
  MetricAttributionRow,
  MetricUnit,
  PairComparisonSummary,
  ResidencySequenceAnalysis,
} from './types.ts';

function formatValue(val: number | null, unit: MetricUnit): string {
  if (val === null || !Number.isFinite(val)) return 'n/a (missing)';
  if (unit === 'bytes') {
    const abs = Math.abs(val);
    if (abs >= 1024 * 1024) return `${(val / (1024 * 1024)).toFixed(2)} MiB`;
    if (abs >= 1024) return `${(val / 1024).toFixed(1)} KiB`;
    return `${Math.round(val)} B`;
  }
  if (unit === 'count') return String(Math.round(val));
  if (unit === 'pct') return `${val.toFixed(1)}%`;
  return `${val.toFixed(3)} ms`;
}

function formatDeltaCell(row: MetricAttributionRow): string {
  if (row.deltaAbs === null) return 'n/a';
  const sign = row.deltaAbs > 0 ? '+' : '';
  const absText = `${sign}${formatValue(row.deltaAbs, row.unit)}`;
  const uncText =
    row.uncertaintyAbs !== null && row.uncertaintyAbs > 0
      ? ` +/-${formatValue(row.uncertaintyAbs, row.unit)}`
      : '';
  const pctText =
    row.deltaPct !== null
      ? ` (${row.deltaPct >= 0 ? '+' : ''}${row.deltaPct.toFixed(1)}%)`
      : row.deltaPctReason === 'near-zero-denominator'
        ? ' (pct n/a: near-zero base)'
        : '';
  return `${absText}${uncText}${pctText}`;
}

function formatPairSection(pair: PairComparisonSummary, title: string): string[] {
  const lines: string[] = [];
  lines.push(
    `### ${title} (\`${pair.sceneId}\`, quality=\`${pair.quality}\`, status=\`${pair.status}\`)`,
  );
  lines.push('');
  lines.push(`- **Validity:** \`${pair.validity}\` — ${pair.statusReason}`);
  lines.push(
    `- **Schedule (${pair.totalRuns} runs, ${pair.failedRuns} failed):** \`${pair.schedule.join(' -> ')}\``,
  );
  lines.push(
    `- **Effective flags:** OFF=[\`${pair.evidenceProof.effectiveOffFlags.join(', ') || 'none'}\`] vs ON=[\`${pair.evidenceProof.effectiveOnFlags.join(', ') || 'none'}\`]`,
  );
  lines.push(`- **Evidence verification:** ${pair.evidenceProof.detail}`);
  if (pair.coupledDependencies.length > 0) {
    lines.push(
      `- **Coupled bundle dependencies:** \`${pair.coupledDependencies.join('`, `')}\` — ${pair.coupledNotes}`,
    );
  }
  lines.push('');
  lines.push(
    '| Phase | Metric | OFF median (n) | ON median (n) | A/A noise | Delta (+/- uncertainty) | Verdict |',
  );
  lines.push('| --- | --- | ---: | ---: | ---: | --- | --- |');
  for (const row of pair.metrics) {
    const offStr =
      row.off.median !== null
        ? `${formatValue(row.off.median, row.unit)} (n=${row.off.n})`
        : `n/a (n=${row.off.n})`;
    const onStr =
      row.on.median !== null
        ? `${formatValue(row.on.median, row.unit)} (n=${row.on.n})`
        : `n/a (n=${row.on.n})`;
    const aaStr = row.aaNoiseAbs !== null ? formatValue(row.aaNoiseAbs, row.unit) : 'n/a';
    const noteSuffix = row.note ? ` [${row.note}]` : '';
    lines.push(
      `| ${row.phase} | ${row.label}${noteSuffix} | ${offStr} | ${onStr} | ${aaStr} | ${formatDeltaCell(row)} | \`${row.verdict}\` |`,
    );
  }
  lines.push('');
  return lines;
}

function formatResidencySection(res: ResidencySequenceAnalysis): string[] {
  const lines: string[] = [];
  lines.push(
    `### Residency & Ring Switching (\`A -> B -> A\`, ${res.cycles} cycle(s), overall=\`${res.overallClassification}\`)`,
  );
  lines.push('');
  lines.push(`- **Ring A:** \`${res.ringAAddress}\` · **Ring B:** \`${res.ringBAddress}\``);
  lines.push(`- **Summary:** ${res.detail}`);
  lines.push('');
  lines.push(
    '| Metric | Method | A0 | Peak B | Final A | High-Water Delta | Retained Growth | Classification |',
  );
  lines.push('| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |');
  for (const m of res.metrics) {
    const hw = m.highWaterDelta !== null ? formatValue(m.highWaterDelta, m.unit) : 'n/a';
    const ret = m.retainedGrowth !== null ? formatValue(m.retainedGrowth, m.unit) : 'n/a';
    const retPct =
      m.retainedGrowthPct !== null
        ? ` (${m.retainedGrowthPct >= 0 ? '+' : ''}${m.retainedGrowthPct.toFixed(1)}%)`
        : '';
    lines.push(
      `| ${m.label} | \`${m.methodNote}\` | ${formatValue(m.initialA, m.unit)} | ${formatValue(m.peakB, m.unit)} | ${formatValue(m.finalA, m.unit)} | ${hw} | ${ret}${retPct} | \`${m.classification}\` |`,
    );
  }
  lines.push('');
  return lines;
}

export function formatFeatureAttributionMarkdown(res: FeatureAttributionResult): string {
  const lines: string[] = [];
  lines.push(`## Feature: \`${res.profile.feature}\` (${res.profile.label})`);
  lines.push('');
  lines.push(`- **Evidence context:** ${res.profile.evidenceNotes}`);
  lines.push(...formatPairSection(res.activePair, 'Active Case (ON vs OFF)'));

  if (res.dormantPair) {
    lines.push(...formatPairSection(res.dormantPair, 'Dormant Control'));
  }

  if (res.aaControl) {
    lines.push(
      `### A/A Noise Control (\`${res.aaControl.sceneId}\`, ${res.aaControl.totalRuns} runs, ${res.aaControl.failedRuns} failed)`,
    );
    lines.push('');
    const keyNoise = res.aaControl.metrics.filter((m) =>
      ['frameTimeP50Ms', 'frameTimeP95Ms', 'firstFrameMs', 'targetPassP50Ms'].includes(m.metric),
    );
    for (const m of keyNoise) {
      const floorText =
        m.noiseFloorAbs !== null ? formatValue(m.noiseFloorAbs, m.unit) : 'n/a (missing)';
      lines.push(
        `- \`${m.phase}.${m.metric}\`: noise floor **${floorText}** (A=${m.medianA ?? 'n/a'}, B=${m.medianB ?? 'n/a'}, IQR=${m.pooledIqr ?? 'n/a'})`,
      );
    }
    lines.push('');
  }

  if (res.residency) {
    lines.push(...formatResidencySection(res.residency));
  }

  lines.push(`### Recommendation (\`${res.recommendation.verdict}\`)`);
  lines.push('');
  lines.push(res.recommendation.summary);
  if (res.recommendation.supportingNumbers.length > 0) {
    lines.push('');
    lines.push('**Supporting numbers:**');
    for (const s of res.recommendation.supportingNumbers) {
      lines.push(`- ${s}`);
    }
  }
  lines.push('');
  lines.push(`- **Remaining uncertainty:** ${res.recommendation.uncertainty}`);
  lines.push(`- **Feeds into:** ${res.recommendation.downstreamTargets.join(', ')}`);
  lines.push(`- **Rerun command:** \`${res.recommendation.rerunCommand}\``);
  lines.push('');
  return lines.join('\n');
}

export function formatAttributionMarkdownReport(report: AttributionReport): string {
  const lines: string[] = [];
  lines.push(`# Per-Feature Cost Attribution Report (\`${report.gitSha}\`)`);
  lines.push('');
  lines.push(`- **Generated:** ${report.generatedAt}`);
  lines.push(`- **Branch:** \`${report.branch}\` · **Validity:** \`${report.validity}\``);
  if (report.environment) {
    const e = report.environment;
    lines.push(
      `- **Adapter:** ${e.adapterLabel} (software=${e.isSoftwareAdapter}, timestamps=${e.timestamps})`,
    );
    lines.push(
      `- **Platform/Browser:** \`${e.platform}\` · Chrome \`${e.chromeVersion}\` · Viewport \`${e.viewport.width}x${e.viewport.height}@${e.viewport.deviceScaleFactor}x\` · Input \`${e.inputPath}\` · Window \`${e.samplingWindowS}s\` · Throttling \`${e.throttling}\``,
    );
  }
  if (report.validity === 'functional-check-only') {
    lines.push('');
    lines.push(
      '> **FUNCTIONAL CHECK ONLY:** Software adapter measurements cannot validate real-device hardware GPU budgets or cost guidance.',
    );
  }
  lines.push('');
  for (const feat of report.features) {
    lines.push(formatFeatureAttributionMarkdown(feat));
  }
  return lines.join('\n');
}
