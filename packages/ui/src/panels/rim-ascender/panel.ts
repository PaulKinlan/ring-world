// Dormant Rim-Wall Vacuum Sky-Track & Ascender Telemetry HUD panel
// (`packages/ui/src/panels/rim-ascender`, #173).
// Stays completely dormant (`el.hidden = true`, zero child DOM nodes, zero `<style>` injection,
// zero per-frame work) until activated via `RIM_ASCENDER_EVENT` or `applySnapshot()`.
// Zero innerHTML, zero !important, zero .aw-ui[hidden], and zero @arcward/sim/@arcward/light/@arcward/worldgen imports.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import {
  buildRimProfileGeometry,
  formatAltitudeGauge,
  formatLoadTelemetryLine,
  formatThresholdLegend,
  formatVacuumSavingsBadge,
  type NormalizedRimAscenderDetail,
  normalizeRimAscenderDetail,
  RIM_ASCENDER_DEFAULT_CEILING_M,
  RIM_ASCENDER_EVENT,
  RIM_ASCENDER_READY_EVENT,
  RIM_ASCENDER_SVG_HEIGHT,
  RIM_ASCENDER_SVG_WIDTH,
  type RimAscenderHudDetail,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const RIM_ASCENDER_CSS = `
.aw-panel.aw-p-rim-ascender {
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
.aw-panel.aw-p-rim-ascender[hidden],
html.aw-clean .aw-panel.aw-p-rim-ascender,
body.aw-clean .aw-panel.aw-p-rim-ascender,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-rim-ascender,
.aw-ui.aw-clean .aw-panel.aw-p-rim-ascender,
.aw-clean .aw-panel.aw-p-rim-ascender {
  display: none;
}
.aw-p-rim-ascender .aw-ra-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.55em;
}
.aw-p-rim-ascender .aw-ra-alt {
  font-size: 0.98em;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--aw-text, #f4f7fc);
  white-space: nowrap;
}
.aw-p-rim-ascender .aw-ra-alt[data-zone="pressurized"] {
  color: #ffd479;
}
.aw-p-rim-ascender .aw-ra-alt[data-zone="vacuum"] {
  color: #8eeeff;
}
.aw-p-rim-ascender .aw-ra-phase {
  font-size: 0.74em;
  font-weight: 600;
  padding: 0.1em 0.45em;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.26);
  background: rgb(255 255 255 / 0.09);
  color: #e6f0ff;
  white-space: nowrap;
}
.aw-p-rim-ascender .aw-ra-phase[data-phase="vacuum-cruise"] {
  border-color: rgb(142 238 255 / 0.52);
  color: #a6f3ff;
}
.aw-p-rim-ascender .aw-ra-phase[data-phase="reentry"] {
  border-color: rgb(255 212 121 / 0.52);
  color: #ffe09e;
}
.aw-p-rim-ascender .aw-ra-bar {
  position: relative;
  height: 0.48em;
  margin-top: 0.36em;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.16);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.22));
  overflow: hidden;
}
.aw-p-rim-ascender .aw-ra-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 100%;
  transform-origin: left center;
  transform: scaleX(0);
  background: var(--aw-good, #7ef2a6);
  transition: transform 0.09s linear;
  will-change: transform;
}
.aw-p-rim-ascender .aw-ra-fill[data-zone="pressurized"] {
  background: #ffd07b;
}
.aw-p-rim-ascender .aw-ra-fill[data-zone="vacuum"] {
  background: #7ce6ff;
}
.aw-p-rim-ascender .aw-ra-tick {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 1.5px;
  pointer-events: none;
}
.aw-p-rim-ascender .aw-ra-tick-press {
  background: rgb(255 212 121 / 0.9);
}
.aw-p-rim-ascender .aw-ra-tick-vac {
  background: rgb(142 238 255 / 0.95);
}
.aw-p-rim-ascender .aw-ra-meta {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5em;
  margin-top: 0.28em;
  font-size: 0.74em;
  color: #d6e2f2;
}
.aw-p-rim-ascender .aw-ra-density {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-p-rim-ascender .aw-ra-thresholds {
  font-size: 0.92em;
  color: #c2d2e8;
  white-space: nowrap;
}
.aw-p-rim-ascender .aw-ra-profile-wrap {
  margin-top: 0.34em;
}
.aw-p-rim-ascender .aw-ra-profile {
  display: block;
  width: 100%;
  height: 2.65em;
  border-radius: 0.38em;
  background: rgb(255 255 255 / 0.06);
  border: 1px solid rgb(255 255 255 / 0.16);
}
.aw-p-rim-ascender .aw-ra-base {
  stroke: rgb(255 255 255 / 0.35);
  stroke-width: 1;
}
.aw-p-rim-ascender .aw-ra-line-press {
  stroke: rgb(255 212 121 / 0.55);
  stroke-width: 1;
  stroke-dasharray: 2.5 2.5;
}
.aw-p-rim-ascender .aw-ra-line-vac {
  stroke: rgb(142 238 255 / 0.65);
  stroke-width: 1;
  stroke-dasharray: 3.5 2.5;
}
.aw-p-rim-ascender .aw-ra-seg-climb {
  fill: none;
  stroke: #9ef5b8;
  stroke-width: 1.8;
  stroke-linecap: round;
}
.aw-p-rim-ascender .aw-ra-seg-cruise {
  fill: none;
  stroke: #7ce6ff;
  stroke-width: 2;
  stroke-linecap: round;
}
.aw-p-rim-ascender .aw-ra-seg-reentry {
  fill: none;
  stroke: #ffd07b;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-dasharray: 4 2.2;
}
.aw-p-rim-ascender .aw-ra-marker {
  fill: #ffffff;
  stroke: #0b111c;
  stroke-width: 1.3;
}
.aw-p-rim-ascender .aw-ra-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
  margin-top: 0.28em;
  font-size: 0.72em;
  color: #d0dcf0;
}
.aw-p-rim-ascender .aw-ra-loads {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-p-rim-ascender .aw-ra-savings {
  flex: 0 0 auto;
  padding: 0.08em 0.42em;
  border-radius: 999px;
  border: 1px solid rgb(126 242 166 / 0.55);
  background: rgb(126 242 166 / 0.14);
  color: #a8f8c4;
  font-weight: 600;
  white-space: nowrap;
}
.aw-p-rim-ascender .aw-ra-savings[hidden] {
  display: none;
}
.aw-p-rim-ascender .aw-ra-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-rim-ascender .aw-ra-fill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-rim-ascender {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: Highlight;
  }
  .aw-p-rim-ascender .aw-ra-alt,
  .aw-p-rim-ascender .aw-ra-alt[data-zone="pressurized"],
  .aw-p-rim-ascender .aw-ra-alt[data-zone="vacuum"],
  .aw-p-rim-ascender .aw-ra-phase,
  .aw-p-rim-ascender .aw-ra-phase[data-phase="vacuum-cruise"],
  .aw-p-rim-ascender .aw-ra-phase[data-phase="reentry"],
  .aw-p-rim-ascender .aw-ra-meta,
  .aw-p-rim-ascender .aw-ra-density,
  .aw-p-rim-ascender .aw-ra-thresholds,
  .aw-p-rim-ascender .aw-ra-foot,
  .aw-p-rim-ascender .aw-ra-loads {
    color: CanvasText;
  }
  .aw-p-rim-ascender .aw-ra-phase,
  .aw-p-rim-ascender .aw-ra-phase[data-phase="vacuum-cruise"],
  .aw-p-rim-ascender .aw-ra-phase[data-phase="reentry"] {
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-p-rim-ascender .aw-ra-savings {
    forced-color-adjust: none;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-p-rim-ascender .aw-ra-bar,
  .aw-p-rim-ascender .aw-ra-profile {
    forced-color-adjust: none;
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-p-rim-ascender .aw-ra-fill,
  .aw-p-rim-ascender .aw-ra-fill[data-zone="pressurized"],
  .aw-p-rim-ascender .aw-ra-fill[data-zone="vacuum"] {
    forced-color-adjust: none;
    background: Highlight;
  }
  .aw-p-rim-ascender .aw-ra-tick-press,
  .aw-p-rim-ascender .aw-ra-tick-vac {
    forced-color-adjust: none;
    background: CanvasText;
  }
  .aw-p-rim-ascender .aw-ra-base,
  .aw-p-rim-ascender .aw-ra-line-press,
  .aw-p-rim-ascender .aw-ra-line-vac,
  .aw-p-rim-ascender .aw-ra-seg-climb,
  .aw-p-rim-ascender .aw-ra-seg-reentry {
    stroke: CanvasText;
  }
  .aw-p-rim-ascender .aw-ra-seg-cruise {
    stroke: Highlight;
  }
  .aw-p-rim-ascender .aw-ra-marker {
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
  style.setAttribute('data-aw-style', 'rim-ascender');
  style.textContent = RIM_ASCENDER_CSS;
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

export interface RimAscenderPanelHandle extends PanelInstance {
  /** Applies a snapshot directly (convenient for unit/workbench tests without DOM event dispatch). */
  applySnapshot(detail: RimAscenderHudDetail): void;
  destroy(): void;
}

/**
 * Mounts the dormant Rim-Wall Vacuum Sky-Track & Ascender Telemetry HUD panel onto `host`.
 * Stays hidden (`host.hidden = true`, zero child DOM nodes, zero `<style>` injection) until activated.
 */
export function mountRimAscenderPanel(host: HTMLElement): RimAscenderPanelHandle {
  const doc = host.ownerDocument ?? document;
  host.classList.add('aw-panel', 'aw-p-rim-ascender');
  host.hidden = true;

  let destroyed = false;
  let built = false;
  let styleAcquired = false;

  let altEl: HTMLElement | null = null;
  let phaseEl: HTMLElement | null = null;
  let barEl: HTMLElement | null = null;
  let fillEl: HTMLElement | null = null;
  let pressTickEl: HTMLElement | null = null;
  let vacTickEl: HTMLElement | null = null;
  let densityEl: HTMLElement | null = null;
  let thresholdsEl: HTMLElement | null = null;
  let svgRootEl: SVGSVGElement | null = null;
  let pressLineEl: SVGLineElement | null = null;
  let vacLineEl: SVGLineElement | null = null;
  let climbPathEl: SVGPathElement | null = null;
  let cruisePathEl: SVGPathElement | null = null;
  let reentryPathEl: SVGPathElement | null = null;
  let markerEl: SVGCircleElement | null = null;
  let loadsEl: HTMLElement | null = null;
  let savingsEl: HTMLElement | null = null;
  let liveEl: HTMLElement | null = null;

  let lastFillTransform = '';
  let lastPressLeft = '';
  let lastVacLeft = '';
  let lastClimbPath = '';
  let lastCruisePath = '';
  let lastReentryPath = '';
  let lastAnnouncedKey = '';

  const ensureDom = (): void => {
    if (built || destroyed) return;
    built = true;
    if (acquireHeadStyle(doc) !== null) {
      styleAcquired = true;
    }

    host.setAttribute('role', 'region');
    host.setAttribute('aria-label', 'Rim-wall vacuum sky-track and ascender telemetry');

    altEl = h('span', { class: 'aw-ra-alt', 'data-zone': 'sea-level' }, '0 m ↑');
    phaseEl = h('span', { class: 'aw-ra-phase', 'data-phase': 'climb' }, 'Climb');
    const head = h('div', { class: 'aw-ra-head' }, altEl, phaseEl);

    fillEl = h('div', { class: 'aw-ra-fill', 'data-zone': 'sea-level' });
    pressTickEl = h('div', {
      class: 'aw-ra-tick aw-ra-tick-press',
      'data-threshold': 'pressurization',
      'aria-hidden': 'true',
    });
    vacTickEl = h('div', {
      class: 'aw-ra-tick aw-ra-tick-vac',
      'data-threshold': 'vacuum',
      'aria-hidden': 'true',
    });
    barEl = h(
      'div',
      {
        class: 'aw-ra-bar',
        role: 'meter',
        'aria-label': 'Barometric altitude and vacuum entry gauge',
        'aria-valuemin': '0',
        'aria-valuemax': String(RIM_ASCENDER_DEFAULT_CEILING_M),
        'aria-valuenow': '0',
        'aria-valuetext': '0 m · Open Air · Climb',
      },
      fillEl,
      pressTickEl,
      vacTickEl,
    );

    densityEl = h('span', { class: 'aw-ra-density' }, 'ρ/ρ₀ 1.00 · Open Air');
    thresholdsEl = h('span', { class: 'aw-ra-thresholds' }, formatThresholdLegend());
    const meta = h('div', { class: 'aw-ra-meta' }, densityEl, thresholdsEl);

    const w = RIM_ASCENDER_SVG_WIDTH;
    const ht = RIM_ASCENDER_SVG_HEIGHT;
    const baseY = ht - 6;
    svgRootEl = svgEl(doc, 'svg', {
      class: 'aw-ra-profile',
      viewBox: `0 0 ${w} ${ht}`,
      role: 'img',
      'aria-label': 'Rim-wall climb, vacuum sky-track arc, and magnetic re-entry profile',
    });
    const baseLine = svgEl(doc, 'line', {
      class: 'aw-ra-base',
      x1: '8',
      y1: String(baseY),
      x2: String(w - 8),
      y2: String(baseY),
    });
    pressLineEl = svgEl(doc, 'line', {
      class: 'aw-ra-line-press',
      x1: '8',
      y1: String(baseY - 4),
      x2: String(w - 8),
      y2: String(baseY - 4),
    });
    vacLineEl = svgEl(doc, 'line', {
      class: 'aw-ra-line-vac',
      x1: '8',
      y1: '18',
      x2: String(w - 8),
      y2: '18',
    });
    climbPathEl = svgEl(doc, 'path', { class: 'aw-ra-seg-climb', d: '' });
    cruisePathEl = svgEl(doc, 'path', { class: 'aw-ra-seg-cruise', d: '' });
    reentryPathEl = svgEl(doc, 'path', { class: 'aw-ra-seg-reentry', d: '' });
    markerEl = svgEl(doc, 'circle', {
      class: 'aw-ra-marker',
      cx: '10',
      cy: String(baseY),
      r: '3.2',
    });
    svgRootEl.append(
      baseLine,
      pressLineEl,
      vacLineEl,
      climbPathEl,
      cruisePathEl,
      reentryPathEl,
      markerEl,
    );
    const profileWrap = h('div', { class: 'aw-ra-profile-wrap' }, svgRootEl);

    loadsEl = h('span', { class: 'aw-ra-loads' }, '1.00 g load · 0.00 g Cor');
    savingsEl = h('span', { class: 'aw-ra-savings', 'data-role': 'savings', hidden: '' }, '');
    const foot = h('div', { class: 'aw-ra-foot' }, loadsEl, savingsEl);

    liveEl = h('div', { class: 'aw-ra-live', 'aria-live': 'polite', 'aria-atomic': 'true' });

    host.append(head, barEl, meta, profileWrap, foot, liveEl);
  };

  const applyNormalized = (detail: NormalizedRimAscenderDetail): void => {
    if (destroyed) return;
    if (!detail.active || !detail.visible) {
      host.hidden = true;
      return;
    }

    ensureDom();
    host.hidden = false;

    const gauge = formatAltitudeGauge(detail);
    const thresholdsText = formatThresholdLegend(
      detail.cabinPressurizationAltitudeM,
      detail.vacuumEntryAltitudeM,
    );
    const loadsText = formatLoadTelemetryLine(detail);
    const savingsText = formatVacuumSavingsBadge(detail);

    if (altEl) {
      setText(altEl, gauge.altitudeText);
      setAttr(altEl, 'data-zone', gauge.zone);
    }
    if (phaseEl) {
      setText(phaseEl, gauge.phaseLabel);
      setAttr(phaseEl, 'data-phase', detail.phase);
    }
    if (barEl) {
      setAttr(barEl, 'aria-valuemax', String(Math.round(gauge.gaugeCeilingM)));
      setAttr(barEl, 'aria-valuenow', String(Math.round(detail.altitudeM)));
      setAttr(
        barEl,
        'aria-valuetext',
        `${gauge.altitudeText} · ${gauge.densityText} · ${gauge.phaseLabel}`,
      );
    }
    if (fillEl) {
      setAttr(fillEl, 'data-zone', gauge.zone);
      const nextTransform = `scaleX(${Number(gauge.gaugeFraction.toFixed(3))})`;
      if (nextTransform !== lastFillTransform) {
        fillEl.style.transform = nextTransform;
        lastFillTransform = nextTransform;
      }
    }
    if (pressTickEl) {
      const nextLeft = `${gauge.pressurizationTickPercent.toFixed(2)}%`;
      if (nextLeft !== lastPressLeft) {
        pressTickEl.style.left = nextLeft;
        lastPressLeft = nextLeft;
      }
    }
    if (vacTickEl) {
      const nextLeft = `${gauge.vacuumTickPercent.toFixed(2)}%`;
      if (nextLeft !== lastVacLeft) {
        vacTickEl.style.left = nextLeft;
        lastVacLeft = nextLeft;
      }
    }
    if (densityEl) {
      setText(densityEl, gauge.densityText);
    }
    if (thresholdsEl) {
      setText(thresholdsEl, thresholdsText);
    }

    const geom = buildRimProfileGeometry(detail);
    if (pressLineEl) {
      const py = geom.pressurizationY.toFixed(1);
      setAttr(pressLineEl, 'y1', py);
      setAttr(pressLineEl, 'y2', py);
    }
    if (vacLineEl) {
      const vy = geom.vacuumY.toFixed(1);
      setAttr(vacLineEl, 'y1', vy);
      setAttr(vacLineEl, 'y2', vy);
    }
    if (climbPathEl && geom.climbPath !== lastClimbPath) {
      setAttr(climbPathEl, 'd', geom.climbPath);
      lastClimbPath = geom.climbPath;
    }
    if (cruisePathEl && geom.cruisePath !== lastCruisePath) {
      setAttr(cruisePathEl, 'd', geom.cruisePath);
      lastCruisePath = geom.cruisePath;
    }
    if (reentryPathEl && geom.reentryPath !== lastReentryPath) {
      setAttr(reentryPathEl, 'd', geom.reentryPath);
      lastReentryPath = geom.reentryPath;
    }
    if (markerEl) {
      setAttr(markerEl, 'cx', geom.markerX.toFixed(1));
      setAttr(markerEl, 'cy', geom.markerY.toFixed(1));
    }
    if (svgRootEl) {
      setAttr(
        svgRootEl,
        'aria-label',
        `Rim-wall sky-track profile: ${gauge.phaseLabel} at ${gauge.altitudeText}, ${thresholdsText}`,
      );
    }

    if (loadsEl) {
      setText(loadsEl, loadsText);
    }
    if (savingsEl) {
      if (savingsText) {
        setText(savingsEl, savingsText);
        savingsEl.hidden = false;
      } else {
        setText(savingsEl, '');
        savingsEl.hidden = true;
      }
    }

    // Announce strictly on phase or atmosphere-zone transitions (never spam every tick).
    const announceKey = `${detail.phase}:${gauge.zone}`;
    if (liveEl && announceKey !== lastAnnouncedKey) {
      lastAnnouncedKey = announceKey;
      setText(liveEl, `${gauge.phaseLabel}, ${gauge.altitudeText}, ${gauge.zoneLabel}`);
    }
  };

  const applySnapshot = (detail: RimAscenderHudDetail): void => {
    const normalized = normalizeRimAscenderDetail(detail);
    if (!normalized) return;
    applyNormalized(normalized);
  };

  const onEvent = (ev: Event): void => {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const custom = ev as CustomEvent<unknown>;
    const normalized = normalizeRimAscenderDetail(custom.detail);
    if (!normalized) return;
    applyNormalized(normalized);
  };

  doc.addEventListener(RIM_ASCENDER_EVENT, onEvent);
  try {
    doc.dispatchEvent(new CustomEvent(RIM_ASCENDER_READY_EVENT));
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
      lastPressLeft = '';
      lastVacLeft = '';
      lastClimbPath = '';
      lastCruisePath = '';
      lastReentryPath = '';
      lastAnnouncedKey = '';
      doc.removeEventListener(RIM_ASCENDER_EVENT, onEvent);
      if (styleAcquired) {
        styleAcquired = false;
        releaseHeadStyle(doc);
      }
      host.replaceChildren();
      host.removeAttribute('role');
      host.removeAttribute('aria-label');
      host.hidden = true;
      altEl = null;
      phaseEl = null;
      barEl = null;
      fillEl = null;
      pressTickEl = null;
      vacTickEl = null;
      densityEl = null;
      thresholdsEl = null;
      svgRootEl = null;
      pressLineEl = null;
      vacLineEl = null;
      climbPathEl = null;
      cruisePathEl = null;
      reentryPathEl = null;
      markerEl = null;
      loadsEl = null;
      savingsEl = null;
      liveEl = null;
    },
  };
}

const panel: Panel = {
  id: 'rim-ascender',
  area: 'bottom-left',
  order: 27,
  mount({ el }) {
    return mountRimAscenderPanel(el);
  },
};

export default panel;
