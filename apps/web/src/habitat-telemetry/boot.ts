// Runtime HUD & live pose sampler for `?flags=habitat-telemetry`:
// - Compact WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant pill + expandable
//   telemetry strip positioned cleanly at `top: 64px; left: 50%; transform: translateX(-50%)`
//   (0 px overlap with RING, COMPASS, Share/PERFORMANCE, Walk/Fly, PRIVACY, and Captions).
// - Collision-free `Alt+Shift+Y` toggle, capture-phase `Escape` close, Clean View safe,
//   `prefers-reduced-motion`, `forced-colors`, ref-counted `<style>`, and idempotent `stop()`.
import { deltaPosS, type RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import {
  computeHabitatTelemetry,
  formatDistanceM,
  HABITAT_TELEMETRY_EVENT,
  HABITAT_TELEMETRY_TOGGLE_KEY,
  type HabitatTelemetrySnapshot,
  shouldToggleHabitatTelemetry,
} from './model.ts';

const STYLE_ATTR = 'data-aw-habitat-telemetry-style';
const DEFAULT_SAMPLE_MS = 250;

const TELEMETRY_CSS = `
.aw-ht-root {
  position: fixed;
  top: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 14;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  color: #f1f5f9;
  pointer-events: auto;
}
.aw-clean .aw-ht-root,
body:has(.aw-ui.aw-clean) .aw-ht-root {
  display: none;
}
.aw-ht-pill {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: rgba(12, 18, 26, 0.9);
  color: #f8fafc;
  padding: 5px 12px;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  cursor: pointer;
  min-height: 30px;
  white-space: nowrap;
}
.aw-ht-pill:hover {
  background: rgba(20, 30, 44, 0.96);
  border-color: rgba(186, 230, 253, 0.7);
}
.aw-ht-pill:focus-visible,
.aw-ht-close:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-ht-strip {
  width: min(360px, calc(100vw - 28px));
  border-radius: 12px;
  border: 1px solid rgba(148, 163, 184, 0.42);
  background: rgba(12, 18, 26, 0.94);
  color: #f1f5f9;
  padding: 10px 12px;
  box-shadow: 0 10px 26px rgba(0, 0, 0, 0.48);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.aw-ht-strip[hidden] {
  display: none;
}
.aw-ht-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ht-title {
  margin: 0;
  font-size: 13px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-ht-close {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 6px;
  background: #1e293b;
  color: #f8fafc;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.aw-ht-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 10px;
}
.aw-ht-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-ht-label {
  font-size: 11px;
  color: #cbd5e1;
  text-transform: uppercase;
  letter-spacing: 0.04em;
}
.aw-ht-val {
  font-size: 13px;
  font-weight: 700;
  color: #f8fafc;
  font-variant-numeric: tabular-nums;
}
.aw-ht-meter-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-ht-meter-track {
  width: 100%;
  height: 7px;
  border-radius: 999px;
  background: rgba(51, 65, 85, 0.9);
  overflow: hidden;
}
.aw-ht-meter-fill {
  height: 100%;
  background: #38bdf8;
  width: 0%;
}
@media (prefers-reduced-motion: reduce) {
  .aw-ht-pill,
  .aw-ht-meter-fill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ht-pill,
  .aw-ht-strip,
  .aw-ht-close {
    forced-color-adjust: auto;
    border: 1px solid CanvasText;
  }
  .aw-ht-meter-fill {
    background: Highlight;
  }
}
`;

const styleRefCounts = new WeakMap<Document, { node: HTMLStyleElement; refs: number }>();

function acquireStyle(doc: Document): () => void {
  const existing = styleRefCounts.get(doc);
  if (existing) {
    existing.refs += 1;
    return () => releaseStyle(doc);
  }
  const style = doc.createElement('style');
  style.setAttribute(STYLE_ATTR, '1');
  style.textContent = TELEMETRY_CSS;
  (doc.head ?? doc.documentElement)?.appendChild(style);
  styleRefCounts.set(doc, { node: style, refs: 1 });
  return () => releaseStyle(doc);
}

function releaseStyle(doc: Document): void {
  const rec = styleRefCounts.get(doc);
  if (!rec) return;
  rec.refs -= 1;
  if (rec.refs <= 0) {
    styleRefCounts.delete(doc);
    try {
      rec.node.remove();
    } catch {
      // Ignore already-detached style nodes.
    }
  }
}

function safeCall(fn: (() => void) | null | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate teardown errors.
  }
}

function dispatchDocEvent(doc: Document | null, type: string, detail: unknown): void {
  if (!doc || typeof doc.dispatchEvent !== 'function') return;
  try {
    const Ev = typeof CustomEvent === 'function' ? CustomEvent : null;
    doc.dispatchEvent(Ev ? new Ev(type, { detail }) : ({ type, detail } as unknown as Event));
  } catch {
    // Isolate synthetic document dispatch errors.
  }
}

export interface HabitatTelemetryController {
  readonly expanded: boolean;
  setExpanded(expanded: boolean): void;
  toggleExpanded(): boolean;
  sampleNow(): HabitatTelemetrySnapshot;
  getSnapshot(): HabitatTelemetrySnapshot;
  stop(): void;
}

export interface AttachHabitatTelemetryOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly nowMs?: () => number;
  readonly sampleMs?: number;
  readonly readGroundH?: (pos: Readonly<RingPos>) => number | undefined;
  readonly mountHud?: boolean;
}

/**
 * Attaches the Live Habitat & Microgravity Flight Telemetry pill (`?flags=habitat-telemetry`) to `app`.
 */
export function attachHabitatTelemetry(
  app: App,
  opts: AttachHabitatTelemetryOptions = {},
): HabitatTelemetryController {
  const doc = opts.doc !== undefined ? opts.doc : typeof document !== 'undefined' ? document : null;
  const win = opts.win !== undefined ? opts.win : typeof window !== 'undefined' ? window : null;
  const nowMs =
    typeof opts.nowMs === 'function'
      ? opts.nowMs
      : () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const sampleMs =
    typeof opts.sampleMs === 'number' && Number.isFinite(opts.sampleMs) && opts.sampleMs >= 0
      ? Math.floor(opts.sampleMs)
      : DEFAULT_SAMPLE_MS;

  let stopped = false;
  let expanded = false;
  let prevPos: RingPos | null = null;
  let prevTimeMs = Number.NaN;
  let lastVel = { vs: 0, vu: 0, vh: 0 };
  let timer: ReturnType<typeof setInterval> | undefined;

  let rootEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let stripEl: HTMLDivElement | null = null;
  let titleEl: HTMLHeadingElement | null = null;
  let cellLabels: HTMLSpanElement[] = [];
  let cellVals: HTMLSpanElement[] = [];
  let meterWrapEl: HTMLDivElement | null = null;
  let meterLabelEl: HTMLSpanElement | null = null;
  let meterTrackEl: HTMLDivElement | null = null;
  let meterFillEl: HTMLDivElement | null = null;
  let releaseStyle: (() => void) | null = null;

  let latest: HabitatTelemetrySnapshot = computeHabitatTelemetry(
    app.spec,
    app.readLiveView?.()?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 },
    { vs: 0, vu: 0, vh: 0 },
  );

  const renderSnapshot = (snap: HabitatTelemetrySnapshot): void => {
    if (stopped || !pillBtn || !titleEl || cellLabels.length < 4 || cellVals.length < 4) return;
    pillBtn.setAttribute('aria-expanded', String(expanded));
    if (snap.isCylinder) {
      const stripShort =
        snap.stripBadge.kind === 'continuous'
          ? 'Cont.'
          : snap.stripBadge.kind === 'land'
            ? `Land ${snap.stripBadge.index}/${snap.stripBadge.total}`
            : `Win ${snap.stripBadge.index}/${snap.stripBadge.total}`;
      pillBtn.textContent = `${snap.effectiveGravityG.toFixed(2)}g · ${snap.microgravityZone} · Cap ${formatDistanceM(snap.boundaryDistM)} · ${stripShort} (Alt+Shift+Y)`;
      titleEl.textContent = `O'Neill Habitat Telemetry · ${snap.ringName}`;
      (cellLabels[0] as HTMLSpanElement).textContent = 'Effective Gravity';
      (cellVals[0] as HTMLSpanElement).textContent = `${snap.effectiveGravityG.toFixed(2)} g`;
      (cellLabels[1] as HTMLSpanElement).textContent = 'Microgravity Zone';
      (cellVals[1] as HTMLSpanElement).textContent = snap.microgravityZone;
      (cellLabels[2] as HTMLSpanElement).textContent = 'End-Cap Distance';
      (cellVals[2] as HTMLSpanElement).textContent = formatDistanceM(snap.boundaryDistM);
      (cellLabels[3] as HTMLSpanElement).textContent = 'Cylinder Strip';
      (cellVals[3] as HTMLSpanElement).textContent = snap.stripBadge.label;
      if (meterWrapEl && meterLabelEl && meterTrackEl && meterFillEl) {
        meterWrapEl.hidden = false;
        const pct = Math.round(snap.zeroGFactor * 100);
        meterLabelEl.textContent = `Axis Microgravity · ${pct}% (Alt ${formatDistanceM(snap.altitudeM)})`;
        meterTrackEl.setAttribute('aria-valuenow', String(pct));
        meterFillEl.style.width = `${pct}%`;
      }
    } else {
      pillBtn.textContent = `AGL ${formatDistanceM(snap.aglM)} · ${snap.speedMps.toFixed(1)} m/s · R(${snap.region.rs}, ${snap.region.ru}) · Rim ${formatDistanceM(snap.boundaryDistM)} (Alt+Shift+Y)`;
      titleEl.textContent = `Ringworld Telemetry · ${snap.ringName}`;
      (cellLabels[0] as HTMLSpanElement).textContent = 'AGL Altitude';
      (cellVals[0] as HTMLSpanElement).textContent = formatDistanceM(snap.aglM);
      (cellLabels[1] as HTMLSpanElement).textContent = 'Ground / Air Speed';
      (cellVals[1] as HTMLSpanElement).textContent = `${snap.speedMps.toFixed(1)} m/s`;
      (cellLabels[2] as HTMLSpanElement).textContent = 'Level-5 Region';
      (cellVals[2] as HTMLSpanElement).textContent = `(${snap.region.rs}, ${snap.region.ru})`;
      (cellLabels[3] as HTMLSpanElement).textContent = 'Rim-Wall Distance';
      (cellVals[3] as HTMLSpanElement).textContent = formatDistanceM(snap.boundaryDistM);
      if (meterWrapEl) meterWrapEl.hidden = true;
    }
  };

  const sampleNow = (): HabitatTelemetrySnapshot => {
    if (stopped) return latest;
    const live = app.readLiveView?.();
    const pos: RingPos = live?.pos ?? { ts0: 0, s: 0, u: 0, h: 0 };
    const t = nowMs();
    if (!prevPos || !Number.isFinite(prevTimeMs)) {
      prevPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
      prevTimeMs = t;
      lastVel = { vs: 0, vu: 0, vh: 0 };
    } else {
      const dtS = (t - prevTimeMs) / 1_000;
      if (dtS >= 0.01 && dtS <= 5) {
        const C = app.spec?.circumferenceM ?? 262_144;
        const ds = C > 0 ? deltaPosS(prevPos, pos, C) : pos.s - prevPos.s;
        lastVel = {
          vs: ds / dtS,
          vu: (pos.u - prevPos.u) / dtS,
          vh: (pos.h - prevPos.h) / dtS,
        };
        prevPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
        prevTimeMs = t;
      } else if (dtS > 5 || dtS < 0) {
        lastVel = { vs: 0, vu: 0, vh: 0 };
        prevPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
        prevTimeMs = t;
      }
      // For 0 <= dtS < 0.01 (e.g. 120 Hz frames or interval firing right after a view tick),
      // keep prevPos/prevTimeMs anchored and reuse lastVel so speed never drops to 0.
    }

    let groundH: number | undefined;
    if (typeof opts.readGroundH === 'function') {
      try {
        groundH = opts.readGroundH(pos);
      } catch {
        groundH = undefined;
      }
    }

    latest = computeHabitatTelemetry(app.spec, pos, lastVel, groundH);
    renderSnapshot(latest);
    dispatchDocEvent(doc, HABITAT_TELEMETRY_EVENT, { expanded, snapshot: latest });
    return latest;
  };

  const setExpanded = (next: boolean): void => {
    if (stopped) return;
    expanded = Boolean(next);
    if (stripEl) stripEl.hidden = !expanded;
    if (pillBtn) pillBtn.setAttribute('aria-expanded', String(expanded));
    dispatchDocEvent(doc, HABITAT_TELEMETRY_EVENT, { expanded, snapshot: latest });
  };

  const toggleExpanded = (): boolean => {
    setExpanded(!expanded);
    return expanded;
  };

  const onRootKeyDown = (ev: Event): void => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.code === 'Escape') {
      if (expanded) {
        setExpanded(false);
        pillBtn?.focus?.();
      }
      return;
    }
    const isPlainH =
      keyEv.code === 'KeyH' && !keyEv.altKey && !keyEv.ctrlKey && !keyEv.metaKey && !keyEv.shiftKey;
    const isToggle =
      keyEv.code === HABITAT_TELEMETRY_TOGGLE_KEY &&
      Boolean(keyEv.altKey) &&
      Boolean(keyEv.shiftKey) &&
      !keyEv.ctrlKey &&
      !keyEv.metaKey;
    if (isPlainH || isToggle) return;
    keyEv.stopPropagation?.();
  };

  const shouldMountHud =
    opts.mountHud !== false && doc !== null && typeof doc.createElement === 'function';
  if (shouldMountHud && doc) {
    releaseStyle = acquireStyle(doc);

    rootEl = doc.createElement('div');
    rootEl.className = 'aw-ht-root';
    rootEl.setAttribute('data-panel', 'habitat-telemetry');

    pillBtn = doc.createElement('button');
    pillBtn.type = 'button';
    pillBtn.className = 'aw-ht-pill';
    pillBtn.setAttribute('aria-controls', 'aw-habitat-telemetry-strip');
    pillBtn.setAttribute('aria-expanded', 'false');
    pillBtn.addEventListener('click', () => {
      toggleExpanded();
    });

    stripEl = doc.createElement('div');
    stripEl.className = 'aw-ht-strip';
    stripEl.id = 'aw-habitat-telemetry-strip';
    stripEl.hidden = true;
    stripEl.setAttribute('role', 'region');
    stripEl.setAttribute('aria-label', 'Habitat and Flight Telemetry');

    const head = doc.createElement('div');
    head.className = 'aw-ht-head';
    titleEl = doc.createElement('h2');
    titleEl.className = 'aw-ht-title';
    const closeBtn = doc.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'aw-ht-close';
    closeBtn.textContent = 'Hide';
    closeBtn.setAttribute('aria-label', 'Hide telemetry details');
    closeBtn.addEventListener('click', () => {
      setExpanded(false);
      pillBtn?.focus?.();
    });
    head.appendChild(titleEl);
    head.appendChild(closeBtn);

    const grid = doc.createElement('div');
    grid.className = 'aw-ht-grid';
    cellLabels = [];
    cellVals = [];
    for (let i = 0; i < 4; i++) {
      const cell = doc.createElement('div');
      cell.className = 'aw-ht-cell';
      const lbl = doc.createElement('span');
      lbl.className = 'aw-ht-label';
      const val = doc.createElement('span');
      val.className = 'aw-ht-val';
      cell.appendChild(lbl);
      cell.appendChild(val);
      grid.appendChild(cell);
      cellLabels.push(lbl);
      cellVals.push(val);
    }

    meterWrapEl = doc.createElement('div');
    meterWrapEl.className = 'aw-ht-meter-wrap';
    meterLabelEl = doc.createElement('span');
    meterLabelEl.className = 'aw-ht-label';
    meterTrackEl = doc.createElement('div');
    meterTrackEl.className = 'aw-ht-meter-track';
    meterTrackEl.setAttribute('role', 'progressbar');
    meterTrackEl.setAttribute('aria-label', 'Axial microgravity');
    meterTrackEl.setAttribute('aria-valuemin', '0');
    meterTrackEl.setAttribute('aria-valuemax', '100');
    meterTrackEl.setAttribute('aria-valuenow', '0');
    meterFillEl = doc.createElement('div');
    meterFillEl.className = 'aw-ht-meter-fill';
    meterTrackEl.appendChild(meterFillEl);
    meterWrapEl.appendChild(meterLabelEl);
    meterWrapEl.appendChild(meterTrackEl);

    stripEl.appendChild(head);
    stripEl.appendChild(grid);
    stripEl.appendChild(meterWrapEl);

    rootEl.appendChild(pillBtn);
    rootEl.appendChild(stripEl);
    rootEl.addEventListener('keydown', onRootKeyDown);
    (doc.body ?? doc.documentElement)?.appendChild(rootEl);
  }

  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as KeyboardEvent;
    if (keyEv.code === 'Escape' && expanded) {
      setExpanded(false);
      pillBtn?.focus?.();
      return;
    }
    if (!shouldToggleHabitatTelemetry(keyEv, doc)) return;
    keyEv.preventDefault?.();
    toggleExpanded();
  };
  // Capture phase ensures Escape closes the strip before packages/input/capture.ts intercepts it.
  win?.addEventListener?.('keydown', onWindowKeyDown, true);

  const offView = app.sim?.on('view', () => {
    if (!stopped) sampleNow();
  });

  const offRing = app.onRingChange?.(() => {
    if (stopped) return;
    prevPos = null;
    prevTimeMs = Number.NaN;
    lastVel = { vs: 0, vu: 0, vh: 0 };
    sampleNow();
  });

  sampleNow();
  if (sampleMs > 0) {
    timer = setInterval(() => {
      if (!stopped) sampleNow();
    }, sampleMs);
  }

  return {
    get expanded(): boolean {
      return expanded && !stopped;
    },
    setExpanded,
    toggleExpanded,
    sampleNow,
    getSnapshot: () => latest,
    stop(): void {
      if (stopped) return;
      stopped = true;
      expanded = false;
      if (timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
      safeCall(offView);
      safeCall(offRing);
      safeCall(() => win?.removeEventListener?.('keydown', onWindowKeyDown, true));
      safeCall(() => rootEl?.removeEventListener?.('keydown', onRootKeyDown));
      safeCall(() => rootEl?.remove?.());
      rootEl = null;
      pillBtn = null;
      stripEl = null;
      titleEl = null;
      cellLabels = [];
      cellVals = [];
      meterWrapEl = null;
      meterLabelEl = null;
      meterTrackEl = null;
      meterFillEl = null;
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}
