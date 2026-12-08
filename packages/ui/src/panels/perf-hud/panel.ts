// Performance HUD (08): main-thread frame time graph, per-thread and per-pass bars from
// obs histograms, tile counters and memory. Hidden until the backquote key.
import { FRAME_BUDGET_MS, type ObsRecord } from '@arcward/core';
import { h, setText } from '../../dom.ts';
import { formatBytes, formatMs } from '../../format.ts';
import type { Panel } from '../../types.ts';
import { FrameRing } from './frames.ts';
import { type BarRow, groupMetrics, MetricStore } from './metrics.ts';

/** Frames shown in the graph. */
export const GRAPH_FRAMES = 120;
const GRAPH_MAX_MS = 50;

interface PerfMemory {
  usedJSHeapSize: number;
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
  g.fillStyle = 'rgba(255,255,255,0.18)';
  g.fillRect(0, Math.round(y(FRAME_BUDGET_MS.total)), w, Math.max(1, dpr));
  g.fillRect(0, Math.round(y(FRAME_BUDGET_MS.total * 2)), w, Math.max(1, dpr));
  const n = frames.capacity;
  const bw = w / n;
  for (let i = 0; i < frames.length; i++) {
    const ms = frames.at(i);
    g.fillStyle =
      ms > FRAME_BUDGET_MS.total * 2
        ? '#ff6f6f'
        : ms > FRAME_BUDGET_MS.total * 1.1
          ? '#ffb057'
          : '#7fd49a';
    const top = y(ms);
    g.fillRect((n - frames.length + i) * bw, top, Math.max(1, bw - dpr * 0.5), hgt - top);
  }
}

function barsSection(title: string): { root: HTMLElement; grid: HTMLElement } {
  const grid = h('div', { class: 'aw-bars' });
  const root = h('div', {}, h('div', { class: 'aw-sub' }, title), grid);
  return { root, grid };
}

function fillBars(grid: HTMLElement, rows: readonly BarRow[]): void {
  // Rebuilt at most 4 times a second, only while the HUD is open; a handful of nodes.
  const nodes: Node[] = [];
  for (const r of rows) {
    const bar = h('div', { class: 'aw-bar' }, h('i'), h('b'));
    const frac = r.budget > 0 ? r.p95 / r.budget : 0;
    if (frac > 1) bar.classList.add('aw-over');
    else if (frac > 0.8) bar.classList.add('aw-near');
    (bar.firstChild as HTMLElement).style.width = `${Math.min(100, frac * 100)}%`;
    (bar.lastChild as HTMLElement).style.left = `${Math.min(100, (r.p50 / r.budget) * 100)}%`;
    bar.title = `p50 ${formatMs(r.p50)}, p95 ${formatMs(r.p95)}, budget ${formatMs(r.budget)}`;
    nodes.push(
      h('span', { class: 'aw-name', title: r.label }, r.label),
      bar,
      h('span', {}, formatMs(r.p95)),
    );
  }
  grid.replaceChildren(...nodes);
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
    const summary = h('div', { role: 'status', 'aria-live': 'off' });
    const threads = barsSection('Threads');
    const passes = barsSection('GPU passes');
    const phases = barsSection('Render phases');
    const other = h('dl', { class: 'aw-facts' });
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
          if (rows.length > 0) fillBars(section.grid, rows);
        }
        const facts: Node[] = [];
        for (const c of g.counters) {
          facts.push(
            h('dt', {}, c.label),
            h('dd', {}, c.bytes ? formatBytes(c.value) : String(Math.round(c.value))),
          );
        }
        const mem = (performance as Performance & { memory?: PerfMemory }).memory;
        if (mem)
          facts.push(h('dt', {}, 'JS heap (main)'), h('dd', {}, formatBytes(mem.usedJSHeapSize)));
        other.replaceChildren(...facts);
      },
      destroy() {
        stop();
        clearInterval(redraw);
      },
    };
  },
};

export default panel;
