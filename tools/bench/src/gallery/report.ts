import { escapeMarkdown } from './report-helpers.ts';
import type { GalleryFailureKind, GalleryRunReport, GalleryViewResult } from './types.ts';
import { formatCoverageTableMarkdown } from './validate.ts';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('`', '&#96;');
}

function isSafeRelativeAssetPath(path: string | undefined): path is string {
  if (typeof path !== 'string') return false;
  const trimmed = path.trim();
  if (
    !trimmed ||
    trimmed.startsWith('/') ||
    trimmed.includes('..') ||
    /^[a-zA-Z]+:/.test(trimmed)
  ) {
    return false;
  }
  return /^[a-zA-Z0-9._/-]+$/.test(trimmed);
}

function statusBadge(status: GalleryFailureKind): { readonly label: string; readonly cls: string } {
  switch (status) {
    case 'pass':
      return { label: 'PASS', cls: 'badge-pass' };
    case 'updated':
      return { label: 'BASELINE UPDATED', cls: 'badge-info' };
    case 'world-drift':
      return { label: 'WORLD DRIFT', cls: 'badge-fail' };
    case 'blank-frame':
      return { label: 'BLANK FRAME', cls: 'badge-fail' };
    case 'missing-baseline':
      return { label: 'MISSING BASELINE', cls: 'badge-warn' };
    case 'visual-regression':
      return { label: 'VISUAL DIFF', cls: 'badge-fail' };
    case 'unsupported-adapter':
      return { label: 'UNSUPPORTED GPU', cls: 'badge-warn' };
    case 'capture-error':
      return { label: 'CAPTURE ERROR', cls: 'badge-fail' };
  }
}

function renderPanel(title: string, relPath: string | undefined, emptyText: string): string {
  if (!isSafeRelativeAssetPath(relPath)) {
    return `<div class="panel"><div class="panel-title">${escapeHtml(title)}</div><div class="empty">${escapeHtml(emptyText)}</div></div>`;
  }
  const safe = escapeHtml(relPath);
  return `<div class="panel"><div class="panel-title">${escapeHtml(title)}</div><a href="${safe}" target="_blank" rel="noreferrer"><img src="${safe}" alt="${escapeHtml(title)}" loading="lazy" /></a></div>`;
}

function groupByTags(views: readonly GalleryViewResult[]): Map<string, GalleryViewResult[]> {
  const groups = new Map<string, GalleryViewResult[]>();
  for (const view of views) {
    const primaryTag = view.tags[0] ?? 'untagged';
    const list = groups.get(primaryTag) ?? [];
    list.push(view);
    groups.set(primaryTag, list);
  }
  return groups;
}

/**
 * Renders the self-contained gallery HTML report containing:
 * 1. Provenance & hardware-vs-software adapter banner + coverage matrix
 * 2. Contact sheet grouped by tags linking to per-view cards
 * 3. Per-view before/after/diff panels, playable link, rerun CLI command, and expected vs observed facts
 */
export function buildGalleryHtmlReport(report: GalleryRunReport): string {
  const tagGroups = groupByTags(report.views);
  const contactSections = [...tagGroups.entries()]
    .map(([tag, views]) => {
      const thumbs = views
        .map((v) => {
          const badge = statusBadge(v.status);
          const thumbSrc = isSafeRelativeAssetPath(v.currentPath) ? v.currentPath : v.baselinePath;
          const img = isSafeRelativeAssetPath(thumbSrc)
            ? `<img src="${escapeHtml(thumbSrc)}" alt="${escapeHtml(v.id)}" loading="lazy" />`
            : `<div class="thumb-empty">${escapeHtml(v.status)}</div>`;
          return `<a class="thumb" href="#${escapeHtml(v.id)}">${img}<div class="thumb-cap"><strong>${escapeHtml(v.id)}</strong><span class="badge ${badge.cls}">${badge.label}</span></div></a>`;
        })
        .join('');
      return `<section class="tag-group"><h3>${escapeHtml(tag)} (${views.length})</h3><div class="thumb-grid">${thumbs}</div></section>`;
    })
    .join('');

  const coverageRows = report.coverage
    .map(
      (row) =>
        `<tr><td><code>${escapeHtml(row.axis)}</code></td><td>${row.worldIds.length}</td><td>${escapeHtml(row.entryIds.join(', ') || '—')}</td><td><span class="badge ${row.covered ? 'badge-pass' : 'badge-fail'}">${row.covered ? 'PASS' : 'HOLE'}</span></td></tr>`,
    )
    .join('');

  const skippedHtml =
    report.skippedIds.length > 0
      ? `<p class="skipped"><strong>Skipped (${report.skippedIds.length}):</strong> ${report.skippedIds.map((id) => `<code>${escapeHtml(id)}</code>`).join(', ')}</p>`
      : '';

  const cards = report.views
    .map((view) => {
      const badge = statusBadge(view.status);
      const diffPct =
        view.diffRatio !== undefined ? `${(view.diffRatio * 100).toFixed(2)}%` : 'n/a';
      const driftHtml =
        view.driftMismatches.length > 0
          ? `<div class="error">World drift: ${view.driftMismatches.map((m) => `${escapeHtml(m.field)} expected ${escapeHtml(m.expected)}, observed ${escapeHtml(m.observed)}`).join('; ')}</div>`
          : '';
      const errHtml = view.message ? `<div class="error">${escapeHtml(view.message)}</div>` : '';
      const playHref = `https://arcward.app${view.playableUrl.startsWith('/') ? view.playableUrl : `/${view.playableUrl}`}`;

      return `<section class="card" id="${escapeHtml(view.id)}">
  <header class="card-head">
    <div>
      <h2>${escapeHtml(view.id)} <span class="badge ${badge.cls}">${badge.label}</span></h2>
      <p class="desc">${escapeHtml(view.title)}</p>
      <p class="addr">Play: <a href="${escapeHtml(playHref)}" target="_blank" rel="noreferrer"><code>${escapeHtml(view.playableUrl)}</code></a></p>
      <p class="addr">Rerun: <code>${escapeHtml(view.rerunCommand)}</code></p>
    </div>
    <div class="metrics">
      <span>${view.width}x${view.height}</span>
      <span>world: ${escapeHtml(view.worldGroupId)}</span>
      <span>diff: ${escapeHtml(diffPct)}</span>
      <span>mean Δ: ${view.meanAbsDiff !== undefined ? view.meanAbsDiff.toFixed(2) : 'n/a'}</span>
      <span>firstFrame: ${view.firstFrameMs !== null ? `${view.firstFrameMs.toFixed(0)} ms` : 'n/a'}</span>
      <span>capture: ${view.captureMs.toFixed(0)} ms</span>
    </div>
  </header>
  ${driftHtml}
  ${errHtml}
  <table class="facts">
    <thead><tr><th>Fact</th><th>Expected</th><th>Observed</th></tr></thead>
    <tbody>
      <tr><td>ringKey</td><td><code>${escapeHtml(view.expectedFacts.ringKey)}</code></td><td><code>${escapeHtml(view.observedFacts.ringKey)}</code></td></tr>
      <tr><td>class / generator / tv</td><td><code>${escapeHtml(view.expectedFacts.ringClass)} / ${escapeHtml(view.expectedFacts.generator)} / v${view.expectedFacts.terrainVersion}</code></td><td><code>${escapeHtml(view.observedFacts.ringClass)} / ${escapeHtml(view.observedFacts.generator)} / v${view.observedFacts.terrainVersion}</code></td></tr>
      <tr><td>province / terrainH</td><td><code>${escapeHtml(view.expectedFacts.provinceStyle ?? 'any')}</code> (${view.expectedFacts.minTerrainHeightM ?? '-∞'}..${view.expectedFacts.maxTerrainHeightM ?? '+∞'} m)</td><td><code>${escapeHtml(view.observedFacts.provinceStyle)}</code> (${view.observedFacts.terrainHeightM.toFixed(2)} m)</td></tr>
      <tr><td>water / feature</td><td>${escapeHtml(view.expectedFacts.featureNear ? `${view.expectedFacts.featureNear.kind} <= ${view.expectedFacts.featureNear.maxDistanceM} m` : String(view.expectedFacts.waterExpected ?? 'any'))}</td><td>depth=${view.observedFacts.waterDepthM.toFixed(1)} m; ${escapeHtml(view.observedFacts.nearestFeature ? `${view.observedFacts.nearestFeature.kind} ${view.observedFacts.nearestFeature.distanceM}m@${view.observedFacts.nearestFeature.bearingDeg}°` : 'no near feature')}</td></tr>
    </tbody>
  </table>
  <div class="strip">
    ${renderPanel('Before (baseline)', view.baselinePath, 'No baseline image')}
    ${renderPanel('After (current)', view.currentPath, 'No current capture')}
    ${renderPanel('Pixel Diff', view.diffPath, view.status === 'missing-baseline' ? 'No baseline to diff against' : 'Identical / skipped')}
  </div>
</section>`;
    })
    .join('\n');

  const tierNote = report.isSoftwareAdapter
    ? 'SOFTWARE ADAPTER (never compare timings against hardware runs)'
    : 'HARDWARE GPU ADAPTER';

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Arcward Reference Gallery (${escapeHtml(report.mode)} · ${escapeHtml(report.subset)})</title>
  <style>
    :root { color-scheme: dark; font-family: system-ui, -apple-system, sans-serif; }
    body { margin: 0; padding: 24px; background: #0f1318; color: #e6ecf3; }
    h1 { margin: 0 0 8px; font-size: 22px; }
    .summary { display: flex; flex-wrap: wrap; gap: 10px; margin-bottom: 18px; color: #a7b4c4; font-size: 13px; }
    .summary strong { color: #ffffff; }
    .card, .section-box { background: #171d25; border: 1px solid #263140; border-radius: 10px; padding: 16px; margin-bottom: 18px; }
    .thumb-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(180px, 1fr)); gap: 10px; }
    .thumb { display: block; text-decoration: none; color: inherit; background: #0d1117; border: 1px solid #2a3441; border-radius: 6px; overflow: hidden; }
    .thumb img { width: 100%; height: 100px; object-fit: cover; display: block; }
    .thumb-cap { display: flex; justify-content: space-between; align-items: center; gap: 6px; padding: 6px 8px; font-size: 11px; }
    .card-head { display: flex; justify-content: space-between; gap: 16px; flex-wrap: wrap; margin-bottom: 10px; }
    .card-head h2 { margin: 0 0 4px; font-size: 16px; }
    .desc, .addr { margin: 2px 0; font-size: 13px; color: #b7c4d4; }
    .metrics { display: flex; flex-wrap: wrap; gap: 8px; font-size: 12px; color: #9db0c6; }
    .metrics span { background: #10151c; border: 1px solid #263140; border-radius: 4px; padding: 3px 7px; }
    .badge { display: inline-block; padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; }
    .badge-pass { background: #164e32; color: #6ee7b7; }
    .badge-fail { background: #5c1922; color: #fda4af; }
    .badge-warn { background: #553b10; color: #fcd34d; }
    .badge-info { background: #1e3a5f; color: #93c5fd; }
    table { width: 100%; border-collapse: collapse; font-size: 12px; margin: 10px 0; }
    th, td { text-align: left; padding: 5px 8px; border-bottom: 1px solid #242e3b; }
    .strip { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; }
    .panel { background: #0d1117; border: 1px solid #263140; border-radius: 6px; overflow: hidden; }
    .panel-title { padding: 5px 8px; font-size: 12px; color: #a7b4c4; border-bottom: 1px solid #263140; }
    .panel img { width: 100%; display: block; }
    .empty, .thumb-empty { padding: 28px 10px; text-align: center; color: #7b8a9d; font-size: 12px; }
    .error { background: #3b171d; border: 1px solid #7f1d1d; color: #fecaca; padding: 8px 10px; border-radius: 6px; font-size: 12px; margin-bottom: 10px; }
  </style>
</head>
<body>
  <h1>Arcward Deterministic Reference Gallery</h1>
  <div class="summary">
    <span>Mode: <strong>${escapeHtml(report.mode)}</strong> (${escapeHtml(report.subset)})</span>
    <span>Adapter: <strong>${escapeHtml(report.adapter)}</strong> · <strong>${escapeHtml(tierNote)}</strong></span>
    <span>Commit: <code>${escapeHtml(report.gitSha)}</code> (${escapeHtml(report.branch)})</span>
    <span>Distinct Worlds: <strong>${report.distinctWorldCount}</strong></span>
    <span>Passed: <strong>${report.passedCount}</strong></span>
    <span>Failed: <strong>${report.failedCount}</strong></span>
    <span>Missing: <strong>${report.missingCount}</strong></span>
    <span>Elapsed: <strong>${(report.elapsedMs / 1000).toFixed(1)} s</strong></span>
  </div>
  ${skippedHtml}
  <div class="section-box">
    <h2>Contrast Coverage Matrix</h2>
    <table><thead><tr><th>Axis</th><th>Worlds</th><th>Entries</th><th>Status</th></tr></thead><tbody>${coverageRows}</tbody></table>
  </div>
  <div class="section-box">
    <h2>Contact Sheet (Grouped by Tag)</h2>
    ${contactSections}
  </div>
  ${cards}
</body>
</html>\n`;
}

/** Builds a concise Markdown run summary including provenance, coverage table, and non-passing views. */
export function buildGalleryMarkdownSummary(report: GalleryRunReport): string {
  const lines: string[] = [
    `# Reference Gallery Run (${report.mode} · ${report.subset})`,
    '',
    `- **Commit:** \`${report.gitSha}\` (\`${report.branch}\`)`,
    `- **Adapter:** \`${report.adapter}\` (\`isSoftwareAdapter=${report.isSoftwareAdapter}\`)`,
    `- **Distinct Worlds:** ${report.distinctWorldCount} | **Passed:** ${report.passedCount} | **Failed:** ${report.failedCount} | **Missing:** ${report.missingCount} | **Skipped:** ${report.skippedCount}`,
    `- **Elapsed:** ${(report.elapsedMs / 1000).toFixed(1)} s`,
    '',
    '## Coverage Matrix',
    '',
    formatCoverageTableMarkdown(report.coverage),
    '',
    '## Views',
    '',
    '| ID | World | Status | Diff % | First Frame | Rerun |',
    '| --- | --- | --- | ---: | ---: | --- |',
  ];

  for (const v of report.views) {
    const pct = v.diffRatio !== undefined ? `${(v.diffRatio * 100).toFixed(2)}%` : 'n/a';
    const ff = v.firstFrameMs !== null ? `${v.firstFrameMs.toFixed(0)} ms` : 'n/a';
    lines.push(
      `| \`${escapeMarkdown(v.id)}\` | \`${escapeMarkdown(v.worldGroupId)}\` | **${v.status}** | ${pct} | ${ff} | \`${escapeMarkdown(v.rerunCommand)}\` |`,
    );
  }

  return `${lines.join('\n')}\n`;
}
