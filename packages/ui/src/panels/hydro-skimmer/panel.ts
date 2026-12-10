// Dormant River Hydro-Skimmer & Cascade Launch HUD panel
// (`packages/ui/src/panels/hydro-skimmer`, #173 Mechanic #5).
// Stays completely dormant (`el.hidden = true`, zero child DOM nodes, zero `<style>` injection,
// zero per-frame work) until activated via `HYDRO_SKIMMER_EVENT` or `applySnapshot()`.
// Zero innerHTML, zero !important, zero .aw-ui[hidden], and zero @arcward/sim/@arcward/audio/@arcward/light/@arcward/worldgen imports.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import {
  buildSkimmerProfileGeometry,
  formatCascadeHandoffBadge,
  formatRiverCurrentLine,
  formatSkimmerGauge,
  HYDRO_SKIMMER_DEFAULT_MAX_SPEED_MPS,
  HYDRO_SKIMMER_EVENT,
  HYDRO_SKIMMER_READY_EVENT,
  HYDRO_SKIMMER_SVG_HEIGHT,
  HYDRO_SKIMMER_SVG_WIDTH,
  type HydroSkimmerHudDetail,
  type NormalizedHydroSkimmerDetail,
  normalizeHydroSkimmerDetail,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const HYDRO_SKIMMER_CSS = `
.aw-panel.aw-p-hydro-skimmer {
  min-width: 15.5em;
  max-width: min(20.5em, calc(100vw - 24px));
  max-width: min(20.5em, calc(100dvw - 24px));
  padding: 0.54em 0.78em;
  border-radius: var(--aw-radius, 0.8em);
  background: var(--aw-bg, rgb(10 14 22 / var(--aw-bg-alpha, 0.88)));
  background-color: var(--aw-bg, rgb(10 14 22 / var(--aw-bg-alpha, 0.88)));
  color: var(--aw-text, #f4f7fc);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.24));
  font-variant-numeric: tabular-nums;
}
.aw-panel.aw-p-hydro-skimmer[hidden],
html.aw-clean .aw-panel.aw-p-hydro-skimmer,
body.aw-clean .aw-panel.aw-p-hydro-skimmer,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-hydro-skimmer,
.aw-ui.aw-clean .aw-panel.aw-p-hydro-skimmer,
.aw-clean .aw-panel.aw-p-hydro-skimmer {
  display: none;
}
.aw-p-hydro-skimmer .aw-hs-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.55em;
}
.aw-p-hydro-skimmer .aw-hs-speed {
  font-size: 0.98em;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--aw-text, #f4f7fc);
  white-space: nowrap;
}
.aw-p-hydro-skimmer .aw-hs-speed[data-regime="planing"] {
  color: #a8f8c4;
}
.aw-p-hydro-skimmer .aw-hs-speed[data-regime="foil-borne"] {
  color: #8eeeff;
}
.aw-p-hydro-skimmer .aw-hs-speed[data-regime="cavitating"] {
  color: #ffd479;
}
.aw-p-hydro-skimmer .aw-hs-regime {
  font-size: 0.74em;
  font-weight: 600;
  padding: 0.1em 0.45em;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.26);
  background: rgb(255 255 255 / 0.09);
  color: #e6f0ff;
  white-space: nowrap;
}
.aw-p-hydro-skimmer .aw-hs-regime[data-regime="foil-borne"] {
  border-color: rgb(142 238 255 / 0.52);
  color: #a6f3ff;
}
.aw-p-hydro-skimmer .aw-hs-regime[data-regime="cavitating"] {
  border-color: rgb(255 212 121 / 0.58);
  color: #ffe09e;
}
.aw-p-hydro-skimmer .aw-hs-bar {
  position: relative;
  height: 0.48em;
  margin-top: 0.36em;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.16);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.22));
  overflow: hidden;
}
.aw-p-hydro-skimmer .aw-hs-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 100%;
  transform-origin: left center;
  transform: scaleX(0);
  background: #8aa7cc;
  transition: transform 0.09s linear;
  will-change: transform;
}
.aw-p-hydro-skimmer .aw-hs-fill[data-regime="planing"] {
  background: var(--aw-good, #7ef2a6);
}
.aw-p-hydro-skimmer .aw-hs-fill[data-regime="foil-borne"] {
  background: #7ce6ff;
}
.aw-p-hydro-skimmer .aw-hs-fill[data-regime="cavitating"] {
  background: #ffd07b;
}
.aw-p-hydro-skimmer .aw-hs-tick {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1.5px;
  pointer-events: none;
}
.aw-p-hydro-skimmer .aw-hs-tick-takeoff {
  background: rgb(142 238 255 / 0.95);
}
.aw-p-hydro-skimmer .aw-hs-tick-cav {
  background: rgb(255 212 121 / 0.95);
}
.aw-p-hydro-skimmer .aw-hs-drag {
  margin-top: 0.28em;
  font-size: 0.74em;
  color: #d6e2f2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-p-hydro-skimmer .aw-hs-profile-wrap {
  margin-top: 0.34em;
}
.aw-p-hydro-skimmer .aw-hs-profile {
  display: block;
  width: 100%;
  height: 2.55em;
  border-radius: 0.38em;
  background: rgb(255 255 255 / 0.06);
  border: 1px solid rgb(255 255 255 / 0.16);
}
.aw-p-hydro-skimmer .aw-hs-wave {
  fill: none;
  stroke: #7ce6ff;
  stroke-width: 1.4;
  stroke-linecap: round;
}
.aw-p-hydro-skimmer .aw-hs-strut {
  fill: none;
  stroke: #d6e2f2;
  stroke-width: 1.6;
  stroke-linecap: round;
}
.aw-p-hydro-skimmer .aw-hs-hull {
  fill: #f4f7fc;
  stroke: #0b111c;
  stroke-width: 1;
}
.aw-p-hydro-skimmer .aw-hs-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
  margin-top: 0.28em;
  font-size: 0.72em;
  color: #d0dcf0;
}
.aw-p-hydro-skimmer .aw-hs-current {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-p-hydro-skimmer .aw-hs-badge {
  flex: 0 0 auto;
  padding: 0.08em 0.42em;
  border-radius: 999px;
  border: 1px solid rgb(126 242 166 / 0.55);
  background: rgb(126 242 166 / 0.14);
  color: #a8f8c4;
  font-weight: 600;
  white-space: nowrap;
}
.aw-p-hydro-skimmer .aw-hs-badge[data-kind="warning"] {
  border-color: rgb(255 212 121 / 0.62);
  background: rgb(255 212 121 / 0.16);
  color: #ffe09e;
}
.aw-p-hydro-skimmer .aw-hs-badge[hidden] {
  display: none;
}
.aw-p-hydro-skimmer .aw-hs-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-hydro-skimmer .aw-hs-fill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-hydro-skimmer {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: Highlight;
  }
  .aw-p-hydro-skimmer .aw-hs-speed,
  .aw-p-hydro-skimmer .aw-hs-speed[data-regime="planing"],
  .aw-p-hydro-skimmer .aw-hs-speed[data-regime="foil-borne"],
  .aw-p-hydro-skimmer .aw-hs-speed[data-regime="cavitating"],
  .aw-p-hydro-skimmer .aw-hs-regime,
  .aw-p-hydro-skimmer .aw-hs-regime[data-regime="foil-borne"],
  .aw-p-hydro-skimmer .aw-hs-regime[data-regime="cavitating"],
  .aw-p-hydro-skimmer .aw-hs-drag,
  .aw-p-hydro-skimmer .aw-hs-foot,
  .aw-p-hydro-skimmer .aw-hs-current {
    color: CanvasText;
  }
  .aw-p-hydro-skimmer .aw-hs-regime,
  .aw-p-hydro-skimmer .aw-hs-regime[data-regime="foil-borne"],
  .aw-p-hydro-skimmer .aw-hs-regime[data-regime="cavitating"] {
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-p-hydro-skimmer .aw-hs-badge,
  .aw-p-hydro-skimmer .aw-hs-badge[data-kind="warning"] {
    forced-color-adjust: none;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-p-hydro-skimmer .aw-hs-bar,
  .aw-p-hydro-skimmer .aw-hs-profile {
    forced-color-adjust: none;
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-p-hydro-skimmer .aw-hs-fill,
  .aw-p-hydro-skimmer .aw-hs-fill[data-regime="planing"],
  .aw-p-hydro-skimmer .aw-hs-fill[data-regime="foil-borne"],
  .aw-p-hydro-skimmer .aw-hs-fill[data-regime="cavitating"] {
    forced-color-adjust: none;
    background: Highlight;
  }
  .aw-p-hydro-skimmer .aw-hs-tick-takeoff,
  .aw-p-hydro-skimmer .aw-hs-tick-cav {
    forced-color-adjust: none;
    background: CanvasText;
  }
  .aw-p-hydro-skimmer .aw-hs-wave {
    stroke: Highlight;
  }
  .aw-p-hydro-skimmer .aw-hs-strut {
    stroke: CanvasText;
  }
  .aw-p-hydro-skimmer .aw-hs-hull {
    fill: Highlight;
    stroke: Canvas;
  }
}
`;

const styleRefs = new WeakMap<Document, { style: HTMLStyleElement; refs: number }>();

function acquireHeadStyle(doc: Document): HTMLStyleElement | null {
  if (!doc.head || typeof doc.createElement !== 'function') return null;
  const existing = styleRefs.get(doc);
  if (existing) {
    existing.refs += 1;
    if (!existing.style.isConnected) {
      doc.head.append(existing.style);
    }
    return existing.style;
  }
  const style = doc.createElement('style');
  style.setAttribute('data-aw-style', 'hydro-skimmer');
  style.textContent = HYDRO_SKIMMER_CSS;
  doc.head.append(style);
  styleRefs.set(doc, { style, refs: 1 });
  return style;
}

function releaseHeadStyle(doc: Document): void {
  const existing = styleRefs.get(doc);
  if (!existing) return;
  existing.refs -= 1;
  if (existing.refs <= 0) {
    existing.style.remove();
    styleRefs.delete(doc);
  }
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs?: Record<string, string>,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, v);
    }
  }
  return el;
}

export interface HydroSkimmerPanelHandle extends PanelInstance {
  /** Applies a snapshot directly (convenient for unit/workbench tests without DOM event dispatch). */
  applySnapshot(detail: HydroSkimmerHudDetail): void;
  destroy(): void;
}

/**
 * Mounts the dormant River Hydro-Skimmer & Cascade Launch HUD panel onto `host`.
 * Stays hidden (`host.hidden = true`, zero child DOM nodes, zero `<style>` injection) until activated.
 */
export function mountHydroSkimmerPanel(host: HTMLElement): HydroSkimmerPanelHandle {
  const doc = host.ownerDocument ?? document;
  host.classList.add('aw-panel', 'aw-p-hydro-skimmer');
  host.hidden = true;

  let destroyed = false;
  let built = false;
  let styleAcquired = false;

  let speedEl: HTMLElement | null = null;
  let regimeEl: HTMLElement | null = null;
  let barEl: HTMLElement | null = null;
  let fillEl: HTMLElement | null = null;
  let takeoffTickEl: HTMLElement | null = null;
  let cavTickEl: HTMLElement | null = null;
  let dragEl: HTMLElement | null = null;
  let svgRootEl: SVGSVGElement | null = null;
  let wavePathEl: SVGPathElement | null = null;
  let strutPathEl: SVGPathElement | null = null;
  let hullPathEl: SVGPathElement | null = null;
  let currentEl: HTMLElement | null = null;
  let badgeEl: HTMLElement | null = null;
  let liveEl: HTMLElement | null = null;

  let lastFillTransform = '';
  let lastTakeoffLeft = '';
  let lastCavLeft = '';
  let lastWavePath = '';
  let lastStrutPath = '';
  let lastHullPath = '';
  let lastAnnouncedKey = '';

  const ensureDom = (): void => {
    if (built || destroyed) return;
    built = true;
    if (acquireHeadStyle(doc) !== null) {
      styleAcquired = true;
    }

    host.setAttribute('role', 'region');
    host.setAttribute('aria-label', 'River hydro-skimmer lift and cascade launch telemetry');

    speedEl = h('span', { class: 'aw-hs-speed', 'data-regime': 'displacement' }, '0.0 m/s ≈');
    regimeEl = h('span', { class: 'aw-hs-regime', 'data-regime': 'displacement' }, 'Displacement');
    const head = h('div', { class: 'aw-hs-head' }, speedEl, regimeEl);

    fillEl = h('div', { class: 'aw-hs-fill', 'data-regime': 'displacement' });
    takeoffTickEl = h('div', {
      class: 'aw-hs-tick aw-hs-tick-takeoff',
      'data-threshold': 'takeoff',
      'aria-hidden': 'true',
    });
    cavTickEl = h('div', {
      class: 'aw-hs-tick aw-hs-tick-cav',
      'data-threshold': 'cavitation',
      'aria-hidden': 'true',
    });
    barEl = h(
      'div',
      {
        class: 'aw-hs-bar',
        role: 'meter',
        'aria-label': 'Hydrofoil lift and regime gauge',
        'aria-valuemin': '0',
        'aria-valuemax': String(HYDRO_SKIMMER_DEFAULT_MAX_SPEED_MPS),
        'aria-valuenow': '0',
        'aria-valuetext': '0.0 m/s · Displacement',
      },
      fillEl,
      takeoffTickEl,
      cavTickEl,
    );

    dragEl = h('div', { class: 'aw-hs-drag' }, 'Takeoff 8.6 m/s · hull drag');

    const w = HYDRO_SKIMMER_SVG_WIDTH;
    const ht = HYDRO_SKIMMER_SVG_HEIGHT;
    svgRootEl = svgEl(doc, 'svg', {
      class: 'aw-hs-profile',
      viewBox: `0 0 ${w} ${ht}`,
      role: 'img',
      'aria-label': 'Hydrofoil ride height and wave clearance profile',
    });
    wavePathEl = svgEl(doc, 'path', { class: 'aw-hs-wave', d: '' });
    strutPathEl = svgEl(doc, 'path', { class: 'aw-hs-strut', d: '' });
    hullPathEl = svgEl(doc, 'path', { class: 'aw-hs-hull', d: '' });
    svgRootEl.append(wavePathEl, strutPathEl, hullPathEl);
    const profileWrap = h('div', { class: 'aw-hs-profile-wrap' }, svgRootEl);

    currentEl = h('span', { class: 'aw-hs-current' }, 'River +0.0 m/s · 0.00 g Cor');
    badgeEl = h('span', { class: 'aw-hs-badge', 'data-role': 'handoff', hidden: '' }, '');
    const foot = h('div', { class: 'aw-hs-foot' }, currentEl, badgeEl);

    liveEl = h('div', { class: 'aw-hs-live', 'aria-live': 'polite', 'aria-atomic': 'true' });

    host.append(head, barEl, dragEl, profileWrap, foot, liveEl);
  };

  const applyNormalized = (detail: NormalizedHydroSkimmerDetail): void => {
    if (destroyed) return;
    if (!detail.active || !detail.visible) {
      host.hidden = true;
      return;
    }

    ensureDom();
    host.hidden = false;

    const gauge = formatSkimmerGauge(detail);
    const riverLine = formatRiverCurrentLine(detail);
    const badgeText = formatCascadeHandoffBadge(detail);

    if (speedEl) {
      setText(speedEl, gauge.speedText);
      setAttr(speedEl, 'data-regime', gauge.regime);
    }
    if (regimeEl) {
      setText(regimeEl, gauge.regimeLabel);
      setAttr(regimeEl, 'data-regime', gauge.regime);
    }
    if (barEl) {
      setAttr(barEl, 'aria-valuemax', gauge.gaugeCeilingMps.toFixed(1));
      setAttr(barEl, 'aria-valuenow', detail.waterRelativeSpeedMps.toFixed(1));
      setAttr(
        barEl,
        'aria-valuetext',
        `${gauge.speedText} · ${gauge.regimeLabel} · ${gauge.dragText}`,
      );
    }
    if (fillEl) {
      setAttr(fillEl, 'data-regime', gauge.regime);
      const nextTransform = `scaleX(${Number(gauge.gaugeFraction.toFixed(3))})`;
      if (nextTransform !== lastFillTransform) {
        fillEl.style.transform = nextTransform;
        lastFillTransform = nextTransform;
      }
    }
    if (takeoffTickEl) {
      const nextLeft = `${gauge.takeoffTickPercent.toFixed(2)}%`;
      if (nextLeft !== lastTakeoffLeft) {
        takeoffTickEl.style.left = nextLeft;
        lastTakeoffLeft = nextLeft;
      }
    }
    if (cavTickEl) {
      const nextLeft = `${gauge.cavitationTickPercent.toFixed(2)}%`;
      if (nextLeft !== lastCavLeft) {
        cavTickEl.style.left = nextLeft;
        lastCavLeft = nextLeft;
      }
    }
    if (dragEl) {
      setText(dragEl, gauge.dragText);
    }

    const geom = buildSkimmerProfileGeometry(detail);
    if (wavePathEl && geom.wavePath !== lastWavePath) {
      setAttr(wavePathEl, 'd', geom.wavePath);
      lastWavePath = geom.wavePath;
    }
    if (strutPathEl && geom.strutPath !== lastStrutPath) {
      setAttr(strutPathEl, 'd', geom.strutPath);
      lastStrutPath = geom.strutPath;
    }
    if (hullPathEl && geom.hullPath !== lastHullPath) {
      setAttr(hullPathEl, 'd', geom.hullPath);
      lastHullPath = geom.hullPath;
    }
    if (svgRootEl) {
      setAttr(
        svgRootEl,
        'aria-label',
        `Hydrofoil profile: ${gauge.regimeLabel}, ride height ${detail.rideHeightM.toFixed(2)} m, wave clearance ${geom.clearanceM.toFixed(2)} m`,
      );
    }

    if (currentEl) {
      setText(currentEl, riverLine);
    }
    if (badgeEl) {
      if (badgeText) {
        setText(badgeEl, badgeText);
        setAttr(badgeEl, 'data-kind', detail.cavitating ? 'warning' : 'handoff');
        badgeEl.hidden = false;
      } else {
        setText(badgeEl, '');
        badgeEl.hidden = true;
      }
    }

    // Announce strictly on regime or cascade-handoff state transitions (never spam every tick).
    const announceKey = `${gauge.regime}:${detail.gliderHandoffReady ? 'launch' : 'skim'}`;
    if (liveEl && announceKey !== lastAnnouncedKey) {
      lastAnnouncedKey = announceKey;
      const launchSuffix = detail.gliderHandoffReady ? ', cascade glider launch ready' : '';
      setText(liveEl, `${gauge.regimeLabel}, ${gauge.speedText}${launchSuffix}`);
    }
  };

  const applySnapshot = (detail: HydroSkimmerHudDetail): void => {
    const normalized = normalizeHydroSkimmerDetail(detail);
    if (!normalized) return;
    applyNormalized(normalized);
  };

  const onEvent = (ev: Event): void => {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const custom = ev as CustomEvent<unknown>;
    const normalized = normalizeHydroSkimmerDetail(custom.detail);
    if (!normalized) return;
    applyNormalized(normalized);
  };

  doc.addEventListener(HYDRO_SKIMMER_EVENT, onEvent);
  try {
    doc.dispatchEvent(new CustomEvent(HYDRO_SKIMMER_READY_EVENT));
  } catch {
    // Best-effort replay request; a throwing host listener must not abort mount.
  }

  return {
    applySnapshot,
    // Event-driven panel: render() is an O(1) zero-allocation no-op on normal UI flushes.
    render() {},
    destroy() {
      if (destroyed) return;
      destroyed = true;
      built = false;
      lastFillTransform = '';
      lastTakeoffLeft = '';
      lastCavLeft = '';
      lastWavePath = '';
      lastStrutPath = '';
      lastHullPath = '';
      lastAnnouncedKey = '';
      doc.removeEventListener(HYDRO_SKIMMER_EVENT, onEvent);
      if (styleAcquired) {
        styleAcquired = false;
        releaseHeadStyle(doc);
      }
      host.replaceChildren();
      host.removeAttribute('role');
      host.removeAttribute('aria-label');
      host.hidden = true;
      speedEl = null;
      regimeEl = null;
      barEl = null;
      fillEl = null;
      takeoffTickEl = null;
      cavTickEl = null;
      dragEl = null;
      svgRootEl = null;
      wavePathEl = null;
      strutPathEl = null;
      hullPathEl = null;
      currentEl = null;
      badgeEl = null;
      liveEl = null;
    },
  };
}

const panel: Panel = {
  id: 'hydro-skimmer',
  area: 'bottom-left',
  order: 28,
  mount({ el }) {
    return mountHydroSkimmerPanel(el);
  },
};

export default panel;
