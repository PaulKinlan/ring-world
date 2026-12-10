// Lazy runtime for `?flags=perf-profiler`: rolling 300-frame sparkline + live `@arcward/obs`
// GPU pass profiler HUD (`Alt+Shift+O`, capture-phase `Escape` close, WCAG 2.2 AA, zero `innerHTML`,
// `#5106`-compliant CSS, one-click Copy JSON Snapshot, and `window.__arcwardPerfProfiler` hook).
import { absS, deltaPosS, type ObsRecord, type RingPos } from '@arcward/core';
import { createLightSample, dayFractionAt, lightAtInto } from '@arcward/light';
import type { Sink } from '@arcward/obs';
import type { UiCraftState } from '@arcward/ui';
import type { App } from '../app.ts';
import { subscribeCraftTelemetry } from '../craft/bridge.ts';
import {
  hasOpenModalDialog,
  isCleanViewActive,
  isEditableKeyTarget,
  shouldHandlePanelEscape,
} from '../keyboard-guards.ts';
import { buildPerfDeviceInfo, getRecordedAppDeviceState, type PerfDeviceInfo } from './device.ts';
import {
  buildSparklinePoints,
  FrameProfilerRing,
  formatPerfSnapshotJson,
  PERF_HITCH_THRESHOLD_MS,
  PERF_PROFILER_HOTKEY_CODE,
  type PerfCameraMode,
  type PerfProfilerSnapshot,
  type PerfSnapshotEnvironmentInput,
  type PerfSnapshotSceneInput,
} from './model.ts';

const STYLE_ID = 'aw-perf-profiler-style';
const SVG_NS = 'http://www.w3.org/2000/svg';
const SPARK_W = 264;
const SPARK_H = 44;
const SPARK_MAX_MS = 33.4;
const UI_REFRESH_MS = 250;
const MAX_PASS_BARS = 6;

export const PERF_PROFILER_CSS = `
.aw-pp-root {
  position: fixed;
  left: 50%;
  bottom: 14px;
  transform: translateX(-50%);
  z-index: 12;
  max-width: calc(100dvw - 16px);
  box-sizing: border-box;
  font: 12px/1.35 ui-monospace, SFMono-Regular, Menlo, monospace;
  color: #f1f5f9;
  pointer-events: auto;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
html.aw-clean .aw-pp-root,
body.aw-clean .aw-pp-root,
.aw-clean .aw-pp-root,
.aw-ui.aw-clean .aw-pp-root,
body:has(.aw-ui.aw-clean) .aw-pp-root {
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
  width: min(288px, calc(100dvw - 16px));
  box-sizing: border-box;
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
@media (max-width: 680px) {
  .aw-pp-pill,
  .aw-pp-btn {
    min-height: 36px;
  }
}
@media (forced-colors: active) {
  .aw-pp-card,
  .aw-pp-spark,
  .aw-pp-bar-track {
    forced-color-adjust: auto;
    border-color: CanvasText;
    background: Canvas;
    color: CanvasText;
    box-shadow: none;
  }
  .aw-pp-title,
  .aw-pp-stats,
  .aw-pp-pass-row,
  .aw-pp-status {
    color: CanvasText;
  }
  .aw-pp-pill,
  .aw-pp-pill:hover,
  .aw-pp-pill:focus-visible,
  .aw-pp-btn,
  .aw-pp-btn:hover,
  .aw-pp-btn:focus-visible {
    border-color: ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-pp-pill[aria-expanded="true"],
  .aw-pp-pill[aria-expanded="true"]:hover,
  .aw-pp-pill[aria-expanded="true"]:focus-visible {
    border-color: Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-pp-pill:focus-visible,
  .aw-pp-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-pp-bar-fill,
  .aw-pp-bar-fill[data-warn="true"] {
    background: Highlight;
    forced-color-adjust: none;
  }
}
`;

const styleRefCounts = new WeakMap<Document, number>();

function acquireStyle(doc: Document): () => void {
  const nextCount = (styleRefCounts.get(doc) ?? 0) + 1;
  styleRefCounts.set(doc, nextCount);
  let el = doc.getElementById(STYLE_ID);
  if (!el) {
    el = doc.createElement('style');
    el.id = STYLE_ID;
    el.textContent = PERF_PROFILER_CSS;
    (doc.head ?? doc.documentElement)?.append(el);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const remaining = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
    if (remaining === 0) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById(STYLE_ID)?.remove();
      } catch {
        // Ignore detached style errors.
      }
    } else {
      styleRefCounts.set(doc, remaining);
    }
  };
}

/** Guards `Alt+Shift+O` against IME (`isComposing`/`keyCode === 229`), repeats, wrong modifiers, editable targets/composedPath/activeElement, open modals (`dialog[open]`/`[aria-modal="true"]:not([hidden])`), and Clean View (`html.aw-clean`/`.aw-ui.aw-clean`). */
export function shouldIgnorePerfProfilerHotkey(ev: KeyboardEvent, doc: Document): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== PERF_PROFILER_HOTKEY_CODE) return true;
  if (hasOpenModalDialog(doc) || isEditableKeyTarget(ev, doc)) return true;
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
  const safeOpts: AttachPerfProfilerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const nowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => performance.now();
  const copyText =
    typeof safeOpts.copyText === 'function'
      ? safeOpts.copyText
      : async (text: string) => {
          await globalThis.navigator?.clipboard?.writeText(text);
        };

  const ring = new FrameProfilerRing();
  const currentRingName = () => app?.address?.ring ?? 'unknown';
  const lightScratch = createLightSample();
  let latestCraft: UiCraftState | null = null;
  let lastSpeedPos: RingPos | null = null;
  let lastSpeedMs = -1;
  let measuredSpeedMps: number | null = null;

  const sampleSpeed = (tMs: number): void => {
    if (latestCraft?.mounted && Number.isFinite(latestCraft.speedMps)) {
      measuredSpeedMps = Math.max(0, latestCraft.speedMps);
      lastSpeedPos = null;
      lastSpeedMs = tMs;
      return;
    }
    const spec = app?.spec;
    let pos: RingPos | null = null;
    try {
      pos = app?.readLiveView?.()?.pos ?? app?.readCurrentView?.()?.pos ?? null;
    } catch {
      pos = null;
    }
    if (!pos || !spec || !Number.isFinite(spec.circumferenceM) || spec.circumferenceM <= 0) return;
    if (lastSpeedPos !== null && lastSpeedMs >= 0) {
      const dtS = (tMs - lastSpeedMs) / 1000;
      if (dtS >= 0.05 && dtS <= 5.0) {
        const ds = deltaPosS(lastSpeedPos, pos, spec.circumferenceM);
        const du = pos.u - lastSpeedPos.u;
        const dh = pos.h - lastSpeedPos.h;
        if (Number.isFinite(ds) && Number.isFinite(du) && Number.isFinite(dh)) {
          const dist = Math.hypot(ds, du, dh);
          if (Number.isFinite(dist) && dist < 500) {
            measuredSpeedMps = dist / dtS;
          }
        }
      }
    }
    lastSpeedPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
    lastSpeedMs = tMs;
  };

  const buildEnvironmentInput = (): PerfSnapshotEnvironmentInput => {
    const recorded = getRecordedAppDeviceState(app as object | undefined);
    const overrides = ring.deviceOverrides();
    const activeFlags = Array.isArray(app?.flags)
      ? app.flags.filter((f): f is string => typeof f === 'string' && f.length > 0)
      : Array.isArray(app?.address?.flags)
        ? app.address.flags.filter((f): f is string => typeof f === 'string' && f.length > 0)
        : [];
    const hasShaderF16 = overrides.hasShaderF16 ?? recorded?.hasShaderF16;
    const hasTimestampQuery = overrides.hasTimestampQuery ?? recorded?.hasTimestampQuery;
    const isFallbackAdapter = overrides.isFallbackAdapter ?? recorded?.isFallbackAdapter;
    return {
      flags: activeFlags,
      ...(hasShaderF16 !== undefined ? { hasShaderF16 } : {}),
      ...(hasTimestampQuery !== undefined ? { hasTimestampQuery } : {}),
      ...(isFallbackAdapter !== undefined ? { isFallbackAdapter } : {}),
    };
  };

  const buildSceneInput = (): PerfSnapshotSceneInput => {
    const spec = app?.spec;
    const ringClass = spec?.ringClass ?? app?.address?.overrides?.ringClass ?? null;
    let currentView: ReturnType<NonNullable<App['readCurrentView']>> = null;
    let liveView: ReturnType<App['readLiveView']> = null;
    try {
      currentView = app?.readCurrentView?.() ?? null;
    } catch {
      currentView = null;
    }
    try {
      liveView = app?.readLiveView?.() ?? null;
    } catch {
      liveView = null;
    }
    const pos = liveView?.pos ?? currentView?.pos ?? null;
    const cameraMode: PerfCameraMode | null = latestCraft?.mounted
      ? 'craft'
      : (currentView?.mode ?? null);
    const altitudeM = pos && Number.isFinite(pos.h) ? pos.h : null;
    const speedMps =
      latestCraft?.mounted && Number.isFinite(latestCraft.speedMps)
        ? Math.max(0, latestCraft.speedMps)
        : measuredSpeedMps;
    let sunElevationDeg: number | null = null;
    let timeOfDay: number | null = null;
    if (spec && pos && currentView && Number.isFinite(currentView.timeS)) {
      try {
        const sAbs = absS(pos);
        if (Number.isFinite(sAbs)) {
          const frac = dayFractionAt(spec, sAbs, currentView.timeS);
          if (Number.isFinite(frac)) timeOfDay = frac;
          lightAtInto(spec, sAbs, pos.u, currentView.timeS, lightScratch);
          const sz = lightScratch.sunDirLocal[2];
          if (typeof sz === 'number' && Number.isFinite(sz)) {
            const clamped = Math.max(-1, Math.min(1, sz));
            sunElevationDeg = (Math.asin(clamped) * 180) / Math.PI;
          }
        }
      } catch {
        // Isolate malformed spec/light inputs in synthetic test harnesses.
      }
    }
    return {
      ringClass,
      cameraMode,
      altitudeM,
      speedMps,
      sunElevationDeg,
      timeOfDay,
    };
  };

  const buildSnapshot = (): PerfProfilerSnapshot =>
    ring.snapshot({
      ring: currentRingName(),
      device: buildPerfDeviceInfo(app, ring.deviceOverrides()),
      environment: buildEnvironmentInput(),
      scene: buildSceneInput(),
    });

  if (!doc || typeof doc.createElement !== 'function') {
    return {
      ring,
      snapshot: () => buildSnapshot(),
      setOpen() {},
      stop() {},
    };
  }

  let stopped = false;
  let open = false;
  let rafId = 0;
  let lastFrameMs = -1;
  let lastPaintMs = 0;
  let longTaskObs: PerformanceObserver | null = null;
  const releaseStyle = acquireStyle(doc);

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  // Register live @arcward/obs sink on app.hub so GPU pass & render.frame histograms stream in.
  const obsSink: Sink = {
    name: 'perf-profiler',
    write(records: readonly ObsRecord[]) {
      if (stopped || !Array.isArray(records)) return;
      for (let i = 0; i < records.length; i++) {
        const rec = records[i];
        if (rec) ring.recordObsRecord(rec);
      }
    },
  };
  try {
    app?.hub?.addSink?.(obsSink);
  } catch {
    // Isolate hub sink registration errors.
  }
  const stopCraftSub = subscribeCraftTelemetry(app, (craft) => {
    if (!stopped) latestCraft = craft;
  });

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

  const deviceLine = doc.createElement('div');
  deviceLine.className = 'aw-pp-status';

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

  card.append(head, statsGrid, deviceLine, sparkSvg, passesBox, statusLine);

  const pill = doc.createElement('button');
  pill.type = 'button';
  pill.className = 'aw-pp-pill';
  pill.setAttribute('aria-expanded', 'false');
  pill.textContent = 'Perf · -- fps · Alt+Shift+O';

  root.append(card, pill);
  doc.body?.append(root);

  const formatDeviceLine = (snap: PerfProfilerSnapshot, dev: PerfDeviceInfo): string => {
    const back = `${dev.backingSize.width}x${dev.backingSize.height}@${dev.backingSize.dpr}`;
    const internal = dev.internalSize
      ? `${dev.internalSize.width}x${dev.internalSize.height}${dev.internalSize.capPixels ? '' : ' (uncapped)'}`
      : 'auto';
    const scaleTag =
      snap.environment.dynresScale !== null && snap.environment.dynresScale < 0.995
        ? ` · ${Math.round(snap.environment.dynresScale * 100)}%${snap.environment.dynresAtFloor ? ' floor' : ''}`
        : '';
    const diagTag =
      snap.diagnosis.bottleneck !== 'balanced' ? ` · ${snap.diagnosis.bottleneck}` : '';
    const cores = dev.hardwareConcurrency !== null ? ` · ${dev.hardwareConcurrency}c` : '';
    const mem = dev.deviceMemory !== null ? ` · ${dev.deviceMemory}GB` : '';
    return `${dev.tier} · ${back} -> ${internal}${scaleTag}${diagTag}${cores}${mem}`;
  };

  const snapshotWithDevice = (): PerfProfilerSnapshot => buildSnapshot();

  const renderUi = () => {
    if (stopped) return;
    const snap = snapshotWithDevice();
    const fpsTxt = snap.sampleCount > 0 ? `${Math.round(snap.fpsEst)} fps` : '-- fps';
    pill.textContent = `Perf · ${fpsTxt} · Alt+Shift+O`;
    if (!open) return;

    statP50.textContent = `p50 ${snap.p50Ms.toFixed(1)}ms`;
    statP95.textContent = `p95 ${snap.p95Ms.toFixed(1)}ms`;
    statP99.textContent = `p99 ${snap.p99Ms.toFixed(1)}ms`;
    statWorst.textContent = `max ${snap.worstMs.toFixed(1)}ms`;
    statHitches.textContent = `>20ms ${snap.hitchCount}`;
    const gpuDispMs = snap.gpuFrameP50Ms ?? (snap.passes.length > 0 ? snap.gpuSumP50Ms : null);
    statGpu.textContent = gpuDispMs !== null ? `gpu ${gpuDispMs.toFixed(2)}ms` : 'gpu n/a';
    deviceLine.textContent = snap.device ? formatDeviceLine(snap, snap.device) : '';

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
  closeBtn.addEventListener('click', () => {
    setOpen(false);
    if (!isCleanViewActive(doc)) pill.focus?.();
  });
  resetBtn.addEventListener('click', () => {
    ring.reset();
    statusLine.textContent = 'Profiler ring cleared.';
    renderUi();
  });
  copyBtn.addEventListener('click', () => {
    const json = formatPerfSnapshotJson(snapshotWithDevice());
    void Promise.resolve()
      .then(() => copyText(json))
      .then(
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
      ke.key === 'Escape' ||
      ke.code === 'Escape' ||
      (ke.altKey && ke.shiftKey && ke.code === PERF_PROFILER_HOTKEY_CODE)
    ) {
      return;
    }
    ev.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  // Capture-phase keydown handler so Escape closes cleanly without stealing from modals/IME/editable fields.
  const onWinKeyDown = (ev: Event) => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (open && shouldHandlePanelEscape(ke, doc)) {
      ke.preventDefault?.();
      ke.stopPropagation?.();
      setOpen(false);
      if (!isCleanViewActive(doc)) pill.focus?.();
      return;
    }
    if (shouldIgnorePerfProfilerHotkey(ke, doc)) return;
    ke.preventDefault?.();
    setOpen(!open);
  };
  try {
    win?.addEventListener?.('keydown', onWinKeyDown, true);
  } catch {
    // Isolate window listener errors.
  }

  const cancelLoop = () => {
    if (rafId && typeof win?.cancelAnimationFrame === 'function') {
      try {
        win.cancelAnimationFrame(rafId);
      } catch {
        // Isolate cancel errors.
      }
      rafId = 0;
    }
  };

  const onRaf = (ts: number) => {
    rafId = 0;
    if (stopped || isDocHidden()) return;
    const t = Number.isFinite(ts) ? ts : nowMs();
    if (lastFrameMs >= 0) {
      ring.pushFrame(t - lastFrameMs, t);
    }
    lastFrameMs = t;
    if (t - lastPaintMs >= UI_REFRESH_MS) {
      lastPaintMs = t;
      sampleSpeed(t);
      renderUi();
    }
    if (!stopped && !isDocHidden() && typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(onRaf);
    }
  };

  const scheduleLoop = () => {
    if (stopped || isDocHidden() || rafId) return;
    if (typeof win?.requestAnimationFrame === 'function') {
      rafId = win.requestAnimationFrame(onRaf);
    }
  };

  const onVisibilityChange = () => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelLoop();
      lastFrameMs = -1;
    } else {
      scheduleLoop();
    }
  };
  try {
    doc.addEventListener?.('visibilitychange', onVisibilityChange);
  } catch {
    // Isolate non-standard document mocks.
  }

  scheduleLoop();

  const globalApi: PerfProfilerGlobalApi = {
    snapshot: () => snapshotWithDevice(),
    json: () => formatPerfSnapshotJson(snapshotWithDevice()),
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
  if (activeGlobalApis.length === 0) {
    savedExternalGlobal = g.__arcwardPerfProfiler;
  }
  activeGlobalApis.push(globalApi);
  g.__arcwardPerfProfiler = globalApi;

  return {
    ring,
    snapshot: () => snapshotWithDevice(),
    setOpen,
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop();
      for (const cleanup of [
        () => stopCraftSub(),
        () => doc.removeEventListener?.('visibilitychange', onVisibilityChange),
        () => longTaskObs?.disconnect(),
        () => app?.hub?.removeSink?.(obsSink),
        () => win?.removeEventListener?.('keydown', onWinKeyDown, true),
        () => root.removeEventListener('keydown', onRootKeyDown),
        () => root.remove(),
        () => releaseStyle(),
      ]) {
        try {
          cleanup();
        } catch {
          // Isolate teardown failures.
        }
      }
      longTaskObs = null;
      const idx = activeGlobalApis.lastIndexOf(globalApi);
      if (idx !== -1) activeGlobalApis.splice(idx, 1);
      if (g.__arcwardPerfProfiler === globalApi) {
        const nextLive = activeGlobalApis[activeGlobalApis.length - 1];
        if (nextLive) {
          g.__arcwardPerfProfiler = nextLive;
        } else if (savedExternalGlobal === undefined) {
          delete g.__arcwardPerfProfiler;
        } else {
          g.__arcwardPerfProfiler = savedExternalGlobal;
        }
      }
      if (activeGlobalApis.length === 0) {
        savedExternalGlobal = undefined;
      }
    },
  };
}

const activeGlobalApis: PerfProfilerGlobalApi[] = [];
let savedExternalGlobal: PerfProfilerGlobalApi | undefined;
