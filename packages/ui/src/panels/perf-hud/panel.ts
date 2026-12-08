// Performance HUD (08): main-thread frame time graph, per-thread and per-pass bars from
// obs histograms, tile counters and memory. Hidden until the backquote key.
import { FRAME_BUDGET_MS, type ObsRecord } from '@arcward/core';
import { h, setAttr, setText } from '../../dom.ts';
import { formatBytes, formatMs } from '../../format.ts';
import type { Panel } from '../../types.ts';
import { FrameRing } from './frames.ts';
import {
  type BarRow,
  type BudgetStatus,
  budgetStatus,
  groupMetrics,
  MetricStore,
} from './metrics.ts';

/** Frames shown in the graph. */
export const GRAPH_FRAMES = 120;
const GRAPH_MAX_MS = 50;

interface PerfMemory {
  usedJSHeapSize: number;
}

const STATUS_META: Record<BudgetStatus, { sym: string; text: string; phrase: string }> = {
  ok: { sym: '✓', text: 'OK', phrase: 'within budget' },
  warn: { sym: '▲', text: 'WARN', phrase: 'near budget' },
  over: { sym: '✕', text: 'OVER', phrase: 'over budget' },
};

interface BarRowDom {
  row: HTMLDivElement;
  name: HTMLSpanElement;
  bar: HTMLDivElement;
  fill: HTMLElement;
  p50: HTMLElement;
  value: HTMLSpanElement;
  badge: HTMLSpanElement;
  badgeSym: HTMLSpanElement;
  badgeTxt: HTMLSpanElement;
  badgeSr: HTMLSpanElement;
  fillPct: string;
  p50Pct: string;
  title: string;
  status: BudgetStatus | null;
}

interface BarsSection {
  root: HTMLElement;
  grid: HTMLElement;
  rows: Map<string, BarRowDom>;
}

interface CounterDom {
  dt: HTMLElement;
  dd: HTMLElement;
}

function drawGraph(canvas: HTMLCanvasElement, frames: FrameRing): void {
  const dpr = globalThis.devicePixelRatio || 1;
  const w = Math.round(canvas.clientWidth * dpr);
  const hgt = Math.round(canvas.clientHeight * dpr);
  if (w === 0 || hgt === 0) return;
  if (canvas.width !== w) canvas.width = w;
  if (canvas.height !== hgt) canvas.height = hgt;
  const g = canvas.getContext('2d');
  if (!g) return;
  g.clearRect(0, 0, w, hgt);
  const y = (ms: number) => hgt - (Math.min(ms, GRAPH_MAX_MS) / GRAPH_MAX_MS) * hgt;
  // Budget lines: 60 fps and 30 fps.
  g.fillStyle = 'rgba(255,255,255,0.22)';
  g.fillRect(0, Math.round(y(FRAME_BUDGET_MS.total)), w, Math.max(1, dpr));
  g.fillRect(0, Math.round(y(FRAME_BUDGET_MS.total * 2)), w, Math.max(1, dpr));
  const n = frames.capacity;
  const bw = w / n;
  for (let i = 0; i < frames.length; i++) {
    const ms = frames.at(i);
    g.fillStyle =
      ms > FRAME_BUDGET_MS.total * 2
        ? '#ff8f8f'
        : ms > FRAME_BUDGET_MS.total * 1.1
          ? '#ffb866'
          : '#86e0a2';
    const top = y(ms);
    g.fillRect((n - frames.length + i) * bw, top, Math.max(1, bw - dpr * 0.5), hgt - top);
  }
}

function barsSection(title: string): BarsSection {
  const grid = h('div', { class: 'aw-bars' });
  const root = h('div', {}, h('div', { class: 'aw-sub' }, title), grid);
  return { root, grid, rows: new Map() };
}

function createBarRow(key: string, label: string): BarRowDom {
  const name = h('span', { class: 'aw-name', title: label }, label);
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
    fillPct: '',
    p50Pct: '',
    title: '',
    status: null,
  };
}

function syncBars(section: BarsSection, rows: readonly BarRow[]): void {
  const { grid, rows: cache } = section;
  const seen = new Set<string>();
  for (const r of rows) seen.add(r.key);
  for (const [key, dom] of cache) {
    if (!seen.has(key)) {
      dom.row.remove();
      cache.delete(key);
    }
  }
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!r) continue;
    let dom = cache.get(r.key);
    if (!dom) {
      dom = createBarRow(r.key, r.label);
      cache.set(r.key, dom);
    }
    const status = budgetStatus(r.p95, r.budget);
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
    const clampedNow = r.budget > 0 ? Math.min(r.budget, Math.max(0, r.p95)) : 0;
    setAttr(dom.bar, 'aria-valuemax', String(r.budget));
    setAttr(dom.bar, 'aria-valuenow', clampedNow.toFixed(2));
    setAttr(dom.bar, 'aria-valuetext', `${p95Text} of ${budgetText} (${meta.phrase})`);
    setText(dom.value, p95Text);
    if (grid.children[i] !== dom.row) {
      grid.insertBefore(dom.row, grid.children[i] ?? null);
    }
  }
}

function syncCounters(
  dl: HTMLElement,
  cache: Map<string, CounterDom>,
  entries: readonly { label: string; text: string }[],
): void {
  const seen = new Set<string>();
  for (const e of entries) seen.add(e.label);
  for (const [label, dom] of cache) {
    if (!seen.has(label)) {
      dom.dt.remove();
      dom.dd.remove();
      cache.delete(label);
    }
  }
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e) continue;
    let dom = cache.get(e.label);
    if (!dom) {
      dom = { dt: h('dt', {}, e.label), dd: h('dd') };
      cache.set(e.label, dom);
    }
    setText(dom.dd, e.text);
    const dtPos = i * 2;
    if (dl.children[dtPos] !== dom.dt) dl.insertBefore(dom.dt, dl.children[dtPos] ?? null);
    const ddPos = dtPos + 1;
    if (dl.children[ddPos] !== dom.dd) dl.insertBefore(dom.dd, dl.children[ddPos] ?? null);
  }
}

const panel: Panel = {
  id: 'perf-hud',
  area: 'top-right',
  order: 20,
  toggled: true,
  mount({ el, invalidate }) {
    const frames = new FrameRing(GRAPH_FRAMES);
    const store = new MetricStore();
    const canvas = h('canvas', { 'aria-hidden': 'true' });
    const summary = h('div', { class: 'aw-hud-summary', role: 'status', 'aria-live': 'off' });
    const threads = barsSection('Threads');
    const passes = barsSection('GPU passes');
    const phases = barsSection('Render phases');
    const other = h('dl', { class: 'aw-facts' });
    const counterCache = new Map<string, CounterDom>();
    const hud = h(
      'div',
      { class: 'aw-hud' },
      h('h2', {}, 'Performance'),
      canvas,
      summary,
      threads.root,
      passes.root,
      phases.root,
      other,
    );
    el.append(hud);

    let raf = 0;
    let last = 0;
    const tick = (t: number) => {
      if (last > 0) frames.push(t - last);
      last = t;
      raf = requestAnimationFrame(tick);
    };
    const start = () => {
      if (raf !== 0) return;
      last = 0;
      raf = requestAnimationFrame(tick);
    };
    const stop = () => {
      cancelAnimationFrame(raf);
      raf = 0;
    };
    // The graph needs a redraw every update pass while shown.
    const redraw = setInterval(() => {
      if (raf !== 0) invalidate();
    }, 250);

    return {
      setVisible(show) {
        if (show) start();
        else stop();
      },
      records(records: readonly ObsRecord[]) {
        store.add(records);
        if (raf !== 0) invalidate();
      },
      render() {
        drawGraph(canvas, frames);
        const s = frames.stats();
        setText(
          summary,
          s.count === 0
            ? 'Main thread: measuring'
            : `Main thread ${formatMs(s.mean)} avg, ${Math.round(1000 / s.mean)} fps, worst ${formatMs(s.max)}`,
        );
        const now = Date.now();
        const g = groupMetrics(store, now);
        for (const [section, rows] of [
          [threads, g.threads],
          [passes, g.passes],
          [phases, g.phases],
        ] as const) {
          section.root.hidden = rows.length === 0;
          syncBars(section, rows);
        }
        const entries: { label: string; text: string }[] = g.counters.map((c) => ({
          label: c.label,
          text: c.bytes ? formatBytes(c.value) : String(Math.round(c.value)),
        }));
        const mem = (performance as Performance & { memory?: PerfMemory }).memory;
        if (mem) entries.push({ label: 'JS heap (main)', text: formatBytes(mem.usedJSHeapSize) });
        other.hidden = entries.length === 0;
        syncCounters(other, counterCache, entries);
      },
      destroy() {
        stop();
        clearInterval(redraw);
      },
    };
  },
};

export default panel;
