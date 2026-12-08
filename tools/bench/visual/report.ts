// Side-by-side HTML before/after comparison page generator for reference views.

export interface VisualViewReport {
  id: string;
  description: string;
  address: string;
  quality: 'low' | 'high';
  width: number;
  height: number;
  adapter: string;
  firstFrameMs: number | null;
  captureMs: number;
  status: 'pass' | 'fail' | 'updated' | 'no-baseline';
  diffPixels?: number;
  totalPixels?: number;
  diffRatio?: number;
  meanAbsDiff?: number;
  maxChannelDiff?: number;
  /** Paths relative to the generated HTML file. */
  currentPath: string;
  baselinePath?: string;
  diffPath?: string;
  error?: string;
}

export interface VisualRunReport {
  generatedAt: string;
  mode: 'software' | 'hardware';
  channelThreshold: number;
  maxDiffRatio: number;
  views: VisualViewReport[];
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function statusBadge(status: VisualViewReport['status']): { label: string; cls: string } {
  switch (status) {
    case 'pass':
      return { label: 'PASS', cls: 'badge-pass' };
    case 'fail':
      return { label: 'FAIL', cls: 'badge-fail' };
    case 'updated':
      return { label: 'BASELINE UPDATED', cls: 'badge-info' };
    case 'no-baseline':
      return { label: 'NO BASELINE', cls: 'badge-warn' };
  }
}

function renderPanel(title: string, src: string | undefined, emptyText: string): string {
  if (!src) {
    return `<div class="panel"><div class="panel-title">${escapeHtml(title)}</div><div class="empty">${escapeHtml(emptyText)}</div></div>`;
  }
  const safeSrc = escapeHtml(src);
  return `<div class="panel"><div class="panel-title">${escapeHtml(title)}</div><a href="${safeSrc}" target="_blank" rel="noreferrer"><img src="${safeSrc}" alt="${escapeHtml(title)}" loading="lazy" /></a></div>`;
}

/** Generates a self-contained side-by-side HTML comparison page for captured reference views. */
export function buildComparisonHtml(report: VisualRunReport): string {
  const passedCount = report.views.filter(
    (v) => v.status === 'pass' || v.status === 'updated',
  ).length;
  const failedCount = report.views.filter((v) => v.status === 'fail').length;
  const cards = report.views
    .map((view) => {
      const badge = statusBadge(view.status);
      const diffPct =
        view.diffRatio !== undefined ? `${(view.diffRatio * 100).toFixed(3)}%` : 'n/a';
      const metrics = [
        `${view.width}x${view.height} (${view.quality})`,
        `adapter: ${view.adapter}`,
        `diff: ${diffPct}`,
        view.meanAbsDiff !== undefined ? `mean Δ: ${view.meanAbsDiff.toFixed(2)}` : null,
        view.maxChannelDiff !== undefined ? `max Δ: ${view.maxChannelDiff}` : null,
        view.firstFrameMs !== null ? `firstFrame: ${view.firstFrameMs.toFixed(0)} ms` : null,
        `capture: ${view.captureMs.toFixed(0)} ms`,
      ]
        .filter((item): item is string => item !== null)
        .map((m) => `<span>${escapeHtml(m)}</span>`)
        .join('');

      const errorHtml = view.error ? `<div class="error">${escapeHtml(view.error)}</div>` : '';

      return `<section class="card" id="${escapeHtml(view.id)}">
  <header class="card-head">
    <div>
      <h2>${escapeHtml(view.id)} <span class="badge ${badge.cls}">${badge.label}</span></h2>
      <p class="desc">${escapeHtml(view.description)}</p>
      <p class="addr"><code>${escapeHtml(view.address)}</code></p>
    </div>
    <div class="metrics">${metrics}</div>
  </header>
  ${errorHtml}
  <div class="strip">
    ${renderPanel('Before (Baseline)', view.baselinePath, 'No baseline recorded yet')}
    ${renderPanel('After (Current)', view.currentPath, 'Capture failed')}
    ${renderPanel('Pixel Diff', view.diffPath, 'No diff available')}
  </div>
</section>`;
    })
    .join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Arcward Reference Views — Visual Comparison</title>
  <style>
    :root {
      color-scheme: dark;
      --bg: #0f1318;
      --panel: #171c24;
      --border: #2a3240;
      --text: #e6ecf5;
      --muted: #9aa7b8;
      --pass: #1f8a4c;
      --fail: #b83232;
      --info: #2865b8;
      --warn: #a66a16;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: var(--bg);
      color: var(--text);
      font: 14px/1.5 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
    header.page-head {
      max-width: 1680px;
      margin: 0 auto 24px;
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 12px;
      align-items: baseline;
    }
    header.page-head h1 { margin: 0; font-size: 20px; }
    .summary { color: var(--muted); display: flex; gap: 16px; flex-wrap: wrap; }
    main { max-width: 1680px; margin: 0 auto; display: grid; gap: 20px; }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px;
    }
    .card-head {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 12px;
      margin-bottom: 14px;
    }
    .card h2 { margin: 0 0 4px; font-size: 17px; display: flex; align-items: center; gap: 10px; }
    .desc { margin: 0 0 4px; color: var(--text); }
    .addr { margin: 0; color: var(--muted); font-size: 12px; }
    .metrics {
      display: flex;
      flex-wrap: wrap;
      gap: 8px 14px;
      align-content: flex-start;
      color: var(--muted);
      font-size: 12px;
    }
    .badge {
      font-size: 11px;
      font-weight: 700;
      padding: 2px 8px;
      border-radius: 999px;
      letter-spacing: 0.04em;
    }
    .badge-pass { background: var(--pass); color: #fff; }
    .badge-fail { background: var(--fail); color: #fff; }
    .badge-info { background: var(--info); color: #fff; }
    .badge-warn { background: var(--warn); color: #fff; }
    .error {
      margin-bottom: 12px;
      padding: 10px 12px;
      background: rgba(184, 50, 50, 0.2);
      border: 1px solid var(--fail);
      border-radius: 6px;
      color: #ffd7d7;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 12px;
    }
    .strip {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 12px;
    }
    @media (max-width: 960px) {
      .strip { grid-template-columns: 1fr; }
    }
    .panel {
      background: #0b0e12;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 8px;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .panel-title { font-size: 12px; color: var(--muted); font-weight: 600; }
    .panel img {
      display: block;
      width: 100%;
      height: auto;
      border-radius: 4px;
      image-rendering: auto;
    }
    .empty {
      min-height: 120px;
      display: grid;
      place-items: center;
      color: var(--muted);
      font-size: 12px;
      border: 1px dashed var(--border);
      border-radius: 4px;
    }
  </style>
</head>
<body>
  <header class="page-head">
    <h1>Arcward Reference Views — Visual Comparison</h1>
    <div class="summary">
      <span>mode: <strong>${escapeHtml(report.mode)}</strong></span>
      <span>threshold: Δ ≤ ${report.channelThreshold}, ratio ≤ ${(report.maxDiffRatio * 100).toFixed(2)}%</span>
      <span>passed: ${passedCount}/${report.views.length}</span>
      <span>failed: ${failedCount}</span>
      <span>generated: ${escapeHtml(report.generatedAt)}</span>
    </div>
  </header>
  <main>
    ${cards}
  </main>
</body>
</html>
`;
}
