import type { PrGalleryViewDiff, PrGalleryViewDiffStatus } from './diff.ts';
import type { PrGalleryView } from './views.ts';

/** Per-view capture & comparison entry rendered into Markdown and HTML gallery cards. */
export interface PrGalleryCardEntry {
  readonly view: PrGalleryView;
  readonly candidateImagePath?: string;
  readonly baselineImagePath?: string;
  readonly diffImagePath?: string;
  readonly candidateDataUri?: string;
  readonly baselineDataUri?: string;
  readonly diffDataUri?: string;
  readonly diff: PrGalleryViewDiff;
  readonly consoleErrors?: readonly string[];
  readonly pageErrors?: readonly string[];
  readonly captureMs?: number;
  readonly firstFrameMs?: number | null;
}

/** Aggregated gallery run summary across one or more canonical views. */
export interface PrGallerySummary {
  readonly title?: string;
  readonly baseUrl: string;
  readonly commitSha?: string;
  readonly prNumber?: number | string;
  readonly generatedAt: string;
  readonly passed: boolean;
  readonly entries: readonly PrGalleryCardEntry[];
}

const PNG_DATA_URI_RE = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;
const HAS_URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:/;

/** Escapes HTML special characters so untrusted inputs cannot inject markup. */
function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('`', '&#96;');
}

/** Escapes Markdown table/inline special characters and flattens newlines. */
function escapeMarkdown(text: string): string {
  return text
    .replaceAll('\r', ' ')
    .replaceAll('\n', ' ')
    .replaceAll('\\', '\\\\')
    .replaceAll('|', '\\|')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('[', '\\[')
    .replaceAll(']', '\\]')
    .replaceAll('`', '\\`')
    .trim();
}

function hasControlChar(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

/**
 * Validates that a URL uses strictly `http:` or `https:`, returning its normalized string or
 * `null` for unsafe/unparseable values (`javascript:`, `data:`, `file:`, etc.).
 */
export function sanitizeHttpUrl(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Validates image `src` attributes for standalone HTML rendering: allows strict inline PNG base64
 * data URIs or safe relative artifact filenames with no `..` traversal or URL schemes.
 */
function sanitizeImageSrc(dataUri?: string, relPath?: string): string | null {
  if (typeof dataUri === 'string' && PNG_DATA_URI_RE.test(dataUri.trim())) {
    return dataUri.trim();
  }
  if (typeof relPath !== 'string') return null;
  const trimmed = relPath.trim();
  if (
    !trimmed ||
    hasControlChar(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    HAS_URI_SCHEME_RE.test(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function statusBadgeText(status: PrGalleryViewDiffStatus): string {
  switch (status) {
    case 'pass':
      return 'PASS';
    case 'changed':
      return 'DIFF';
    case 'no-baseline':
      return 'NO BASELINE';
    case 'uniform-frame':
      return 'REJECTED (UNIFORM)';
    case 'dimension-mismatch':
      return 'SIZE MISMATCH';
  }
}

function statusCssClass(status: PrGalleryViewDiffStatus): string {
  switch (status) {
    case 'pass':
      return 'badge pass';
    case 'no-baseline':
      return 'badge neutral';
    case 'changed':
      return 'badge warn';
    case 'uniform-frame':
    case 'dimension-mismatch':
      return 'badge fail';
  }
}

function formatEntryNotes(entry: PrGalleryCardEntry): string {
  const notes: string[] = [];
  if (entry.diff.message) notes.push(entry.diff.message);
  if ((entry.consoleErrors?.length ?? 0) > 0) {
    notes.push(`${entry.consoleErrors?.length} console error(s)`);
  }
  if ((entry.pageErrors?.length ?? 0) > 0) {
    notes.push(`${entry.pageErrors?.length} page error(s)`);
  }
  if (entry.firstFrameMs !== undefined && entry.firstFrameMs !== null) {
    notes.push(`firstFrame=${entry.firstFrameMs.toFixed(0)}ms`);
  }
  if (entry.captureMs !== undefined) {
    notes.push(`capture=${entry.captureMs.toFixed(0)}ms`);
  }
  return notes.length > 0 ? notes.join('; ') : '—';
}

/**
 * Renders a compact GitHub PR comment Markdown card with a metrics summary table and
 * collapsible `<details>` section. Safe against Markdown/HTML/URL injection.
 */
export function renderPrGalleryMarkdown(summary: PrGallerySummary): string {
  const safeTitle = escapeMarkdown(summary.title ?? 'Visual PR Diff Gallery');
  const safeBaseUrl = sanitizeHttpUrl(summary.baseUrl);
  const baseDisplay = safeBaseUrl ? `\`${escapeMarkdown(safeBaseUrl)}\`` : '`invalid-url`';
  const overallBadge = summary.passed ? 'PASS' : 'ATTENTION';

  const metaParts: string[] = [`Target: ${baseDisplay}`];
  if (summary.commitSha) metaParts.push(`Commit: \`${escapeMarkdown(summary.commitSha)}\``);
  if (summary.prNumber !== undefined) {
    metaParts.push(`PR: \`#${escapeMarkdown(String(summary.prNumber))}\``);
  }
  metaParts.push(`Generated: \`${escapeMarkdown(summary.generatedAt)}\``);

  const lines: string[] = [
    `### ${safeTitle} — **${overallBadge}**`,
    '',
    metaParts.join(' · '),
    '',
    '| View | Viewport | Status | Diff % | Mean Luma Δ | Max Δ | Notes |',
    '| --- | --- | --- | ---: | ---: | ---: | --- |',
  ];

  for (const entry of summary.entries) {
    const vp = `${entry.view.viewport.width}x${entry.view.viewport.height}`;
    const diffPct = `${(entry.diff.diffRatio * 100).toFixed(2)}%`;
    const lumaDelta = entry.diff.meanLumaDelta.toFixed(2);
    const maxDelta = String(entry.diff.maxChannelDelta);
    const notes = escapeMarkdown(formatEntryNotes(entry));
    lines.push(
      `| \`${escapeMarkdown(entry.view.id)}\` | ${vp} | ${statusBadgeText(entry.diff.status)} | ${diffPct} | ${lumaDelta} | ${maxDelta} | ${notes} |`,
    );
  }

  lines.push('');
  lines.push('<details>');
  lines.push(`<summary>Captured views &amp; artifacts (${summary.entries.length})</summary>`);
  lines.push('');

  for (const entry of summary.entries) {
    lines.push(`- **${escapeMarkdown(entry.view.label)}** (\`${escapeMarkdown(entry.view.id)}\`)`);
    lines.push(`  - Address: \`${escapeMarkdown(entry.view.address)}\``);
    lines.push(`  - Image dims: ${entry.diff.width}x${entry.diff.height}`);
    const candPath = sanitizeImageSrc(undefined, entry.candidateImagePath);
    const basePath = sanitizeImageSrc(undefined, entry.baselineImagePath);
    const diffPath = sanitizeImageSrc(undefined, entry.diffImagePath);
    if (candPath) lines.push(`  - Candidate: \`${escapeMarkdown(candPath)}\``);
    if (basePath) lines.push(`  - Baseline: \`${escapeMarkdown(basePath)}\``);
    if (diffPath) lines.push(`  - Diff heatmap: \`${escapeMarkdown(diffPath)}\``);
  }

  lines.push('');
  lines.push('</details>');
  return `${lines.join('\n')}\n`;
}

function renderPanelHtml(label: string, src: string | null, emptyText: string): string {
  const safeLabel = escapeHtml(label);
  if (!src) {
    return `<div class="panel"><div class="panel-title">${safeLabel}</div><div class="empty">${escapeHtml(emptyText)}</div></div>`;
  }
  return `<div class="panel"><div class="panel-title">${safeLabel}</div><img loading="lazy" alt="${safeLabel}" src="${escapeHtml(src)}"></div>`;
}

/**
 * Renders a self-contained offline HTML side-by-side visual diff gallery (`Baseline` |
 * `Candidate` | `Heatmap Diff`), gracefully displaying single-frame captures when a baseline
 * does not yet exist. Contains zero external stylesheet/script dependencies.
 */
export function renderPrGalleryHtml(summary: PrGallerySummary): string {
  const safeTitle = escapeHtml(summary.title ?? 'Arcward Visual PR Diff Gallery');
  const safeUrl = sanitizeHttpUrl(summary.baseUrl);
  const urlHtml = safeUrl
    ? `<a href="${escapeHtml(safeUrl)}" rel="noopener noreferrer">${escapeHtml(safeUrl)}</a>`
    : '<code>invalid-url</code>';

  const cardsHtml = summary.entries
    .map((entry) => {
      const candidateSrc = sanitizeImageSrc(entry.candidateDataUri, entry.candidateImagePath);
      const baselineSrc = sanitizeImageSrc(entry.baselineDataUri, entry.baselineImagePath);
      const diffSrc = sanitizeImageSrc(entry.diffDataUri, entry.diffImagePath);
      const isNoBaseline = entry.diff.status === 'no-baseline';

      const panels = isNoBaseline
        ? [
            renderPanelHtml('Candidate', candidateSrc, 'No candidate capture'),
            renderPanelHtml('Baseline', null, 'No baseline yet (first-time capture)'),
          ].join('')
        : [
            renderPanelHtml('Baseline', baselineSrc, 'Baseline unavailable'),
            renderPanelHtml('Candidate', candidateSrc, 'Candidate unavailable'),
            renderPanelHtml('Heatmap Diff', diffSrc, 'Diff heatmap unavailable'),
          ].join('');

      const notes = escapeHtml(formatEntryNotes(entry));
      const metrics = [
        `${entry.view.viewport.width}×${entry.view.viewport.height} (DPR ${entry.view.deviceScaleFactor})`,
        `Diff ${(entry.diff.diffRatio * 100).toFixed(2)}% (${entry.diff.diffPixels}/${entry.diff.totalPixels} px)`,
        `Mean Luma Δ ${entry.diff.meanLumaDelta.toFixed(2)}`,
        `Max Δ ${entry.diff.maxChannelDelta}`,
      ].join(' · ');

      return `<section class="card">
  <header class="card-header">
    <div>
      <h2>${escapeHtml(entry.view.label)} <code>${escapeHtml(entry.view.id)}</code></h2>
      <p class="sub">${escapeHtml(entry.view.description)} · <code>${escapeHtml(entry.view.address)}</code></p>
    </div>
    <span class="${statusCssClass(entry.diff.status)}">${escapeHtml(statusBadgeText(entry.diff.status))}</span>
  </header>
  <div class="metrics">${escapeHtml(metrics)}</div>
  <div class="notes">${notes}</div>
  <div class="grid ${isNoBaseline ? 'two-col' : 'three-col'}">${panels}</div>
</section>`;
    })
    .join('\n');

  const overallClass = summary.passed ? 'badge pass' : 'badge fail';
  const overallText = summary.passed ? 'PASS' : 'ATTENTION';

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${safeTitle}</title>
<style>
  :root { color-scheme: dark; --bg:#0d1117; --card:#161b22; --border:#30363d; --fg:#e6edf3; --muted:#8b949e; }
  * { box-sizing:border-box; }
  body { margin:0; padding:24px; font-family:ui-sans-serif,system-ui,-apple-system,sans-serif; background:var(--bg); color:var(--fg); }
  header.top { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; margin-bottom:20px; border-bottom:1px solid var(--border); padding-bottom:14px; }
  h1 { margin:0; font-size:20px; }
  .meta { color:var(--muted); font-size:13px; margin-top:4px; }
  .meta a { color:#58a6ff; text-decoration:none; }
  .card { background:var(--card); border:1px solid var(--border); border-radius:10px; padding:16px; margin-bottom:18px; }
  .card-header { display:flex; justify-content:space-between; align-items:flex-start; gap:12px; }
  .card h2 { margin:0; font-size:16px; }
  .sub { margin:4px 0 0; color:var(--muted); font-size:12px; }
  .metrics { margin-top:10px; font-size:13px; color:#c9d1d9; }
  .notes { margin-top:4px; font-size:12px; color:var(--muted); }
  .badge { display:inline-block; padding:3px 9px; border-radius:999px; font-size:11px; font-weight:700; letter-spacing:0.03em; }
  .badge.pass { background:#1f4d2e; color:#7ee787; }
  .badge.warn { background:#4d3812; color:#f2cc60; }
  .badge.fail { background:#5a1e24; color:#ff7b72; }
  .badge.neutral { background:#21262d; color:#c9d1d9; }
  .grid { display:grid; gap:12px; margin-top:12px; }
  .grid.three-col { grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); }
  .grid.two-col { grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); }
  .panel { background:#0b0e14; border:1px solid var(--border); border-radius:8px; padding:8px; }
  .panel-title { font-size:12px; font-weight:600; color:var(--muted); margin-bottom:6px; }
  .panel img { width:100%; height:auto; display:block; border-radius:4px; background:#000; }
  .empty { min-height:140px; display:flex; align-items:center; justify-content:center; color:var(--muted); font-size:12px; border:1px dashed var(--border); border-radius:4px; padding:12px; text-align:center; }
</style>
</head>
<body>
<header class="top">
  <div>
    <h1>${safeTitle}</h1>
    <div class="meta">Target: ${urlHtml} · Generated: ${escapeHtml(summary.generatedAt)}${summary.commitSha ? ` · Commit: <code>${escapeHtml(summary.commitSha)}</code>` : ''}</div>
  </div>
  <span class="${overallClass}">${overallText}</span>
</header>
${cardsHtml}
</body>
</html>
`;
}
