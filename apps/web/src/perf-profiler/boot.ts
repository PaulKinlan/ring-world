// Lazy runtime for `?flags=perf-profiler`: rolling 300-frame sparkline + live `@arcward/obs`
// GPU pass profiler HUD (`Alt+Shift+O`, capture-phase `Escape` close, WCAG 2.2 AA, zero `innerHTML`,
// `#5106`-compliant CSS, one-click Copy JSON Snapshot, and `window.__arcwardPerfProfiler` hook).
import type { ObsRecord } from '@arcward/core';
import type { Sink } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  buildSparklinePoints,
  FrameProfilerRing,
  formatPerfSnapshotJson,
  PERF_HITCH_THRESHOLD_MS,
  PERF_PROFILER_HOTKEY_CODE,
  type PerfProfilerSnapshot,
} from './model.ts';

const STYLE_ID = 'aw-perf-profiler-style';
const SVG_NS = 'http://www.w3.org/2000/svg';
const SPARK_W = 264;
const SPARK_H = 44;
const SPARK_MAX_MS = 33.4;
const UI_REFRESH_MS = 250;
const MAX_PASS_BARS = 6;

const CSS = `
.aw-pp-root {
  position: fixed;
  left: 12px;
  bottom: 52px;
  z-index: 12;
  font: 12px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #f1f5f9;
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
}
body:has(.aw-ui.aw-clean) .aw-pp-root,
.aw-clean .aw-pp-root {
  display: none;
}
.aw-pp-pill {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: rgba(10, 14, 22, 0.88);
  color: #f8fafc;
  padding: 5px 10px;
  font: inherit;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.aw-pp-pill:hover {
  border-color: rgba(56, 189, 248, 0.85);
}
.aw-pp-pill:focus-visible,
.aw-pp-btn:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-pp-card {
  width: 288px;
  border: 1px solid rgba(148, 163, 184, 0.42);
  border-radius: 10px;
  background: rgba(9, 13, 21, 0.94);
  padding: 10px 12px;
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.45);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-pp-card[hidden] {
  display: none;
}
.aw-pp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-pp-title {
  font-weight: 700;
  font-size: 12px;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #e2e8f0;
}
.aw-pp-actions {
  display: inline-flex;
  gap: 4px;
}
.aw-pp-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.4);
  border-radius: 6px;
  background: rgba(30, 41, 59, 0.85);
  color: #f8fafc;
  padding: 3px 7px;
  font: 11px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
  cursor: pointer;
}
.aw-pp-btn:hover {
  border-color: #38bdf8;
}
.aw-pp-stats {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px 8px;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-pp-spark {
  width: 100%;
  height: 44px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.9);
  border: 1px solid rgba(71, 85, 105, 0.45);
  display: block;
}
.aw-pp-passes {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-pp-pass-row {
  display: grid;
  grid-template-columns: 76px 1fr 78px;
  align-items: center;
  gap: 6px;
  font-size: 11px;
}
.aw-pp-bar-track {
  height: 6px;
  border-radius: 3px;
  background: rgba(51, 65, 85, 0.7);
  overflow: hidden;
}
.aw-pp-bar-fill {
  height: 100%;
  background: #38bdf8;
  border-radius: 3px;
}
.aw-pp-bar-fill[data-warn="true"] {
  background: #f59e0b;
}
.aw-pp-status {
  font-size: 11px;
  color: #94a3b8;
  min-height: 14px;
}
@media (forced-colors: active) {
  .aw-pp-pill,
  .aw-pp-card,
  .aw-pp-btn {
    border-color: ButtonText;
    background: Canvas;
    color: CanvasText;
  }
}
`;

let styleRefCount = 0;

function acquireStyle(doc: Document): () => void {
  styleRefCount++;
  let el = doc.getElementById(STYLE_ID);
  if (!el) {
    el = doc.createElement('style');
    el.id = STYLE_ID;
    el.textContent = CSS;
    doc.head?.append(el);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    styleRefCount = Math.max(0, styleRefCount - 1);
    if (styleRefCount === 0) {
      doc.getElementById(STYLE_ID)?.remove();
    }
  };
}

function isCleanViewActive(doc: Document): boolean {
  try {
    return Boolean(
      doc.querySelector('.aw-ui.aw-clean') || doc.documentElement?.classList?.contains('aw-clean'),
    );
  } catch {
    return false;
  }
}

function hasActiveModal(doc: Document): boolean {
  try {
    if (hasOpenModalDialog(doc)) return true;
    if (typeof doc.querySelector !== 'function') return false;
    return doc.querySelector('[aria-modal="true"]:not([hidden])') !== null;
  } catch {
    return false;
  }
}

function isEditableOrRoleTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  try {
    if (isEditableKeyTarget(target)) return true;
    const el = target as { getAttribute?: (name: string) => string | null };
    const role = el.getAttribute?.('role')?.trim().toLowerCase();
    return role === 'textbox' || role === 'searchbox' || role === 'combobox';
  } catch {
    return false;
  }
}

/** Guards `Alt+Shift+O` against IME, repeats, wrong modifiers, editable targets, modals, and Clean View. */
export function shouldIgnorePerfProfilerHotkey(ev: KeyboardEvent, doc: Document): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== PERF_PROFILER_HOTKEY_CODE) return true;
  let composed: EventTarget | undefined;
  try {
    composed = typeof ev.composedPath === 'function' ? ev.composedPath()[0] : undefined;
  } catch {
    composed = undefined;
  }
  let activeEl: EventTarget | null = null;
  try {
    activeEl = (doc?.activeElement as EventTarget | null) ?? null;
  } catch {
    activeEl = null;
  }
  if (
    hasActiveModal(doc) ||
    isEditableOrRoleTarget(ev.target) ||
    isEditableOrRoleTarget(composed) ||
    isEditableOrRoleTarget(activeEl)
  ) {
    return true;
  }
  if (isCleanViewActive(doc)) return true;
  return false;
}

export interface PerfProfilerGlobalApi {
  snapshot(): PerfProfilerSnapshot;
  json(): string;
  toggle(open?: boolean): boolean;
  reset(): void;
}

export interface PerfProfilerController {
  readonly ring: FrameProfilerRing;
  snapshot(): PerfProfilerSnapshot;
  setOpen(open: boolean): void;
  stop(): void;
}

export interface AttachPerfProfilerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly copyText?: (text: string) => Promise<void>;
  readonly nowMs?: () => number;
}

export function attachPerfProfiler(
  app: App,
  opts: AttachPerfProfilerOptions = {},
): PerfProfilerController {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const nowMs = opts.nowMs ?? (() => performance.now());
  const copyText =
    opts.copyText ??
    (async (text: string) => {
      await globalThis.navigator?.clipboard?.writeText(text);
    });

  const ring = new FrameProfilerRing();
  let stopped = false;
  let open = false;
  let rafId = 0;
  let lastFrameMs = -1;
  let lastPaintMs = 0;
  let longTaskObs: PerformanceObserver | null = null;
  const releaseStyle = acquireStyle(doc);

  const currentRingName = () => app.address?.ring ?? 'unknown';

  // Register live @arcward/obs sink on app.hub so GPU pass & render.frame histograms stream in.
  const obsSink: Sink = {
    name: 'perf-profiler',
    write(records: readonly ObsRecord[]) {
      if (stopped) return;
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec) ring.recordObsRecord(rec);
      }
    },
  };
  app.hub?.addSink?.(obsSink);

  // Optional PerformanceObserver('longtask') fallback when supported by the browser.
  if (typeof PerformanceObserver === 'function') {
    try {
      const po = new PerformanceObserver((list) => {
        if (stopped) return;
        for (const entry of list.getEntries()) {
          ring.recordLongTask(entry.duration);
        }
      });
      po.observe({ type: 'longtask', buffered: true });
      longTaskObs = po;
    } catch {
      longTaskObs = null;
    }
  }

  // Build compact WCAG 2.2 AA zero-innerHTML UI.
  const root = doc.createElement('section');
  root.className = 'aw-pp-root';
  root.dataset.panel = 'perf-profiler';
  root.setAttribute('aria-label', 'Frame-Time and GPU Pass Profiler');

  const card = doc.createElement('div');
  card.className = 'aw-pp-card';
  card.hidden = true;

  const head = doc.createElement('div');
  head.className = 'aw-pp-head';
  const title = doc.createElement('span');
  title.className = 'aw-pp-title';
  title.textContent = 'Perf Profiler';

  const actions = doc.createElement('div');
  actions.className = 'aw-pp-actions';

  const copyBtn = doc.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'aw-pp-btn';
  copyBtn.textContent = 'Copy JSON';

  const resetBtn = doc.createElement('button');
  resetBtn.type = 'button';
  resetBtn.className = 'aw-pp-btn';
  resetBtn.textContent = 'Reset';

  const closeBtn = doc.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'aw-pp-btn';
  closeBtn.textContent = '×';
  closeBtn.setAttribute('aria-label', 'Close Perf Profiler (Escape)');

  actions.append(copyBtn, resetBtn, closeBtn);
  head.append(title, actions);

  const statsGrid = doc.createElement('div');
  statsGrid.className = 'aw-pp-stats';
  const statP50 = doc.createElement('span');
  const statP95 = doc.createElement('span');
  const statP99 = doc.createElement('span');
  const statWorst = doc.createElement('span');
  const statHitches = doc.createElement('span');
  const statGpu = doc.createElement('span');
  statsGrid.append(statP50, statP95, statP99, statWorst, statHitches, statGpu);

  const sparkSvg = doc.createElementNS(SVG_NS, 'svg');
  sparkSvg.setAttribute('class', 'aw-pp-spark');
  sparkSvg.setAttribute('viewBox', `0 0 ${SPARK_W} ${SPARK_H}`);
  sparkSvg.setAttribute('aria-hidden', 'true');

  const ref16 = doc.createElementNS(SVG_NS, 'line');
  const y16 = (SPARK_H - (16.67 / SPARK_MAX_MS) * SPARK_H).toFixed(1);
  ref16.setAttribute('x1', '0');
  ref16.setAttribute('x2', String(SPARK_W));
  ref16.setAttribute('y1', y16);
  ref16.setAttribute('y2', y16);
  ref16.setAttribute('stroke', 'rgba(52, 211, 153, 0.35)');
  ref16.setAttribute('stroke-dasharray', '3 3');

  const ref20 = doc.createElementNS(SVG_NS, 'line');
  const y20 = (SPARK_H - (PERF_HITCH_THRESHOLD_MS / SPARK_MAX_MS) * SPARK_H).toFixed(1);
  ref20.setAttribute('x1', '0');
  ref20.setAttribute('x2', String(SPARK_W));
  ref20.setAttribute('y1', y20);
  ref20.setAttribute('y2', y20);
  ref20.setAttribute('stroke', 'rgba(245, 158, 11, 0.4)');
  ref20.setAttribute('stroke-dasharray', '2 2');

  const sparkLine = doc.createElementNS(SVG_NS, 'polyline');
  sparkLine.setAttribute('fill', 'none');
  sparkLine.setAttribute('stroke', '#38bdf8');
  sparkLine.setAttribute('stroke-width', '1.6');
  sparkSvg.append(ref16, ref20, sparkLine);

  const passesBox = doc.createElement('div');
  passesBox.className = 'aw-pp-passes';

  const statusLine = doc.createElement('div');
  statusLine.className = 'aw-pp-status';
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  card.append(head, statsGrid, sparkSvg, passesBox, statusLine);

  const pill = doc.createElement('button');
  pill.type = 'button';
  pill.className = 'aw-pp-pill';
  pill.setAttribute('aria-expanded', 'false');
  pill.textContent = 'Perf · -- fps · Alt+Shift+O';

  root.append(card, pill);
  doc.body?.append(root);

  const renderUi = () => {
    if (stopped) return;
    const snap = ring.snapshot({ ring: currentRingName() });
    const fpsTxt = snap.sampleCount > 0 ? `${Math.round(snap.fpsEst)} fps` : '-- fps';
    pill.textContent = `Perf · ${fpsTxt} · Alt+Shift+O`;
    if (!open) return;

    statP50.textContent = `p50 ${snap.p50Ms.toFixed(1)}ms`;
    statP95.textContent = `p95 ${snap.p95Ms.toFixed(1)}ms`;
    statP99.textContent = `p99 ${snap.p99Ms.toFixed(1)}ms`;
    statWorst.textContent = `max ${snap.worstMs.toFixed(1)}ms`;
    statHitches.textContent = `>20ms ${snap.hitchCount}`;
    statGpu.textContent =
      snap.passes.length > 0 ? `gpu ${snap.gpuSumP50Ms.toFixed(2)}ms` : 'gpu n/a';

    sparkLine.setAttribute(
      'points',
      buildSparklinePoints(snap.sparklineMs, SPARK_W, SPARK_H, SPARK_MAX_MS),
    );

    passesBox.replaceChildren();
    const topPasses = snap.passes.slice(0, MAX_PASS_BARS);
    if (topPasses.length === 0) {
      const empty = doc.createElement('div');
      empty.className = 'aw-pp-status';
      empty.textContent = 'Waiting for GPU pass telemetry…';
      passesBox.append(empty);
    } else {
      const scaleMs = Math.max(4, topPasses[0]?.p50Ms ?? 4);
      for (const p of topPasses) {
        const row = doc.createElement('div');
        row.className = 'aw-pp-pass-row';
        const label = doc.createElement('span');
        label.textContent = p.pass;
        const track = doc.createElement('div');
        track.className = 'aw-pp-bar-track';
        const fill = doc.createElement('div');
        fill.className = 'aw-pp-bar-fill';
        fill.style.width = `${Math.max(4, Math.min(100, (p.p50Ms / scaleMs) * 100)).toFixed(1)}%`;
        if (p.p95Ms >= 4.0) fill.dataset.warn = 'true';
        track.append(fill);
        const val = doc.createElement('span');
        val.textContent = `${p.p50Ms.toFixed(2)}/${p.p95Ms.toFixed(2)}`;
        row.append(label, track, val);
        passesBox.append(row);
      }
    }
  };

  const setOpen = (next: boolean) => {
    if (stopped) return;
    open = Boolean(next);
    card.hidden = !open;
    pill.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) renderUi();
  };

  pill.addEventListener('click', () => setOpen(!open));
  closeBtn.addEventListener('click', () => setOpen(false));
  resetBtn.addEventListener('click', () => {
    ring.reset();
    statusLine.textContent = 'Profiler ring cleared.';
    renderUi();
  });
  copyBtn.addEventListener('click', () => {
    const json = formatPerfSnapshotJson(ring.snapshot({ ring: currentRingName() }));
    void copyText(json).then(
      () => {
        if (!stopped) statusLine.textContent = `Copied JSON (${json.length} B).`;
      },
      () => {
        if (!stopped)
          statusLine.textContent = 'Clipboard unavailable; use __arcwardPerfProfiler.json().';
      },
    );
  });

  // Isolate internal button/control keydowns from leaking to sim while keeping Escape & Alt+Shift+O working.
  const onRootKeyDown = (ev: Event) => {
    const ke = ev as KeyboardEvent;
    if (
      ke.code === 'Escape' ||
      (ke.altKey && ke.shiftKey && ke.code === PERF_PROFILER_HOTKEY_CODE)
    ) {
      return;
    }
    ev.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  // Capture-phase keydown handler so Escape closes cleanly even if input capture calls preventDefault(),
  // without stealing Escape from open modal dialogs or already-prevented events.
  const onWinKeyDown = (ev: Event) => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (ke.code === 'Escape' && open) {
      if (ke.defaultPrevented || ke.isComposing || ke.keyCode === 229 || hasActiveModal(doc)) {
        return;
      }
      ke.preventDefault?.();
      setOpen(false);
      pill.focus?.();
      return;
    }
    if (shouldIgnorePerfProfilerHotkey(ke, doc)) return;
    ke.preventDefault?.();
    setOpen(!open);
  };
  win.addEventListener('keydown', onWinKeyDown, true);

  const onRaf = (ts: number) => {
    if (stopped) return;
    const t = Number.isFinite(ts) ? ts : nowMs();
    if (lastFrameMs >= 0) {
      ring.pushFrame(t - lastFrameMs);
    }
    lastFrameMs = t;
    if (t - lastPaintMs >= UI_REFRESH_MS) {
      lastPaintMs = t;
      renderUi();
    }
    if (typeof win.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(onRaf);
    }
  };
  if (typeof win.requestAnimationFrame === 'function') {
    rafId = win.requestAnimationFrame(onRaf);
  }

  const globalApi: PerfProfilerGlobalApi = {
    snapshot: () => ring.snapshot({ ring: currentRingName() }),
    json: () => formatPerfSnapshotJson(ring.snapshot({ ring: currentRingName() })),
    toggle: (next?: boolean) => {
      setOpen(next === undefined ? !open : next);
      return open;
    },
    reset: () => {
      ring.reset();
      renderUi();
    },
  };
  const g = globalThis as { __arcwardPerfProfiler?: PerfProfilerGlobalApi };
  const prevGlobal = g.__arcwardPerfProfiler;
  g.__arcwardPerfProfiler = globalApi;

  return {
    ring,
    snapshot: () => ring.snapshot({ ring: currentRingName() }),
    setOpen,
    stop() {
      if (stopped) return;
      stopped = true;
      if (rafId && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      longTaskObs?.disconnect();
      longTaskObs = null;
      app.hub?.removeSink?.(obsSink);
      win.removeEventListener('keydown', onWinKeyDown, true);
      root.removeEventListener('keydown', onRootKeyDown);
      root.remove();
      releaseStyle();
      if (g.__arcwardPerfProfiler === globalApi) {
        if (prevGlobal === undefined) delete g.__arcwardPerfProfiler;
        else g.__arcwardPerfProfiler = prevGlobal;
      }
    },
  };
}
