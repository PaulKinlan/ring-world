// Runtime HUD & live pose sampler for `?flags=habitat-telemetry`:
// - Compact WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant pill + expandable
//   telemetry strip positioned cleanly at `top: 64px; left: 50%; transform: translateX(-50%)`
//   (0 px overlap with RING, COMPASS, Share/PERFORMANCE, Walk/Fly, PRIVACY, and Captions).
// - v2: active generator/habitat badge, live `tAt()` local solar clock (`HH:MM LT` + phase),
//   live `arcward:weather` wind/precip/storm telemetry row, and 1-click "Copy Physics Card" Markdown action with `aria-live="polite"`.
// - v3 (#4132, Refs #2219): World Generator & Atmosphere Profile row (`g0 -> g(h)` + Breathable/Thin/Airless Vacuum),
//   Option B Strip Seam Proximity (`m`/`km`, hidden on Open Rings), and 1-click "Copy Telemetry Snapshot".
// - Collision-free `Alt+Shift+Y` toggle, capture-phase `Escape` close, Clean View safe,
//   `prefers-reduced-motion`, `forced-colors`, ref-counted `<style>`, and idempotent `stop()`.
import { deltaPosS, floorMod, type RingPos } from '@arcward/core';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { tAt } from '../world.ts';
import {
  buildAstrophysicsMarkdownCard,
  buildTelemetrySnapshotText,
  computeHabitatTelemetry,
  extractHabitatWeather,
  formatDistanceM,
  HABITAT_TELEMETRY_EVENT,
  HABITAT_TELEMETRY_TOGGLE_KEY,
  HABITAT_WEATHER_EVENT,
  type HabitatTelemetrySnapshot,
  type HabitatWeatherSummary,
  shouldToggleHabitatTelemetry,
  wrapHabitatAbsS,
} from './model.ts';

const STYLE_ATTR = 'data-aw-habitat-telemetry-style';
const DEFAULT_SAMPLE_MS = 250;

export const HABITAT_TELEMETRY_CSS = `
.aw-ht-root {
  position: fixed;
  top: 64px;
  left: 50%;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  box-sizing: border-box;
  max-width: calc(100dvw - 16px);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  color: #f1f5f9;
  pointer-events: auto;
}
.aw-ht-root:has(.aw-ht-strip:not([hidden])),
.aw-ht-root:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
body:has(.aw-oneill-pill:not([hidden])) .aw-ht-root,
body:has(.aw-first-light:not([hidden])) .aw-ht-root,
body:has(.aw-live-presence:not([hidden])) .aw-ht-root,
body:has(.aw-mcpc-trigger:not([hidden])) .aw-ht-root {
  top: 108px;
}
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])) .aw-ht-root,
body:has(.aw-oneill-pill:not([hidden])):has(.aw-live-presence:not([hidden])) .aw-ht-root,
body:has(.aw-oneill-pill:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-ht-root,
body:has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden])) .aw-ht-root,
body:has(.aw-first-light:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-ht-root,
body:has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-ht-root {
  top: 152px;
}
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden])) .aw-ht-root,
body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-ht-root,
body:has(.aw-oneill-pill:not([hidden])):has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-ht-root,
body:has(.aw-first-light:not([hidden])):has(.aw-live-presence:not([hidden])):has(.aw-mcpc-trigger:not([hidden])) .aw-ht-root {
  top: 196px;
}
html.aw-clean .aw-ht-root,
body.aw-clean .aw-ht-root,
.aw-clean .aw-ht-root,
body:has(.aw-ui.aw-clean) .aw-ht-root {
  display: none;
}
.aw-ht-pill {
  appearance: none;
  box-sizing: border-box;
  max-width: 100%;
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
.aw-ht-close:focus-visible,
.aw-ht-copy:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-ht-strip {
  box-sizing: border-box;
  width: min(392px, calc(100dvw - 28px));
  max-width: calc(100dvw - 16px);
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
  min-width: 0;
  overflow-wrap: anywhere;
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
.aw-ht-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.aw-ht-badge {
  display: inline-flex;
  align-items: center;
  border-radius: 999px;
  padding: 2px 8px;
  font-size: 11px;
  font-weight: 600;
  border: 1px solid rgba(148, 163, 184, 0.42);
  background: #172033;
  color: #e2e8f0;
  max-width: 100%;
}
.aw-ht-badge[hidden] {
  display: none;
}
.aw-ht-badge--land {
  background: #133126;
  border-color: rgba(74, 222, 128, 0.55);
  color: #dcfce7;
}
.aw-ht-badge--window {
  background: #0f2942;
  border-color: rgba(56, 189, 248, 0.6);
  color: #e0f2fe;
}
.aw-ht-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 10px;
}
.aw-ht-env-row,
.aw-ht-profile-row {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px 10px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-ht-seam-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-radius: 8px;
  background: #132235;
  border: 1px solid rgba(125, 211, 252, 0.3);
}
.aw-ht-seam-row[hidden] {
  display: none;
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
  overflow-wrap: anywhere;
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
.aw-ht-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 8px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-ht-copy-group {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.aw-ht-copy {
  appearance: none;
  border: 1px solid rgba(125, 211, 252, 0.55);
  border-radius: 7px;
  background: #0369a1;
  color: #f8fafc;
  padding: 5px 10px;
  font-size: 11px;
  font-weight: 700;
  cursor: pointer;
  white-space: nowrap;
}
.aw-ht-copy:hover {
  background: #0284c7;
}
.aw-ht-copy--secondary {
  background: #182638;
  border-color: rgba(148, 163, 184, 0.5);
  color: #f8fafc;
}
.aw-ht-copy--secondary:hover {
  background: #233852;
}
.aw-ht-status {
  font-size: 11px;
  color: #bae6fd;
  min-height: 15px;
  overflow-wrap: anywhere;
  text-align: right;
  flex: 1 1 auto;
}
@media (max-width: 600px) {
  .aw-ht-root {
    max-width: calc(100dvw - 16px);
  }
  .aw-ht-pill {
    max-width: calc(100dvw - 16px);
    white-space: normal;
    text-align: center;
    line-height: 1.25;
    min-height: 36px;
    padding: 6px 10px;
  }
  .aw-ht-strip {
    width: calc(100dvw - 20px);
    max-width: calc(100dvw - 20px);
    max-height: calc(100dvh - 132px);
    overflow-y: auto;
    padding: 10px;
  }
  .aw-ht-close,
  .aw-ht-copy {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-ht-pill,
  .aw-ht-meter-fill,
  .aw-ht-copy {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-ht-strip,
  .aw-ht-badge,
  .aw-ht-badge--land,
  .aw-ht-badge--window,
  .aw-ht-seam-row,
  .aw-ht-meter-track {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-ht-pill,
  .aw-ht-pill:hover,
  .aw-ht-close,
  .aw-ht-copy,
  .aw-ht-copy:hover,
  .aw-ht-copy--secondary,
  .aw-ht-copy--secondary:hover {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ht-pill:focus-visible,
  .aw-ht-close:focus-visible,
  .aw-ht-copy:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-ht-meter-fill {
    forced-color-adjust: auto;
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
  style.textContent = HABITAT_TELEMETRY_CSS;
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

async function defaultCopyText(
  text: string,
  win: Window | null,
  doc: Document | null,
): Promise<boolean> {
  try {
    const clipboard = win?.navigator?.clipboard;
    if (clipboard && typeof clipboard.writeText === 'function') {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to execCommand fallback.
  }
  if (!doc || typeof doc.createElement !== 'function') return false;
  try {
    const ta = doc.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', 'true');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    (doc.body ?? doc.documentElement)?.appendChild(ta);
    ta.select();
    const ok = typeof doc.execCommand === 'function' ? doc.execCommand('copy') : false;
    ta.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

export interface HabitatTelemetryController {
  readonly expanded: boolean;
  setExpanded(expanded: boolean): void;
  toggleExpanded(): boolean;
  sampleNow(): HabitatTelemetrySnapshot;
  getSnapshot(): HabitatTelemetrySnapshot;
  getPhysicsCardMarkdown(): string;
  getTelemetrySnapshotText(): string;
  copyTelemetrySnapshot(): Promise<boolean>;
  stop(): void;
}

function isHtCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore minimal stub errors.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      if (doc.querySelector('.aw-clean') !== null) return true;
    } catch {
      // Ignore minimal stub errors.
    }
  }
  return false;
}

function shouldHandleHtEscape(ev: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (ev?.code !== 'Escape') return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  try {
    const rawTarget =
      typeof ev.composedPath === 'function' ? (ev.composedPath()[0] ?? ev.target) : ev.target;
    if (isEditableKeyTarget(rawTarget as EventTarget | null | undefined)) return false;
    if (doc && isEditableKeyTarget(doc.activeElement)) return false;
    if (doc && hasOpenModalDialog(doc)) return false;
    if (
      doc &&
      typeof doc.querySelector === 'function' &&
      doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') !== null
    ) {
      return false;
    }
    if (isHtCleanViewActive(doc)) return false;
  } catch {
    // Ignore synthetic stub errors.
  }
  return true;
}

export interface AttachHabitatTelemetryOptions {
  readonly doc?: Document | null;
  readonly win?: Window | null;
  readonly nowMs?: () => number;
  readonly sampleMs?: number;
  readonly readGroundH?: (pos: Readonly<RingPos>) => number | undefined;
  readonly readDayFraction?: () => number | undefined;
  readonly copyText?: (text: string) => boolean | Promise<boolean>;
  readonly mountHud?: boolean;
}

/**
 * Attaches the Live Habitat & Microgravity Flight Telemetry pill (`?flags=habitat-telemetry`) to `app`.
 */
export function attachHabitatTelemetry(
  app: App,
  opts: AttachHabitatTelemetryOptions = {},
): HabitatTelemetryController {
  const safeOpts = opts && typeof opts === 'object' ? opts : {};
  const doc =
    safeOpts.doc !== undefined ? safeOpts.doc : typeof document !== 'undefined' ? document : null;
  const win =
    safeOpts.win !== undefined ? safeOpts.win : typeof window !== 'undefined' ? window : null;
  const nowMs =
    typeof safeOpts.nowMs === 'function'
      ? safeOpts.nowMs
      : () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const sampleMs =
    typeof safeOpts.sampleMs === 'number' &&
    Number.isFinite(safeOpts.sampleMs) &&
    safeOpts.sampleMs >= 0
      ? Math.floor(safeOpts.sampleMs)
      : DEFAULT_SAMPLE_MS;

  const safeReadLivePos = (): RingPos => {
    try {
      const p = app?.readLiveView?.()?.pos;
      if (p && typeof p === 'object') {
        return {
          ts0: Number.isFinite(p.ts0) ? p.ts0 : 0,
          s: Number.isFinite(p.s) ? p.s : 0,
          u: Number.isFinite(p.u) ? p.u : 0,
          h: Number.isFinite(p.h) ? p.h : 0,
        };
      }
    } catch {
      // Fall back to origin pose when app view reader throws.
    }
    return { ts0: 0, s: 0, u: 0, h: 0 };
  };

  const safeDeltaS = (a: Readonly<RingPos>, b: Readonly<RingPos>, circ: number): number => {
    if (!Number.isFinite(circ) || circ <= 0) return b.s - a.s;
    try {
      const d = deltaPosS(a, b, circ);
      if (Number.isFinite(d)) return d;
    } catch {
      // Fall through to wrapped circumferential delta.
    }
    const sa = wrapHabitatAbsS(a, circ);
    const sb = wrapHabitatAbsS(b, circ);
    let diff = sb - sa;
    const half = circ * 0.5;
    if (diff > half) diff -= circ;
    else if (diff < -half) diff += circ;
    return Number.isFinite(diff) ? diff : 0;
  };

  let stopped = false;
  let expanded = false;
  let prevPos: RingPos | null = null;
  let prevTimeMs = Number.NaN;
  let lastVel = { vs: 0, vu: 0, vh: 0 };
  let latestWeather: HabitatWeatherSummary | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;

  let rootEl: HTMLDivElement | null = null;
  let pillBtn: HTMLButtonElement | null = null;
  let stripEl: HTMLDivElement | null = null;
  let titleEl: HTMLHeadingElement | null = null;
  let genBadgeEl: HTMLSpanElement | null = null;
  let stripBadgeEl: HTMLSpanElement | null = null;
  let cellLabels: HTMLSpanElement[] = [];
  let cellVals: HTMLSpanElement[] = [];
  let solarValEl: HTMLSpanElement | null = null;
  let weatherValEl: HTMLSpanElement | null = null;
  let genProfileValEl: HTMLSpanElement | null = null;
  let atmoValEl: HTMLSpanElement | null = null;
  let seamRowEl: HTMLDivElement | null = null;
  let seamValEl: HTMLSpanElement | null = null;
  let meterWrapEl: HTMLDivElement | null = null;
  let meterLabelEl: HTMLSpanElement | null = null;
  let meterTrackEl: HTMLDivElement | null = null;
  let meterFillEl: HTMLDivElement | null = null;
  let statusEl: HTMLSpanElement | null = null;
  let releaseStyle: (() => void) | null = null;

  const readCurrentDayFraction = (pos: Readonly<RingPos>): number | undefined => {
    if (typeof safeOpts.readDayFraction === 'function') {
      try {
        const v = safeOpts.readDayFraction();
        if (typeof v === 'number' && Number.isFinite(v)) return v;
      } catch {
        // Fall through to app.readCurrentView.
      }
    }
    if (app?.spec) {
      try {
        const timeS = app.readCurrentView?.()?.timeS;
        if (typeof timeS === 'number' && Number.isFinite(timeS)) {
          return floorMod(tAt(app.spec, pos, timeS, app.flags), 1);
        }
      } catch {
        // Fallback handled inside computeSolarClock.
      }
    }
    return undefined;
  };

  let latest: HabitatTelemetrySnapshot = computeHabitatTelemetry(app?.spec, safeReadLivePos(), {
    vs: 0,
    vu: 0,
    vh: 0,
  });

  const renderSnapshot = (snap: HabitatTelemetrySnapshot): void => {
    if (stopped || !pillBtn || !titleEl || cellLabels.length < 4 || cellVals.length < 4) return;
    pillBtn.setAttribute('aria-expanded', String(expanded));
    if (genBadgeEl) {
      genBadgeEl.textContent = `${snap.generatorId} · ${snap.habitatModeLabel}`;
    }
    if (stripBadgeEl) {
      if (snap.isCylinder && snap.stripBadge.kind !== 'continuous') {
        stripBadgeEl.hidden = false;
        stripBadgeEl.textContent = snap.stripBadge.label;
        stripBadgeEl.className =
          snap.stripBadge.kind === 'land'
            ? 'aw-ht-badge aw-ht-badge--land'
            : 'aw-ht-badge aw-ht-badge--window';
      } else {
        stripBadgeEl.hidden = true;
      }
    }
    if (solarValEl) {
      solarValEl.textContent = `${snap.solarClock.localTimeLabel} · ${snap.solarClock.phase}`;
    }
    if (weatherValEl) {
      weatherValEl.textContent = snap.weather
        ? snap.weather.summaryLabel
        : 'Standby (?flags=weather)';
    }
    if (genProfileValEl) {
      genProfileValEl.textContent = `${snap.generatorLabel} · ${snap.surfaceGravityG.toFixed(2)}g₀ → ${snap.effectiveGravityG.toFixed(2)}g`;
    }
    if (atmoValEl) {
      atmoValEl.textContent = `${snap.atmosphereState} (${snap.atmosphereDensity.toFixed(2)} atm)`;
    }
    if (seamRowEl && seamValEl) {
      if (snap.stripSeamProximityM !== null) {
        seamRowEl.hidden = false;
        seamValEl.textContent = `${formatDistanceM(snap.stripSeamProximityM)} to Land/Window seam`;
      } else {
        seamRowEl.hidden = true;
      }
    }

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
    const pos: RingPos = safeReadLivePos();
    const t = nowMs();
    if (!prevPos || !Number.isFinite(prevTimeMs)) {
      prevPos = { ts0: pos.ts0, s: pos.s, u: pos.u, h: pos.h };
      prevTimeMs = t;
      lastVel = { vs: 0, vu: 0, vh: 0 };
    } else {
      const dtS = (t - prevTimeMs) / 1_000;
      if (dtS >= 0.01 && dtS <= 5) {
        const C = app?.spec?.circumferenceM ?? 262_144;
        const ds = safeDeltaS(prevPos, pos, C);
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
    if (typeof safeOpts.readGroundH === 'function') {
      try {
        groundH = safeOpts.readGroundH(pos);
      } catch {
        groundH = undefined;
      }
    }

    const dayFraction = readCurrentDayFraction(pos);
    latest = computeHabitatTelemetry(app?.spec, pos, lastVel, groundH, {
      dayFraction,
      weather: latestWeather,
    });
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

  const getPhysicsCardMarkdown = (): string => buildAstrophysicsMarkdownCard(latest);

  const getTelemetrySnapshotText = (): string => buildTelemetrySnapshotText(latest);

  const handleCopyCard = async (): Promise<void> => {
    if (stopped) return;
    const text = getPhysicsCardMarkdown();
    let ok = false;
    try {
      ok =
        typeof safeOpts.copyText === 'function'
          ? Boolean(await Promise.resolve(safeOpts.copyText(text)))
          : await defaultCopyText(text, win, doc);
    } catch {
      ok = false;
    }
    if (stopped || !statusEl) return;
    statusEl.textContent = ok
      ? `Copied physics card for ${latest.ringName}.`
      : 'Clipboard unavailable — select and copy manually.';
  };

  const copyTelemetrySnapshot = async (): Promise<boolean> => {
    if (stopped) return false;
    const text = getTelemetrySnapshotText();
    let ok = false;
    try {
      ok =
        typeof safeOpts.copyText === 'function'
          ? Boolean(await Promise.resolve(safeOpts.copyText(text)))
          : await defaultCopyText(text, win, doc);
    } catch {
      ok = false;
    }
    if (!stopped && statusEl) {
      statusEl.textContent = ok
        ? `Copied telemetry snapshot for ${latest.ringName}.`
        : 'Clipboard unavailable — select and copy manually.';
    }
    return ok;
  };

  const onRootKeyDown = (ev: Event): void => {
    const keyEv = ev as KeyboardEvent;
    if (keyEv.isComposing || keyEv.keyCode === 229 || keyEv.defaultPrevented) return;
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

  const onWeatherEvent = (ev: Event): void => {
    if (stopped) return;
    const parsed = extractHabitatWeather((ev as CustomEvent<unknown>).detail);
    if (!parsed) return;
    latestWeather = parsed;
    latest = { ...latest, weather: parsed };
    renderSnapshot(latest);
    dispatchDocEvent(doc, HABITAT_TELEMETRY_EVENT, { expanded, snapshot: latest });
  };

  const shouldMountHud =
    safeOpts.mountHud !== false && doc !== null && typeof doc.createElement === 'function';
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

    const badges = doc.createElement('div');
    badges.className = 'aw-ht-badges';
    genBadgeEl = doc.createElement('span');
    genBadgeEl.className = 'aw-ht-badge';
    genBadgeEl.setAttribute('data-ht-badge', 'generator');
    stripBadgeEl = doc.createElement('span');
    stripBadgeEl.className = 'aw-ht-badge';
    stripBadgeEl.setAttribute('data-ht-badge', 'strip');
    stripBadgeEl.hidden = true;
    badges.appendChild(genBadgeEl);
    badges.appendChild(stripBadgeEl);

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

    const envRow = doc.createElement('div');
    envRow.className = 'aw-ht-env-row';

    const solarCell = doc.createElement('div');
    solarCell.className = 'aw-ht-cell';
    const solarLbl = doc.createElement('span');
    solarLbl.className = 'aw-ht-label';
    solarLbl.textContent = 'Local Solar Clock';
    solarValEl = doc.createElement('span');
    solarValEl.className = 'aw-ht-val';
    solarValEl.setAttribute('data-ht-val', 'solar');
    solarCell.appendChild(solarLbl);
    solarCell.appendChild(solarValEl);

    const weatherCell = doc.createElement('div');
    weatherCell.className = 'aw-ht-cell';
    const weatherLbl = doc.createElement('span');
    weatherLbl.className = 'aw-ht-label';
    weatherLbl.textContent = 'Live Weather';
    weatherValEl = doc.createElement('span');
    weatherValEl.className = 'aw-ht-val';
    weatherValEl.setAttribute('data-ht-val', 'weather');
    weatherCell.appendChild(weatherLbl);
    weatherCell.appendChild(weatherValEl);

    envRow.appendChild(solarCell);
    envRow.appendChild(weatherCell);

    // v3 World Generator & Atmosphere Profile row (`g0 -> g(h)` + Breathable/Thin/Airless Vacuum)
    const profileRow = doc.createElement('div');
    profileRow.className = 'aw-ht-profile-row';
    profileRow.setAttribute('data-ht-row', 'profile');

    const genProfileCell = doc.createElement('div');
    genProfileCell.className = 'aw-ht-cell';
    const genProfileLbl = doc.createElement('span');
    genProfileLbl.className = 'aw-ht-label';
    genProfileLbl.textContent = 'Generator & g₀ → g(h)';
    genProfileValEl = doc.createElement('span');
    genProfileValEl.className = 'aw-ht-val';
    genProfileValEl.setAttribute('data-ht-val', 'generator-profile');
    genProfileCell.appendChild(genProfileLbl);
    genProfileCell.appendChild(genProfileValEl);

    const atmoCell = doc.createElement('div');
    atmoCell.className = 'aw-ht-cell';
    const atmoLbl = doc.createElement('span');
    atmoLbl.className = 'aw-ht-label';
    atmoLbl.textContent = 'Atmosphere';
    atmoValEl = doc.createElement('span');
    atmoValEl.className = 'aw-ht-val';
    atmoValEl.setAttribute('data-ht-val', 'atmosphere');
    atmoCell.appendChild(atmoLbl);
    atmoCell.appendChild(atmoValEl);

    profileRow.appendChild(genProfileCell);
    profileRow.appendChild(atmoCell);

    // v3 Option B Strip Seam Proximity row (cleanly hidden on Open Rings & Option A)
    seamRowEl = doc.createElement('div');
    seamRowEl.className = 'aw-ht-seam-row';
    seamRowEl.setAttribute('data-ht-row', 'seam');
    seamRowEl.hidden = true;
    const seamLbl = doc.createElement('span');
    seamLbl.className = 'aw-ht-label';
    seamLbl.textContent = 'Option B Seam Proximity';
    seamValEl = doc.createElement('span');
    seamValEl.className = 'aw-ht-val';
    seamValEl.setAttribute('data-ht-val', 'seam-proximity');
    seamRowEl.appendChild(seamLbl);
    seamRowEl.appendChild(seamValEl);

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

    const actionsRow = doc.createElement('div');
    actionsRow.className = 'aw-ht-actions';
    const copyGroup = doc.createElement('div');
    copyGroup.className = 'aw-ht-copy-group';

    const copyBtn = doc.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'aw-ht-copy';
    copyBtn.setAttribute('data-action', 'copy-card');
    copyBtn.textContent = 'Copy Physics Card';
    copyBtn.addEventListener('click', () => {
      void handleCopyCard();
    });

    const copySnapshotBtn = doc.createElement('button');
    copySnapshotBtn.type = 'button';
    copySnapshotBtn.className = 'aw-ht-copy aw-ht-copy--secondary';
    copySnapshotBtn.setAttribute('data-action', 'copy-snapshot');
    copySnapshotBtn.textContent = 'Copy Telemetry Snapshot';
    copySnapshotBtn.addEventListener('click', () => {
      void copyTelemetrySnapshot();
    });

    copyGroup.appendChild(copyBtn);
    copyGroup.appendChild(copySnapshotBtn);

    statusEl = doc.createElement('span');
    statusEl.className = 'aw-ht-status';
    statusEl.setAttribute('role', 'status');
    statusEl.setAttribute('aria-live', 'polite');
    actionsRow.appendChild(copyGroup);
    actionsRow.appendChild(statusEl);

    stripEl.appendChild(head);
    stripEl.appendChild(badges);
    stripEl.appendChild(grid);
    stripEl.appendChild(profileRow);
    stripEl.appendChild(seamRowEl);
    stripEl.appendChild(envRow);
    stripEl.appendChild(meterWrapEl);
    stripEl.appendChild(actionsRow);

    rootEl.appendChild(pillBtn);
    rootEl.appendChild(stripEl);
    rootEl.addEventListener('keydown', onRootKeyDown);
    (doc.body ?? doc.documentElement)?.appendChild(rootEl);
  }

  const onWindowKeyDown = (ev: Event): void => {
    if (stopped) return;
    const keyEv = ev as KeyboardEvent;
    if (expanded && shouldHandleHtEscape(keyEv, doc)) {
      keyEv.preventDefault?.();
      setExpanded(false);
      if (!isHtCleanViewActive(doc)) pillBtn?.focus?.();
      return;
    }
    if (!shouldToggleHabitatTelemetry(keyEv, doc)) return;
    keyEv.preventDefault?.();
    toggleExpanded();
  };
  // Capture phase ensures Escape closes the strip before packages/input/capture.ts intercepts it.
  win?.addEventListener?.('keydown', onWindowKeyDown, true);
  // Subscribe to `arcward:weather` on window (+ document fallback) and detach both cleanly in stop().
  win?.addEventListener?.(HABITAT_WEATHER_EVENT, onWeatherEvent);
  doc?.addEventListener?.(HABITAT_WEATHER_EVENT, onWeatherEvent);

  let offView: (() => void) | undefined;
  try {
    offView = app?.sim?.on?.('view', () => {
      if (!stopped) sampleNow();
    });
  } catch {
    offView = undefined;
  }

  let offRing: (() => void) | undefined;
  try {
    offRing = app?.onRingChange?.(() => {
      if (stopped) return;
      prevPos = null;
      prevTimeMs = Number.NaN;
      lastVel = { vs: 0, vu: 0, vh: 0 };
      latestWeather = null;
      sampleNow();
    });
  } catch {
    offRing = undefined;
  }

  const isDocHidden = (): boolean => {
    if (!doc) return false;
    try {
      return doc.hidden === true || doc.visibilityState === 'hidden';
    } catch {
      return false;
    }
  };

  sampleNow();
  if (sampleMs > 0) {
    timer = setInterval(() => {
      if (!stopped && !isDocHidden()) sampleNow();
    }, sampleMs);
    (timer as { unref?: () => void }).unref?.();
  }

  return {
    get expanded(): boolean {
      return expanded && !stopped;
    },
    setExpanded,
    toggleExpanded,
    sampleNow,
    getSnapshot: () => latest,
    getPhysicsCardMarkdown,
    getTelemetrySnapshotText,
    copyTelemetrySnapshot,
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
      safeCall(() => win?.removeEventListener?.(HABITAT_WEATHER_EVENT, onWeatherEvent));
      safeCall(() => doc?.removeEventListener?.(HABITAT_WEATHER_EVENT, onWeatherEvent));
      safeCall(() => rootEl?.removeEventListener?.('keydown', onRootKeyDown));
      safeCall(() => rootEl?.remove?.());
      rootEl = null;
      pillBtn = null;
      stripEl = null;
      titleEl = null;
      genBadgeEl = null;
      stripBadgeEl = null;
      cellLabels = [];
      cellVals = [];
      solarValEl = null;
      weatherValEl = null;
      genProfileValEl = null;
      atmoValEl = null;
      seamRowEl = null;
      seamValEl = null;
      meterWrapEl = null;
      meterLabelEl = null;
      meterTrackEl = null;
      meterFillEl = null;
      statusEl = null;
      safeCall(releaseStyle);
      releaseStyle = null;
    },
  };
}
