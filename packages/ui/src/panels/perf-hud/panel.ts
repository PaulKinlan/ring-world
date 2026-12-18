// Performance HUD (08): main-thread frame time graph, per-thread and per-pass bars from
// obs histograms, click-to-inspect sparkline overlay, 1-click JSON export (#288), tile counters
// and memory. Hidden until the backquote key.
import { FRAME_BUDGET_MS, type ObsRecord, type Quality } from '@arcward/core';
import { h, setAttr, setText } from '../../dom.ts';
import { formatBytes, formatMs } from '../../format.ts';
import type { Panel, UiApi, UiQualityInfo } from '../../types.ts';
import { FrameRing } from './frames.ts';
import {
  type BarRow,
  type BudgetStatus,
  buildPerfSnapshot,
  groupMetrics,
  histKey,
  MetricStore,
} from './metrics.ts';
import { formatBackingResolution } from './quality.ts';

/** Frames shown in the graph. */
export const GRAPH_FRAMES = 120;
const GRAPH_MAX_MS = 50;
const QUALITY_TIERS: readonly { readonly id: Quality; readonly label: string }[] = [
  { id: 'high', label: 'High' },
  { id: 'low', label: 'Low' },
];

interface PerfMemory {
  usedJSHeapSize: number;
}

const STATUS_META: Record<BudgetStatus, { sym: string; text: string; phrase: string }> = {
  ok: { sym: '✓', text: 'OK', phrase: 'within budget' },
  warn: { sym: '▲', text: 'WARN', phrase: 'near budget' },
  over: { sym: '✕', text: 'OVER', phrase: 'over budget' },
};

export const PERF_HUD_STYLE_ID = 'aw-perf-hud-style';

export const PERF_HUD_CSS = `
.aw-hud { width: min(26.5em, calc(100dvw - 24px)); font-size: 0.92em; }
.aw-hud-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  margin-bottom: 0.45em;
}
/* Panel styles live in <head>, before the host's generic .aw-panel h2 rule. */
.aw-panel .aw-hud-head h2 { margin: 0; }
.aw-ui .aw-hud-copy {
  font-size: 0.82em;
  padding: 0.16em 0.58em;
  min-height: max(24px, 1.8em);
  white-space: nowrap;
}
.aw-hud-quality {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  margin-bottom: 0.4em;
}
.aw-hud-res {
  font-variant-numeric: tabular-nums;
  font-size: 0.86em;
  color: var(--aw-dim);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-hud-tier {
  display: inline-flex;
  gap: 0.25em;
  flex-shrink: 0;
}
.aw-ui .aw-hud-tier button {
  font-size: 0.8em;
  padding: 0.14em 0.52em;
  min-height: max(24px, 1.75em);
}
.aw-hud canvas { display: block; width: 100%; height: 54px; }
.aw-hud-summary { margin-top: 0.28em; color: var(--aw-text); }
.aw-hud-inspect { margin-top: 0.2em; color: var(--aw-dim); font-size: 0.86em; }
.aw-hud-inspect[hidden] { display: none; }
.aw-bars { display: flex; flex-direction: column; gap: 0.28em; margin-top: 0.35em; }
.aw-bar-row {
  display: grid;
  grid-template-columns: 6.2em 1fr 4.4em 4.6em;
  gap: 0.45em;
  align-items: center;
  cursor: pointer;
  border-radius: var(--aw-control-radius);
}
.aw-bar-row.aw-selected { background: rgb(255 255 255 / 0.06); }
.aw-ui .aw-bar-row .aw-name {
  background: transparent;
  border-color: transparent;
  padding: 0.14em 0.35em;
  min-height: max(24px, 1.75em);
  min-width: 24px;
  font-weight: 400;
  text-align: start;
  color: var(--aw-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-ui .aw-bar-row .aw-name:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.10);
  border-color: var(--aw-line);
  color: var(--aw-text);
}
.aw-ui .aw-bar-row .aw-name[aria-pressed="true"] {
  color: var(--aw-text);
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  font-weight: 600;
}
.aw-bar-val { text-align: end; white-space: nowrap; }
.aw-bar {
  position: relative;
  height: 9px;
  background: rgb(255 255 255 / 0.10);
  border: 1px solid rgb(255 255 255 / 0.16);
  border-radius: 3px;
  overflow: hidden;
}
.aw-bar > i { position: absolute; inset: 0 auto 0 0; background: var(--aw-good); }
.aw-bar > b { position: absolute; top: 0; bottom: 0; width: 2px; background: #ffffff; opacity: 0.9; }
.aw-bar.aw-over > i { background: var(--aw-bad); }
.aw-bar.aw-near > i { background: var(--aw-warn); }
.aw-panel.aw-p-perf-hud[hidden],
html.aw-clean .aw-panel.aw-p-perf-hud,
body.aw-clean .aw-panel.aw-p-perf-hud,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-perf-hud,
.aw-ui.aw-clean .aw-panel.aw-p-perf-hud,
.aw-clean .aw-panel.aw-p-perf-hud {
  display: none;
}
.aw-p-perf-hud button:focus-visible,
.aw-p-perf-hud input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-perf-hud,
  .aw-p-perf-hud * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-perf-hud,
  .aw-p-perf-hud .aw-hud,
  .aw-p-perf-hud .aw-hud-inspect,
  .aw-p-perf-hud .aw-bar,
  .aw-p-perf-hud .aw-badge {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-perf-hud .aw-bar > i {
    background: Highlight;
  }
  .aw-p-perf-hud .aw-bar > b {
    background: CanvasText;
    opacity: 1;
  }
  .aw-p-perf-hud .aw-bar-row.aw-selected .aw-name {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-perf-hud button,
  .aw-p-perf-hud button:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-perf-hud button[aria-pressed="true"],
  .aw-p-perf-hud button[aria-pressed="true"]:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-perf-hud button:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-perf-hud input.aw-link {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-p-perf-hud input.aw-link::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-p-perf-hud button:focus-visible,
  .aw-p-perf-hud input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(PERF_HUD_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = PERF_HUD_STYLE_ID;
  style.textContent = PERF_HUD_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(PERF_HUD_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function releaseControlsForOverlay(api: UiApi, doc: Document): void {
  try {
    if (api.exitPointerLock) {
      api.exitPointerLock();
    } else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
  } catch {
    // ignore pointer lock exit failures
  }
  try {
    api.releaseGameInput?.();
  } catch {
    // ignore game input release failures
  }
}

interface BarRowDom {
  row: HTMLDivElement;
  name: HTMLButtonElement;
  bar: HTMLDivElement;
  fill: HTMLElement;
  p50: HTMLElement;
  value: HTMLSpanElement;
  badge: HTMLSpanElement;
  badgeSym: HTMLSpanElement;
  badgeTxt: HTMLSpanElement;
  badgeSr: HTMLSpanElement;
  label: string;
  p50Ms: number;
  p95Ms: number;
  budgetMs: number;
  fillPct: string;
  p50Pct: string;
  title: string;
  valText: string;
  budgetStr: string;
  clampedStr: string;
  valuetext: string;
  status: BudgetStatus | null;
  selected: boolean;
  stamp: number;
}

interface BarsSection {
  root: HTMLElement;
  grid: HTMLElement;
  rows: Map<string, BarRowDom>;
}

interface CounterDom {
  dt: HTMLElement;
  dd: HTMLElement;
  text: string;
  stamp: number;
}

function drawGraph(
  canvas: HTMLCanvasElement,
  frames: FrameRing,
  cssWidth: number,
  cssHeight: number,
  warmCtx: () => CanvasRenderingContext2D | null,
  selectedRing: FrameRing | null,
  selectedBudgetMs: number,
): void {
  const rawDpr = globalThis.devicePixelRatio;
  const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1;
  if (!Number.isFinite(cssWidth) || !Number.isFinite(cssHeight)) return;
  const w = Math.round(cssWidth * dpr);
  const hgt = Math.round(cssHeight * dpr);
  if (w <= 0 || hgt <= 0) return;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== hgt) canvas.height = hgt;
  const g = warmCtx();
  if (!g) return;
  g.clearRect(0, 0, w, hgt);
  const safeBudgetMs =
    Number.isFinite(selectedBudgetMs) && selectedBudgetMs > 0 ? selectedBudgetMs : 0;
  const hasOverlay = selectedRing !== null && selectedRing.length > 0;
  const y = (ms: number) => hgt - (Math.min(ms, GRAPH_MAX_MS) / GRAPH_MAX_MS) * hgt;
  // Budget lines: 60 fps and 30 fps.
  g.fillStyle = 'rgba(255,255,255,0.22)';
  g.fillRect(0, Math.round(y(FRAME_BUDGET_MS.total)), w, Math.max(1, dpr));
  g.fillRect(0, Math.round(y(FRAME_BUDGET_MS.total * 2)), w, Math.max(1, dpr));
  const n = frames.capacity;
  const bw = w / n;
  const barW = Math.max(1, bw - dpr * 0.5);
  let lastStyle = '';
  g.globalAlpha = hasOverlay ? 0.38 : 1;
  for (let i = 0; i < frames.length; i++) {
    const ms = frames.at(i);
    if (!Number.isFinite(ms)) continue;
    const style =
      ms > FRAME_BUDGET_MS.total * 2
        ? '#ff8f8f'
        : ms > FRAME_BUDGET_MS.total * 1.1
          ? '#ffb866'
          : '#86e0a2';
    if (style !== lastStyle) {
      g.fillStyle = style;
      lastStyle = style;
    }
    const top = y(ms);
    g.fillRect((n - frames.length + i) * bw, top, barW, hgt - top);
  }
  g.globalAlpha = 1;

  if (hasOverlay && selectedRing) {
    const { max: ringMax } = selectedRing.stats();
    const scaleMax = Math.max(safeBudgetMs > 0 ? safeBudgetMs * 1.4 : 1, ringMax * 1.15, 0.5);
    const py = (ms: number) =>
      Math.max(dpr, Math.min(hgt - dpr, hgt - (Math.min(ms, scaleMax) / scaleMax) * hgt));
    if (safeBudgetMs > 0) {
      g.fillStyle = 'rgba(124, 196, 255, 0.45)';
      g.fillRect(0, Math.round(py(safeBudgetMs)), w, Math.max(1, dpr));
    }
    g.strokeStyle = '#7cc4ff';
    g.lineWidth = Math.max(1.5, dpr * 1.5);
    g.beginPath();
    const count = selectedRing.length;
    const offset = selectedRing.capacity - count;
    let lastX = 0;
    let lastY = 0;
    for (let i = 0; i < count; i++) {
      const px = (offset + i + 0.5) * bw;
      const sy = py(selectedRing.at(i));
      if (i === 0) g.moveTo(px, sy);
      else g.lineTo(px, sy);
      lastX = px;
      lastY = sy;
    }
    if (count > 1) g.stroke();
    g.fillStyle = '#7cc4ff';
    g.beginPath();
    g.arc(lastX, lastY, Math.max(2, dpr * 2), 0, Math.PI * 2);
    g.fill();
  }
}

function barsSection(title: string): BarsSection {
  const grid = h('div', { class: 'aw-bars' });
  const root = h('div', {}, h('div', { class: 'aw-sub' }, title), grid);
  return { root, grid, rows: new Map() };
}

function createBarRow(
  key: string,
  label: string,
  onSelect: (metricKey: string) => void,
): BarRowDom {
  const name = h(
    'button',
    {
      type: 'button',
      class: 'aw-name',
      'aria-pressed': 'false',
      title: `Inspect ${label} sparkline`,
    },
    label,
  );
  const fill = h('i');
  const p50 = h('b');
  const bar = h(
    'div',
    {
      class: 'aw-bar',
      role: 'meter',
      'aria-label': label,
      'aria-valuemin': '0',
    },
    fill,
    p50,
  );
  const value = h('span', { class: 'aw-bar-val' });
  const badgeSym = h('span', { class: 'aw-badge-sym', 'aria-hidden': 'true' });
  const badgeTxt = h('span', { class: 'aw-badge-txt' });
  const badgeSr = h('span', { class: 'aw-sr-only' });
  const badge = h('span', { class: 'aw-badge' }, badgeSym, badgeTxt, badgeSr);
  const row = h(
    'div',
    { class: 'aw-bar-row', 'data-metric': label, 'data-key': key },
    name,
    bar,
    value,
    badge,
  );
  row.addEventListener('click', () => {
    onSelect(row.dataset.key ?? key);
  });
  return {
    row,
    name,
    bar,
    fill,
    p50,
    value,
    badge,
    badgeSym,
    badgeTxt,
    badgeSr,
    label,
    p50Ms: 0,
    p95Ms: 0,
    budgetMs: 0,
    fillPct: '',
    p50Pct: '',
    title: '',
    valText: '',
    budgetStr: '',
    clampedStr: '',
    valuetext: '',
    status: null,
    selected: false,
    stamp: 0,
  };
}

let nextSyncStamp = 0;

function syncBars(
  section: BarsSection,
  rows: readonly BarRow[],
  selectedKey: string | null,
  onSelect: (metricKey: string) => void,
): void {
  const { grid, rows: cache } = section;
  const stamp = ++nextSyncStamp;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    let dom = cache.get(r.key);
    if (!dom) {
      dom = createBarRow(r.key, r.label, onSelect);
      cache.set(r.key, dom);
    }
    dom.stamp = stamp;
    dom.p50Ms = r.p50;
    dom.p95Ms = r.p95;
    dom.budgetMs = r.budget;
    const isSelected = r.key === selectedKey;
    if (dom.selected !== isSelected) {
      dom.selected = isSelected;
      dom.row.classList.toggle('aw-selected', isSelected);
      dom.name.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    }
    const status = r.status;
    const meta = STATUS_META[status];
    if (dom.status !== status) {
      dom.status = status;
      dom.bar.classList.toggle('aw-over', status === 'over');
      dom.bar.classList.toggle('aw-near', status === 'warn');
      dom.badge.dataset.status = status;
      setText(dom.badgeSym, meta.sym);
      setText(dom.badgeTxt, meta.text);
      setText(dom.badgeSr, ` (${meta.phrase})`);
    }
    const frac = r.budget > 0 ? r.p95 / r.budget : 0;
    const fillPct = `${Math.min(100, Math.max(0, frac * 100)).toFixed(1)}%`;
    if (dom.fillPct !== fillPct) {
      dom.fillPct = fillPct;
      dom.fill.style.width = fillPct;
    }
    const p50Frac = r.budget > 0 ? r.p50 / r.budget : 0;
    const p50Pct = `${Math.min(100, Math.max(0, p50Frac * 100)).toFixed(1)}%`;
    if (dom.p50Pct !== p50Pct) {
      dom.p50Pct = p50Pct;
      dom.p50.style.left = p50Pct;
    }
    const p95Text = formatMs(r.p95);
    const budgetText = formatMs(r.budget);
    const title = `p50 ${formatMs(r.p50)}, p95 ${p95Text}, budget ${budgetText} (${meta.phrase})`;
    if (dom.title !== title) {
      dom.title = title;
      dom.bar.title = title;
    }
    const budgetStr = String(r.budget);
    if (dom.budgetStr !== budgetStr) {
      dom.budgetStr = budgetStr;
      dom.bar.setAttribute('aria-valuemax', budgetStr);
    }
    const clampedNow = r.budget > 0 ? Math.min(r.budget, Math.max(0, r.p95)) : 0;
    const clampedStr = clampedNow.toFixed(2);
    if (dom.clampedStr !== clampedStr) {
      dom.clampedStr = clampedStr;
      dom.bar.setAttribute('aria-valuenow', clampedStr);
    }
    const valuetext = `${p95Text} of ${budgetText} (${meta.phrase})`;
    if (dom.valuetext !== valuetext) {
      dom.valuetext = valuetext;
      dom.bar.setAttribute('aria-valuetext', valuetext);
    }
    if (dom.valText !== p95Text) {
      dom.valText = p95Text;
      dom.value.textContent = p95Text;
    }
    if (grid.children[i] !== dom.row) {
      grid.insertBefore(dom.row, grid.children[i] ?? null);
    }
  }
  if (cache.size > rows.length) {
    for (const [key, dom] of cache) {
      if (dom.stamp !== stamp) {
        dom.row.remove();
        cache.delete(key);
      }
    }
  }
}

function syncCounters(
  dl: HTMLElement,
  cache: Map<string, CounterDom>,
  entries: readonly { label: string; text: string }[],
): void {
  const stamp = ++nextSyncStamp;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e) continue;
    let dom = cache.get(e.label);
    if (!dom) {
      dom = { dt: h('dt', {}, e.label), dd: h('dd'), text: '', stamp };
      cache.set(e.label, dom);
    }
    dom.stamp = stamp;
    if (dom.text !== e.text) {
      dom.text = e.text;
      dom.dd.textContent = e.text;
    }
    const dtPos = i * 2;
    if (dl.children[dtPos] !== dom.dt) dl.insertBefore(dom.dt, dl.children[dtPos] ?? null);
    const ddPos = dtPos + 1;
    if (dl.children[ddPos] !== dom.dd) dl.insertBefore(dom.dd, dl.children[ddPos] ?? null);
  }
  if (cache.size > entries.length) {
    for (const [label, dom] of cache) {
      if (dom.stamp !== stamp) {
        dom.dt.remove();
        dom.dd.remove();
        cache.delete(label);
      }
    }
  }
}

const panel: Panel = {
  id: 'perf-hud',
  area: 'top-right',
  order: 20,
  toggled: true,
  mount({ api, state, el, toast, invalidate }) {
    const doc = el.ownerDocument;
    const frames = new FrameRing(GRAPH_FRAMES);
    const store = new MetricStore();
    const copyBtn = h(
      'button',
      { type: 'button', class: 'aw-hud-copy', title: 'Copy performance snapshot JSON' },
      'Copy JSON',
    );
    const head = h('div', { class: 'aw-hud-head' }, h('h2', {}, 'Performance'), copyBtn);

    const safeToast = (msg: string): void => {
      try {
        toast(msg);
      } catch {
        // ignore toast callback failures
      }
    };
    const safeInvalidate = (): void => {
      try {
        invalidate();
      } catch {
        // ignore invalidation callback failures
      }
    };
    const safeGetQualityInfo = (): UiQualityInfo | null => {
      try {
        return api.getQualityInfo?.() ?? null;
      } catch {
        return null;
      }
    };
    let qualityInfo: UiQualityInfo | null = safeGetQualityInfo();
    let lastResText = '';
    let lastTier: Quality | null = null;
    let resBadge: HTMLSpanElement | null = null;
    const tierButtons: { readonly id: Quality; readonly btn: HTMLButtonElement }[] = [];
    let qualityRow: HTMLDivElement | null = null;

    const syncQualityDom = () => {
      if (!resBadge) return;
      const text = formatBackingResolution(qualityInfo);
      if (lastResText !== text) {
        lastResText = text;
        setText(resBadge, text);
      }
      const activeTier = qualityInfo?.quality ?? null;
      if (lastTier !== activeTier) {
        lastTier = activeTier;
        for (const entry of tierButtons) {
          setAttr(entry.btn, 'aria-pressed', String(activeTier === entry.id));
        }
      }
    };

    if (api.getQualityInfo || api.subscribeQuality || api.setQuality) {
      resBadge = h('span', {
        class: 'aw-hud-res',
        'data-role': 'quality-res',
        'aria-live': 'off',
        title: 'Active WebGPU backing framebuffer resolution and quality tier',
      });
      const qualityChildren: HTMLElement[] = [resBadge];
      if (api.setQuality) {
        const setQuality = api.setQuality;
        const group = h(
          'div',
          { class: 'aw-hud-tier', role: 'group', 'aria-label': 'Render quality' },
          ...QUALITY_TIERS.map((tier) => {
            const btn = h(
              'button',
              {
                type: 'button',
                'data-quality': tier.id,
                'aria-pressed': 'false',
                title: `Switch render quality to ${tier.label} (?q=${tier.id})`,
              },
              tier.label,
            );
            btn.addEventListener('click', (e) => {
              if (destroyed) return;
              if (e.detail > 0) btn.blur();
              const prevTier = qualityInfo?.quality;
              if (prevTier === tier.id) return;
              try {
                setQuality(tier.id);
              } catch {
                // ignore host quality callback failures
              }
              if (qualityInfo?.quality === prevTier) {
                qualityInfo = qualityInfo
                  ? { ...qualityInfo, quality: tier.id }
                  : { quality: tier.id, width: 0, height: 0, dpr: 1 };
                syncQualityDom();
              }
              safeToast(`Render quality · ${tier.label}`);
            });
            tierButtons.push({ id: tier.id, btn });
            return btn;
          }),
        );
        qualityChildren.push(group);
      }
      qualityRow = h(
        'div',
        { class: 'aw-hud-quality', 'data-role': 'quality-bar' },
        ...qualityChildren,
      );
      syncQualityDom();
    }

    const canvas = h('canvas', { 'aria-hidden': 'true' });
    const summary = h('div', { class: 'aw-hud-summary', role: 'status', 'aria-live': 'off' });
    const inspect = h('div', { class: 'aw-hud-inspect', hidden: true });
    // Shown only when clipboard refuses: a selectable box so JSON can still be copied by hand.
    const copyBox = h('input', {
      type: 'text',
      readonly: true,
      class: 'aw-link',
      'aria-label': 'Performance snapshot JSON',
      hidden: true,
    });
    const threads = barsSection('Threads');
    const passes = barsSection('GPU passes');
    const phases = barsSection('Render phases');
    const other = h('dl', { class: 'aw-facts' });
    const counterCache = new Map<string, CounterDom>();
    const hud = h(
      'div',
      { class: 'aw-hud' },
      head,
      ...(qualityRow ? [qualityRow] : []),
      canvas,
      summary,
      inspect,
      copyBox,
      threads.root,
      passes.root,
      phases.root,
      other,
    );
    el.append(hud);

    let raf = 0;
    let last = 0;
    let visible = false;
    let styleAcquired = false;
    let destroyed = false;
    const ensureStyle = () => {
      if (destroyed || styleAcquired) return;
      styleAcquired = true;
      acquireStyle(doc);
    };
    let unsubQuality: (() => void) | undefined;
    try {
      unsubQuality = api.subscribeQuality?.((info) => {
        if (destroyed) return;
        qualityInfo = info;
        syncQualityDom();
      });
    } catch {
      unsubQuality = undefined;
    }
    let redraw: ReturnType<typeof setInterval> | undefined;
    let copyResetTimer: ReturnType<typeof setTimeout> | undefined;
    let cssWidth = 0;
    let cssHeight = 0;
    let ctx2d: CanvasRenderingContext2D | null = null;
    let storeDirty = true;
    let nextPruneAt = Number.POSITIVE_INFINITY;
    let lastSummaryText = '';
    let lastInspectText = '';
    let baseCounterEntries: { label: string; text: string }[] = [];

    let selectedKey: string | null = null;
    let selectedRing: FrameRing | null = null;
    let selectedLabel = '';
    let selectedP50Ms = 0;
    let selectedBudgetMs = 0;

    // Prefer CPU raster for this small graph: GPU raster can block the main thread
    // behind seconds of SwiftShader work, delaying input and shard delivery (#7156).
    const warmCtx = () => (ctx2d ??= canvas.getContext('2d', { willReadFrequently: true }));

    const updateInspectLine = () => {
      if (selectedKey === null || !selectedRing || selectedRing.length === 0) {
        if (!inspect.hidden) inspect.hidden = true;
        if (lastInspectText !== '') {
          lastInspectText = '';
          inspect.textContent = '';
        }
        return;
      }
      const n = selectedRing.length;
      const latest = selectedRing.at(n - 1);
      const budgetSuffix = selectedBudgetMs > 0 ? ` · budget ${formatMs(selectedBudgetMs)}` : '';
      const text = `Inspecting ${selectedLabel}: p95 ${formatMs(latest)} · p50 ${formatMs(selectedP50Ms)}${budgetSuffix} (${n} ${n === 1 ? 'sample' : 'samples'})`;
      if (inspect.hidden) inspect.hidden = false;
      if (lastInspectText !== text) {
        lastInspectText = text;
        inspect.textContent = text;
      }
    };

    const syncSelectionDom = () => {
      for (const section of [threads, passes, phases] as const) {
        for (const [k, dom] of section.rows) {
          const isSelected = k === selectedKey;
          if (dom.selected !== isSelected) {
            dom.selected = isSelected;
            dom.row.classList.toggle('aw-selected', isSelected);
            dom.name.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
          }
          if (isSelected) {
            selectedLabel = dom.label;
            selectedP50Ms = dom.p50Ms;
            selectedBudgetMs = dom.budgetMs;
          }
        }
      }
      updateInspectLine();
    };

    const selectMetric = (key: string) => {
      if (destroyed) return;
      if (selectedKey === key) {
        selectedKey = null;
        selectedRing?.clear();
        selectedLabel = '';
        selectedP50Ms = 0;
        selectedBudgetMs = 0;
        syncSelectionDom();
        safeInvalidate();
        return;
      }
      selectedKey = key;
      selectedRing ??= new FrameRing(GRAPH_FRAMES);
      selectedRing.clear();
      for (const section of [threads, passes, phases] as const) {
        const dom = section.rows.get(key);
        if (dom) {
          selectedLabel = dom.label;
          selectedP50Ms = dom.p50Ms;
          selectedBudgetMs = dom.budgetMs;
          selectedRing.push(dom.p95Ms);
          break;
        }
      }
      if (selectedRing.length === 0) {
        const entry = store.hists.get(key);
        if (entry) {
          selectedLabel = entry.n;
          selectedP50Ms = entry.p50;
          selectedRing.push(entry.p95);
        }
      }
      syncSelectionDom();
      safeInvalidate();
    };

    copyBox.addEventListener('blur', () => {
      if (!destroyed) copyBox.hidden = true;
    });
    copyBox.addEventListener('keydown', (e) => {
      if (destroyed || e.isComposing || e.keyCode === 229 || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      copyBox.hidden = true;
      try {
        copyBtn.focus();
      } catch {
        // ignore focus restoration failures
      }
    });
    copyBtn.addEventListener('click', async () => {
      if (destroyed) return;
      const mem = (performance as Performance & { memory?: PerfMemory }).memory;
      const json = JSON.stringify(
        buildPerfSnapshot(store, state, api, frames, Date.now(), mem?.usedJSHeapSize),
        null,
        2,
      );
      try {
        await (api.copyText ? api.copyText(json) : navigator.clipboard.writeText(json));
        if (destroyed) return;
        copyBox.hidden = true;
        copyBtn.textContent = 'Copied';
        if (copyResetTimer !== undefined) clearTimeout(copyResetTimer);
        copyResetTimer = setTimeout(() => {
          if (!destroyed) copyBtn.textContent = 'Copy JSON';
          copyResetTimer = undefined;
        }, 1500);
        safeToast('Perf JSON copied');
      } catch {
        if (destroyed) return;
        releaseControlsForOverlay(api, doc);
        copyBox.value = json;
        copyBox.hidden = false;
        try {
          copyBox.focus();
          copyBox.select();
        } catch {
          // ignore focus/selection failures on detached inputs
        }
        safeToast('Copy perf JSON from the box');
      }
    });

    // Read graph canvas dimensions asynchronously via ResizeObserver so flush() never forces
    // synchronous style/layout recalculation across newly mounted or mutated panels (#277).
    const ro =
      typeof ResizeObserver === 'function'
        ? new ResizeObserver((entries) => {
            if (destroyed) return;
            const entry = entries[entries.length - 1];
            if (!entry) return;
            const w = Math.round(entry.contentRect.width);
            const hgt = Math.round(entry.contentRect.height);
            if (
              !Number.isFinite(w) ||
              !Number.isFinite(hgt) ||
              (w === cssWidth && hgt === cssHeight)
            )
              return;
            cssWidth = w;
            cssHeight = hgt;
            if (w > 0 && hgt > 0 && visible) {
              warmCtx();
              safeInvalidate();
            }
          })
        : null;
    try {
      ro?.observe(canvas);
    } catch {
      // ignore ResizeObserver attach failures
    }

    const tick = (t: number) => {
      if (destroyed) return;
      if (last > 0) {
        const dt = t - last;
        if (Number.isFinite(dt) && dt > 0) frames.push(dt);
      }
      last = t;
      if (typeof requestAnimationFrame === 'function') {
        raf = requestAnimationFrame(tick);
      }
    };
    const start = () => {
      if (destroyed) return;
      visible = true;
      ensureStyle();
      if (api.getQualityInfo) {
        qualityInfo = safeGetQualityInfo();
        syncQualityDom();
      }
      warmCtx();
      if (raf === 0 && typeof requestAnimationFrame === 'function') {
        last = 0;
        raf = requestAnimationFrame(tick);
      }
      if (redraw === undefined) {
        redraw = setInterval(() => {
          if (visible && !destroyed) safeInvalidate();
        }, 250);
      }
    };
    const stop = () => {
      visible = false;
      if (raf !== 0 && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(raf);
      }
      raf = 0;
      clearInterval(redraw);
      redraw = undefined;
    };

    return {
      setVisible(show) {
        if (destroyed) return;
        if (show) start();
        else stop();
      },
      records(records: readonly ObsRecord[]) {
        if (destroyed || !Array.isArray(records)) return;
        if (selectedKey !== null && selectedRing) {
          for (let i = 0; i < records.length; i++) {
            const r = records[i];
            if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
            const rec = r as unknown as Record<string, unknown>;
            if (
              Object.hasOwn(rec, 'k') &&
              rec.k === 'hist' &&
              Object.hasOwn(rec, 'th') &&
              typeof rec.th === 'string' &&
              Object.hasOwn(rec, 'n') &&
              typeof rec.n === 'string' &&
              histKey(rec.th as ObsRecord['th'], rec.n) === selectedKey &&
              Object.hasOwn(rec, 'p95') &&
              typeof rec.p95 === 'number' &&
              Number.isFinite(rec.p95) &&
              Object.hasOwn(rec, 'p50') &&
              typeof rec.p50 === 'number' &&
              Number.isFinite(rec.p50)
            ) {
              selectedRing.push(rec.p95);
              selectedP50Ms = rec.p50;
            }
          }
        }
        if (!store.add(records)) return;
        storeDirty = true;
        if (visible) safeInvalidate();
      },
      render(changed) {
        if (destroyed || (changed && changed.size > 0)) return;
        ensureStyle();
        const w = ro ? cssWidth : canvas.clientWidth;
        const hgt = ro ? cssHeight : canvas.clientHeight;
        const now = Date.now();
        const mem = (performance as Performance & { memory?: PerfMemory }).memory;
        const needStore = storeDirty || now > nextPruneAt;
        if (needStore) {
          storeDirty = false;
          const g = groupMetrics(store, now);
          nextPruneAt = store.nextPruneTime();
          for (const [section, rows] of [
            [threads, g.threads],
            [passes, g.passes],
            [phases, g.phases],
          ] as const) {
            const empty = rows.length === 0;
            if (section.root.hidden !== empty) section.root.hidden = empty;
            syncBars(section, rows, selectedKey, selectMetric);
            if (selectedKey !== null) {
              const selectedRow = section.rows.get(selectedKey);
              if (selectedRow) {
                selectedLabel = selectedRow.label;
                selectedP50Ms = selectedRow.p50Ms;
                selectedBudgetMs = selectedRow.budgetMs;
              }
            }
          }
          if (selectedKey !== null && !store.hists.has(selectedKey)) {
            selectedKey = null;
            selectedRing?.clear();
          }
          baseCounterEntries = g.counters.map((c) => ({
            label: c.label,
            text: c.bytes ? formatBytes(c.value) : String(Math.round(c.value)),
          }));
        }
        updateInspectLine();
        drawGraph(canvas, frames, w, hgt, warmCtx, selectedRing, selectedBudgetMs);
        const s = frames.stats();
        const fpsText = s.mean > 0 ? `${Math.round(1000 / s.mean)} fps` : '— fps';
        const summaryText =
          s.count === 0
            ? 'Main thread: measuring'
            : `Main thread ${formatMs(s.mean)} avg, ${fpsText}, worst ${formatMs(s.max)}`;
        if (lastSummaryText !== summaryText) {
          lastSummaryText = summaryText;
          summary.textContent = summaryText;
        }
        if (mem) {
          const entries = [
            ...baseCounterEntries,
            { label: 'JS heap (main)', text: formatBytes(mem.usedJSHeapSize) },
          ];
          if (other.hidden) other.hidden = false;
          syncCounters(other, counterCache, entries);
        } else if (needStore) {
          const empty = baseCounterEntries.length === 0;
          if (other.hidden !== empty) other.hidden = empty;
          syncCounters(other, counterCache, baseCounterEntries);
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        try {
          unsubQuality?.();
        } catch {
          // ignore unsubscribe failures
        }
        stop();
        if (copyResetTimer !== undefined) {
          clearTimeout(copyResetTimer);
          copyResetTimer = undefined;
        }
        try {
          ro?.disconnect();
        } catch {
          // ignore ResizeObserver teardown failures
        }
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;
