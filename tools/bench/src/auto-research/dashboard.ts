// Zero-dependency, self-contained HTML Performance Dashboard generator for Arcward
// (`docs/design/64-perf-dashboard-and-hill-climbing.md`, issue #5376).
// Strict DOM safety: embedded script builds all DOM & SVG nodes via `createElement`,
// `createElementNS`, `setAttribute`, and `textContent` with zero HTML-injection sinks.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { SCOREBOARD_FRAME_BUDGET_MS, SCOREBOARD_PASS_BUDGETS_MS } from '../scoreboard.ts';
import { LIFECYCLE_CLIENT_SCRIPT, LIFECYCLE_PANEL_HTML } from './dashboard-lifecycle.ts';
import type { LedgerSummary } from './hillclimb.ts';
import type { RepoWasmLifecycleReport } from './lifecycle.ts';
import type { WatVsTsReport } from './wat-vs-ts.ts';

export type HardwareTier = 'mobile' | 'laptop' | 'desktop' | 'retina';

export interface HardwareTierProfile {
  readonly id: HardwareTier;
  readonly label: string;
  readonly resolution: string;
  readonly frameBudgetMs: number;
  readonly gpuBudgetMs: number;
  readonly bootPipelinesMax: number;
  readonly vramBudgetMb: number;
  readonly passBudgetsMs: Readonly<Record<string, number>>;
}

export interface GpuPassSample {
  readonly metric: string;
  readonly p50Ms: number;
  readonly p95Ms?: number;
  readonly p99Ms?: number;
  readonly maxMs?: number;
  readonly deltaPct?: number | null;
}

export interface ColdBootAndBundleMetrics {
  readonly entryJsBytes: number;
  readonly entryJsGzipBytes: number;
  readonly totalDistBytes?: number;
  readonly firstFrameMs?: number;
  readonly workerBootMs?: number;
  readonly bootPipelines: number;
  readonly vramUsedMb: number;
  readonly vramBudgetMb: number;
}

export interface PerfDashboardSnapshot {
  readonly v: 1;
  readonly generatedAt: string;
  readonly commit: string;
  readonly branch: string;
  readonly activeTier: HardwareTier;
  readonly adapterLabel: string;
  readonly tiers: Readonly<Record<HardwareTier, HardwareTierProfile>>;
  readonly gpuPasses: readonly GpuPassSample[];
  readonly bootAndBundle: ColdBootAndBundleMetrics;
  readonly watVsTs: WatVsTsReport;
  readonly ledger: LedgerSummary;
  readonly lifecycle?: RepoWasmLifecycleReport;
}

function buildRetinaPassBudgets(): Record<string, number> {
  return {
    ...SCOREBOARD_PASS_BUDGETS_MS.hero,
    'gpu.shadows': 0.85,
    'gpu.terrain': 1.8,
    'gpu.trees': 1.6,
    'gpu.groundcover': 1.2,
    'gpu.clouds': 0.8,
    'gpu.post': 0.55,
    'gpu.resolve': 0.55,
  };
}

/** Hardware-tiered budget profiles derived from `FRAME_BUDGET_MS` & `SCOREBOARD_PASS_BUDGETS_MS`. */
export const DEFAULT_HARDWARE_TIERS: Readonly<Record<HardwareTier, HardwareTierProfile>> = {
  mobile: {
    id: 'mobile',
    label: 'Mobile WebGPU',
    resolution: '960x540',
    frameBudgetMs: 16.6,
    gpuBudgetMs: SCOREBOARD_FRAME_BUDGET_MS.laptop,
    bootPipelinesMax: 24,
    vramBudgetMb: 64,
    passBudgetsMs: SCOREBOARD_PASS_BUDGETS_MS.laptop,
  },
  laptop: {
    id: 'laptop',
    label: 'Laptop iGPU (Low 1080p)',
    resolution: '1920x1080',
    frameBudgetMs: 16.6,
    gpuBudgetMs: SCOREBOARD_FRAME_BUDGET_MS.laptop,
    bootPipelinesMax: 24,
    vramBudgetMb: 64,
    passBudgetsMs: SCOREBOARD_PASS_BUDGETS_MS.laptop,
  },
  desktop: {
    id: 'desktop',
    label: 'Desktop GPU (High 1440p)',
    resolution: '2560x1440',
    frameBudgetMs: 16.6,
    gpuBudgetMs: SCOREBOARD_FRAME_BUDGET_MS.hero,
    bootPipelinesMax: 24,
    vramBudgetMb: 128,
    passBudgetsMs: SCOREBOARD_PASS_BUDGETS_MS.hero,
  },
  retina: {
    id: 'retina',
    label: 'Apple Metal 3 Retina (High)',
    resolution: '2429x1518',
    frameBudgetMs: 16.6,
    gpuBudgetMs: SCOREBOARD_FRAME_BUDGET_MS.hero,
    bootPipelinesMax: 24,
    vramBudgetMb: 128,
    passBudgetsMs: buildRetinaPassBudgets(),
  },
};

/** Escapes text for safe embedding inside HTML elements (`<title>`, `<meta>`, noscript). */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Escapes JSON for safe inline `<script type="application/json">` embedding. */
export function serializeJsonForScript(value: unknown): string {
  return JSON.stringify(value)
    .replace(/&/g, '\\u0026')
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

/** Assembles a complete `PerfDashboardSnapshot` ready for `renderPerfDashboardHtml`. */
export function buildPerfDashboardSnapshot(opts: {
  readonly commit: string;
  readonly branch: string;
  readonly activeTier?: HardwareTier;
  readonly adapterLabel?: string;
  readonly gpuPasses: readonly GpuPassSample[];
  readonly bootAndBundle: ColdBootAndBundleMetrics;
  readonly watVsTs: WatVsTsReport;
  readonly ledger: LedgerSummary;
  readonly lifecycle?: RepoWasmLifecycleReport;
  readonly generatedAt?: string;
}): PerfDashboardSnapshot {
  return {
    v: 1,
    generatedAt: opts.generatedAt ?? new Date().toISOString(),
    commit: opts.commit,
    branch: opts.branch,
    activeTier: opts.activeTier ?? 'retina',
    adapterLabel: opts.adapterLabel ?? 'Apple Metal 3 (offline report)',
    tiers: DEFAULT_HARDWARE_TIERS,
    gpuPasses: opts.gpuPasses,
    bootAndBundle: opts.bootAndBundle,
    watVsTs: opts.watVsTs,
    ledger: opts.ledger,
    ...(opts.lifecycle ? { lifecycle: opts.lifecycle } : {}),
  };
}

const CLIENT_SCRIPT = `
(() => {
  const dataEl = document.getElementById('perf-data');
  if (!dataEl) return;
  const data = JSON.parse(dataEl.textContent || '{}');
  const SVG_NS = 'http://www.w3.org/2000/svg';

  let currentTier = data.activeTier || 'retina';
  let ledgerFilter = 'all';

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function svgEl(tag, attrs, text) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        node.setAttribute(k, String(v));
      }
    }
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function clearNode(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function fmtKb(bytes) {
    return (Number(bytes || 0) / 1024).toFixed(1) + ' KiB';
  }

  function renderHeader() {
    const meta = document.getElementById('header-meta');
    if (!meta) return;
    clearNode(meta);
    const tier = (data.tiers && data.tiers[currentTier]) || { label: currentTier, resolution: '—' };
    meta.appendChild(el('span', 'pill', 'commit ' + (data.commit || 'unknown')));
    meta.appendChild(el('span', 'pill', 'branch ' + (data.branch || 'main')));
    meta.appendChild(el('span', 'pill', data.adapterLabel || 'offline'));
    meta.appendChild(el('span', 'pill accent', tier.label + ' (' + tier.resolution + ')'));
  }

  function renderSummaryCards() {
    const grid = document.getElementById('summary-cards');
    if (!grid) return;
    clearNode(grid);
    const tier = data.tiers[currentTier] || Object.values(data.tiers)[0];
    const passes = data.gpuPasses || [];
    const gpuTotal = passes.reduce((acc, p) => acc + (p.p50Ms || 0), 0);
    const watRecs = (data.watVsTs && data.watVsTs.decisions || []).filter((d) => d.verdict === 'WAT_RECOMMENDED');
    const maxSpeedup = watRecs.reduce((m, d) => Math.max(m, d.speedupRatio || 0), 0);
    const b = data.bootAndBundle || {};
    const led = data.ledger || { total: 0, kept: 0, reverted: 0 };

    const cards = [
      {
        title: 'Total GPU p50',
        value: gpuTotal.toFixed(2) + ' ms',
        sub: 'Ceiling ' + tier.gpuBudgetMs.toFixed(1) + ' ms (' + tier.resolution + ')',
        tone: gpuTotal <= tier.gpuBudgetMs ? 'good' : 'bad',
      },
      {
        title: 'WAT/WASM Peak Win',
        value: maxSpeedup > 0 ? maxSpeedup.toFixed(1) + 'x' : '—',
        sub: (data.watVsTs ? data.watVsTs.scannedKernelCount : 0) + ' kernels scanned, ' + (data.watVsTs ? data.watVsTs.syncCapViolations : 0) + ' > 4 KiB',
        tone: (data.watVsTs && data.watVsTs.syncCapViolations === 0) ? 'good' : 'bad',
      },
      {
        title: 'Boot & Bundle',
        value: fmtKb(b.entryJsGzipBytes || b.entryJsBytes),
        sub: 'Pipelines: ' + (b.bootPipelines ?? 0) + '/' + tier.bootPipelinesMax + ' · VRAM ' + Number(b.vramUsedMb || 0).toFixed(1) + ' MiB',
        tone: (b.bootPipelines || 0) <= tier.bootPipelinesMax ? 'good' : 'warn',
      },
      {
        title: 'Auto-Research Ledger',
        value: led.kept + ' kept / ' + led.reverted + ' reverted',
        sub: led.bestWin ? ('Best: ' + led.bestWin.hypothesisId + ' (' + led.bestWin.deltaPct.toFixed(1) + '%)') : (led.total + ' experiments logged'),
        tone: 'neutral',
      },
    ];

    for (const c of cards) {
      const card = el('div', 'card tone-' + c.tone);
      card.appendChild(el('div', 'card-title', c.title));
      card.appendChild(el('div', 'card-value', c.value));
      card.appendChild(el('div', 'card-sub', c.sub));
      grid.appendChild(card);
    }
  }

  function renderGpuPasses() {
    const wrap = document.getElementById('gpu-pass-chart');
    const tbody = document.getElementById('gpu-pass-body');
    if (!wrap || !tbody) return;
    clearNode(wrap);
    clearNode(tbody);

    const tier = data.tiers[currentTier] || Object.values(data.tiers)[0];
    const budgets = tier.passBudgetsMs || {};
    const passes = (data.gpuPasses || []).slice().sort((a, b) => (b.p50Ms || 0) - (a.p50Ms || 0));

    const rowH = 28;
    const width = 680;
    const labelW = 155;
    const barMaxW = 390;
    const height = Math.max(80, passes.length * rowH + 24);
    const svg = svgEl('svg', { viewBox: '0 0 ' + width + ' ' + height, class: 'chart-svg', role: 'img', 'aria-label': 'GPU pass utilization chart' });

    const maxScale = passes.reduce((m, p) => Math.max(m, p.p50Ms || 0, budgets[p.metric] || 0), 1.0);

    passes.forEach((p, idx) => {
      const y = 12 + idx * rowH;
      const ceiling = budgets[p.metric];
      const hasCeiling = typeof ceiling === 'number' && ceiling > 0;
      const ratio = (p.p50Ms || 0) / maxScale;
      const barW = Math.max(2, Math.round(ratio * barMaxW));
      const over = hasCeiling && p.p50Ms > ceiling;

      svg.appendChild(svgEl('text', { x: 4, y: y + 16, class: 'svg-label' }, p.metric));
      svg.appendChild(svgEl('rect', { x: labelW, y: y + 4, width: barMaxW, height: 16, rx: 3, class: 'bar-track' }));
      svg.appendChild(svgEl('rect', { x: labelW, y: y + 4, width: barW, height: 16, rx: 3, class: over ? 'bar-over' : 'bar-ok' }));
      if (hasCeiling) {
        const cx = labelW + Math.round((ceiling / maxScale) * barMaxW);
        svg.appendChild(svgEl('line', { x1: cx, y1: y + 1, x2: cx, y2: y + 23, class: 'budget-line' }));
      }
      const stat = p.p50Ms.toFixed(3) + ' ms' + (hasCeiling ? ' / ' + ceiling.toFixed(2) + ' ms' : '');
      svg.appendChild(svgEl('text', { x: labelW + barMaxW + 10, y: y + 16, class: 'svg-val' }, stat));

      const tr = el('tr');
      tr.appendChild(el('td', 'mono', p.metric));
      tr.appendChild(el('td', 'num', p.p50Ms.toFixed(3) + ' ms'));
      tr.appendChild(el('td', 'num', p.p95Ms !== undefined ? p.p95Ms.toFixed(3) + ' ms' : '—'));
      tr.appendChild(el('td', 'num', hasCeiling ? ceiling.toFixed(2) + ' ms' : '—'));
      const statusText = !hasCeiling ? 'n/a' : over ? 'OVER' : 'PASS';
      tr.appendChild(el('td', over ? 'badge bad' : 'badge good', statusText));
      tbody.appendChild(tr);
    });

    wrap.appendChild(svg);
  }

  function renderWatVsTs() {
    const wrap = document.getElementById('wat-chart');
    const tbody = document.getElementById('wat-body');
    if (!wrap || !tbody) return;
    clearNode(wrap);
    clearNode(tbody);

    const decisions = (data.watVsTs && data.watVsTs.decisions) || [];
    const rowH = 26;
    const width = 680;
    const labelW = 240;
    const barMaxW = 310;
    const height = Math.max(80, decisions.length * rowH + 24);
    const svg = svgEl('svg', { viewBox: '0 0 ' + width + ' ' + height, class: 'chart-svg', role: 'img', 'aria-label': 'WAT versus TypeScript speedup chart' });
    const maxSpeedup = decisions.reduce((m, d) => Math.max(m, d.speedupRatio || 1), 10);

    decisions.forEach((d, idx) => {
      const y = 12 + idx * rowH;
      const w = Math.max(2, Math.round(((d.speedupRatio || 1) / maxSpeedup) * barMaxW));
      svg.appendChild(svgEl('text', { x: 4, y: y + 15, class: 'svg-label' }, d.name.slice(0, 34)));
      svg.appendChild(svgEl('rect', { x: labelW, y: y + 4, width: barMaxW, height: 14, rx: 3, class: 'bar-track' }));
      const barCls = d.verdict === 'WAT_RECOMMENDED' ? 'bar-ok' : d.verdict === 'ALGO_TS_FIRST' ? 'bar-warn' : 'bar-muted';
      svg.appendChild(svgEl('rect', { x: labelW, y: y + 4, width: w, height: 14, rx: 3, class: barCls }));
      svg.appendChild(svgEl('text', { x: labelW + barMaxW + 10, y: y + 15, class: 'svg-val' }, d.speedupRatio.toFixed(1) + 'x (' + d.estimatedWasmBytes + ' B)'));

      const tr = el('tr');
      tr.appendChild(el('td', '', d.name));
      tr.appendChild(el('td', 'mono', d.packageName));
      tr.appendChild(el('td', 'num', d.pureTsMs.toFixed(3) + ' ms'));
      tr.appendChild(el('td', 'num', d.wasmMs !== null ? d.wasmMs.toFixed(3) + ' ms' : '—'));
      tr.appendChild(el('td', 'num', d.speedupRatio.toFixed(2) + 'x'));
      const nAmort = Number.isFinite(d.breakEvenCalls) ? Math.ceil(d.breakEvenCalls) : 'inf';
      tr.appendChild(el('td', 'num', d.estimatedWasmBytes + ' B / N=' + nAmort));
      const vCls = d.verdict === 'WAT_RECOMMENDED' ? 'badge good' : d.verdict === 'ALGO_TS_FIRST' ? 'badge warn' : 'badge neutral';
      tr.appendChild(el('td', vCls, d.verdict));
      tbody.appendChild(tr);
    });

    wrap.appendChild(svg);
  }

  function renderBootAndVram() {
    const list = document.getElementById('boot-metrics');
    if (!list) return;
    clearNode(list);
    const tier = data.tiers[currentTier] || Object.values(data.tiers)[0];
    const b = data.bootAndBundle || {};
    const items = [
      ['Entry JS (raw)', fmtKb(b.entryJsBytes || 0)],
      ['Entry JS (gzip)', fmtKb(b.entryJsGzipBytes || 0)],
      ['Total dist assets', b.totalDistBytes ? fmtKb(b.totalDistBytes) : '—'],
      ['First-frame ms', b.firstFrameMs !== undefined ? b.firstFrameMs.toFixed(1) + ' ms' : '—'],
      ['Worker boot ms', b.workerBootMs !== undefined ? b.workerBootMs.toFixed(1) + ' ms' : '—'],
      ['Boot GPU pipelines', (b.bootPipelines ?? 0) + ' / ' + tier.bootPipelinesMax],
      ['VRAM footprint', Number(b.vramUsedMb || 0).toFixed(1) + ' / ' + Number(b.vramBudgetMb || tier.vramBudgetMb).toFixed(0) + ' MiB'],
    ];
    for (const [k, v] of items) {
      const li = el('div', 'kv-row');
      li.appendChild(el('span', 'kv-key', k));
      li.appendChild(el('span', 'kv-val mono', v));
      list.appendChild(li);
    }
  }

  function renderLedger() {
    const tbody = document.getElementById('ledger-body');
    const chart = document.getElementById('ledger-chart');
    if (!tbody || !chart) return;
    clearNode(tbody);
    clearNode(chart);

    const all = (data.ledger && data.ledger.entries) || [];
    const filtered = all.filter((e) => {
      if (ledgerFilter === 'keep') return !!e.keep;
      if (ledgerFilter === 'reverted') return !e.keep;
      return true;
    });

    const width = 680;
    const height = 130;
    const padL = 42;
    const padR = 16;
    const padT = 14;
    const padB = 22;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;
    const svg = svgEl('svg', { viewBox: '0 0 ' + width + ' ' + height, class: 'chart-svg', role: 'img', 'aria-label': 'Auto-research experiment delta chart' });
    const zeroY = padT + plotH * 0.5;
    svg.appendChild(svgEl('line', { x1: padL, y1: zeroY, x2: width - padR, y2: zeroY, class: 'budget-line' }));
    svg.appendChild(svgEl('text', { x: 4, y: zeroY + 4, class: 'svg-label' }, '0%'));

    const maxMag = filtered.reduce((m, e) => Math.max(m, Math.abs(e.deltaPct || 0)), 10);
    filtered.forEach((e, idx) => {
      const cx = padL + ((idx + 0.5) / Math.max(1, filtered.length)) * plotW;
      const dy = ((e.deltaPct || 0) / maxMag) * (plotH * 0.45);
      const cy = zeroY + dy;
      svg.appendChild(svgEl('line', { x1: cx, y1: zeroY, x2: cx, y2: cy, class: e.keep ? 'bar-ok' : 'bar-over', 'stroke-width': 4 }));
      svg.appendChild(svgEl('circle', { cx: cx, cy: cy, r: 5, class: e.keep ? 'dot-keep' : 'dot-revert' }));

      const tr = el('tr');
      tr.appendChild(el('td', 'mono', e.hypothesisId));
      tr.appendChild(el('td', '', e.hypothesis));
      tr.appendChild(el('td', 'mono', e.metric));
      tr.appendChild(el('td', 'num', Number(e.baselineMedian || 0).toFixed(3) + ' -> ' + Number(e.candidateMedian || 0).toFixed(3) + ' ' + (e.unit || '')));
      tr.appendChild(el('td', 'num', (e.deltaPct >= 0 ? '+' : '') + Number(e.deltaPct || 0).toFixed(1) + '%'));
      tr.appendChild(el('td', e.keep ? 'badge good' : 'badge bad', e.status));
      tr.appendChild(el('td', '', e.reason));
      tbody.appendChild(tr);
    });
    chart.appendChild(svg);
  }

  ${LIFECYCLE_CLIENT_SCRIPT}

  function renderAll() {
    renderHeader();
    renderSummaryCards();
    renderGpuPasses();
    renderWatVsTs();
    renderBootAndVram();
    renderLifecycle();
    renderLedger();
  }

  const tierSelect = document.getElementById('tier-select');
  if (tierSelect) {
    tierSelect.value = currentTier;
    tierSelect.addEventListener('change', () => {
      currentTier = tierSelect.value;
      renderAll();
    });
  }

  for (const btn of document.querySelectorAll('[data-ledger-filter]')) {
    btn.addEventListener('click', () => {
      ledgerFilter = btn.getAttribute('data-ledger-filter') || 'all';
      for (const b of document.querySelectorAll('[data-ledger-filter]')) {
        b.classList.toggle('active', b === btn);
      }
      renderLedger();
    });
  }

  renderAll();
})();
`;

const DASHBOARD_CSS = `
:root { color-scheme: dark; --bg:#0b1017; --card:#121923; --border:#243244; --text:#e6edf5; --muted:#93a4b8; --good:#2dd4bf; --warn:#f59e0b; --bad:#f87171; --accent:#60a5fa; }
* { box-sizing: border-box; }
body { margin:0; font-family: ui-sans-serif, system-ui, -apple-system, sans-serif; background:var(--bg); color:var(--text); line-height:1.45; }
.wrap { max-width: 1200px; margin: 0 auto; padding: 24px 20px 48px; }
header { display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:12px; margin-bottom:20px; border-bottom:1px solid var(--border); padding-bottom:16px; }
h1 { margin:0; font-size:22px; font-weight:700; letter-spacing:-0.01em; }
h2 { margin:0 0 12px; font-size:16px; font-weight:600; }
.meta { display:flex; flex-wrap:wrap; gap:8px; margin-top:8px; }
.pill { font-size:12px; padding:3px 9px; border-radius:999px; background:#192331; border:1px solid var(--border); color:var(--muted); }
.pill.accent { color:var(--accent); border-color:#35557c; }
.controls { display:flex; align-items:center; gap:8px; }
select, button { background:#16202d; color:var(--text); border:1px solid var(--border); border-radius:8px; padding:6px 10px; font-size:13px; cursor:pointer; }
button.active { border-color:var(--accent); color:var(--accent); }
.cards { display:grid; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:12px; margin-bottom:20px; }
.card { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:14px 16px; }
.card-title { font-size:12px; color:var(--muted); text-transform:uppercase; letter-spacing:0.04em; }
.card-value { font-size:24px; font-weight:700; margin:4px 0; }
.card-sub { font-size:12px; color:var(--muted); }
.tone-good .card-value { color:var(--good); }
.tone-warn .card-value { color:var(--warn); }
.tone-bad .card-value { color:var(--bad); }
.panel { background:var(--card); border:1px solid var(--border); border-radius:12px; padding:16px; margin-bottom:18px; }
.panel-head { display:flex; justify-content:space-between; align-items:center; gap:12px; flex-wrap:wrap; margin-bottom:10px; }
.grid-2 { display:grid; grid-template-columns:2fr 1fr; gap:16px; }
@media (max-width: 900px) { .grid-2 { grid-template-columns:1fr; } }
.chart-svg { width:100%; height:auto; display:block; margin-bottom:12px; }
.svg-label { fill:var(--muted); font-size:11px; font-family: ui-monospace, SFMono-Regular, monospace; }
.svg-val { fill:var(--text); font-size:11px; font-family: ui-monospace, SFMono-Regular, monospace; }
.bar-track { fill:#192230; }
.bar-ok { fill:var(--good); stroke:var(--good); }
.bar-warn { fill:var(--warn); }
.bar-over { fill:var(--bad); stroke:var(--bad); }
.bar-muted { fill:#526478; }
.budget-line { stroke:var(--accent); stroke-width:1.5; stroke-dasharray:3 3; }
.dot-keep { fill:var(--good); }
.dot-revert { fill:var(--bad); }
table { width:100%; border-collapse:collapse; font-size:12.5px; }
th, td { text-align:left; padding:7px 8px; border-bottom:1px solid var(--border); vertical-align:top; }
th { color:var(--muted); font-weight:600; font-size:11px; text-transform:uppercase; }
.mono { font-family: ui-monospace, SFMono-Regular, monospace; }
.num { text-align:right; font-variant-numeric: tabular-nums; font-family: ui-monospace, SFMono-Regular, monospace; }
.badge { display:inline-block; border-radius:6px; padding:2px 7px; font-size:11px; font-weight:600; }
.badge.good { color:#062d26; background:var(--good); }
.badge.warn { color:#2d1a02; background:var(--warn); }
.badge.bad { color:#340808; background:var(--bad); }
.badge.neutral { color:var(--text); background:#273549; }
.kv-row { display:flex; justify-content:space-between; padding:8px 0; border-bottom:1px solid var(--border); font-size:13px; }
.kv-key { color:var(--muted); }
`;

/** Renders a self-contained, offline-safe HTML Performance Dashboard for `snapshot`. */
export function renderPerfDashboardHtml(snapshot: PerfDashboardSnapshot): string {
  const safeJson = serializeJsonForScript(snapshot);
  const title = `Arcward Performance Dashboard (${escapeHtml(snapshot.commit)})`;
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <style>${DASHBOARD_CSS}</style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <h1>Arcward Continuous Performance Dashboard</h1>
        <div id="header-meta" class="meta"></div>
      </div>
      <div class="controls">
        <label for="tier-select">Hardware Tier</label>
        <select id="tier-select"><option value="mobile">Mobile WebGPU (960x540)</option><option value="laptop">Laptop iGPU (1080p)</option><option value="desktop">Desktop GPU (1440p)</option><option value="retina">Apple Metal 3 Retina (2429x1518)</option></select>
      </div>
    </header>

    <section id="summary-cards" class="cards"></section>

    <div class="grid-2">
      <section class="panel">
        <h2>WebGPU Pass Utilization vs Hardware Tier Ceiling</h2>
        <div id="gpu-pass-chart"></div>
        <table>
          <thead><tr><th>Pass</th><th class="num">p50</th><th class="num">p95</th><th class="num">Budget</th><th>Verdict</th></tr></thead>
          <tbody id="gpu-pass-body"></tbody>
        </table>
      </section>

      <section class="panel">
        <h2>Cold Boot, Bundle &amp; VRAM</h2>
        <div id="boot-metrics"></div>
      </section>
    </div>

    <section class="panel">
      <h2>WAT/WASM vs JS/TS Decision Harness</h2>
      <div id="wat-chart"></div>
      <table>
        <thead><tr><th>Kernel / Hotspot</th><th>Package</th><th class="num">Pure TS</th><th class="num">WAT/WASM</th><th class="num">Speedup</th><th class="num">Size / N_amortize</th><th>Verdict</th></tr></thead>
        <tbody id="wat-body"></tbody>
      </table>
    </section>
    ${LIFECYCLE_PANEL_HTML}

    <section class="panel">
      <div class="panel-head">
        <h2>Auto-Research Hill-Climbing Experiment Ledger</h2>
        <div class="controls">
          <button type="button" class="active" data-ledger-filter="all">All</button>
          <button type="button" data-ledger-filter="keep">Kept</button>
          <button type="button" data-ledger-filter="reverted">Reverted</button>
        </div>
      </div>
      <div id="ledger-chart"></div>
      <table>
        <thead><tr><th>ID</th><th>Hypothesis</th><th>Metric</th><th class="num">Before -&gt; After</th><th class="num">Delta</th><th>Status</th><th>Gate Reason</th></tr></thead>
        <tbody id="ledger-body"></tbody>
      </table>
    </section>

    <noscript>
      <p>JavaScript is disabled. Open this report in a browser to inspect interactive tier &amp; ledger charts.</p>
    </noscript>
  </div>
  <script id="perf-data" type="application/json">${safeJson}</script>
  <script>${CLIENT_SCRIPT}</script>
</body>
</html>
`;
}

/** Writes the self-contained HTML dashboard to `outPath` (creating parent directories if needed). */
export function writePerfDashboardHtml(outPath: string, snapshot: PerfDashboardSnapshot): string {
  mkdirSync(dirname(outPath), { recursive: true });
  const html = renderPerfDashboardHtml(snapshot);
  writeFileSync(outPath, html, 'utf8');
  return html;
}
