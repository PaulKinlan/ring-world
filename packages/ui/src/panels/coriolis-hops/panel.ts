// Dormant Coriolis Hop & Effective-Gravity Gauge HUD panel (`packages/ui/src/panels/coriolis-hops`, #173).
// Stays completely dormant (`el.hidden = true`, zero child DOM nodes, zero `<style>` injection,
// zero per-frame work) until activated via `CORIOLIS_HOPS_EVENT`. Zero innerHTML, zero !important,
// zero .aw-ui[hidden], and zero @arcward/sim/@arcward/light/@arcward/worldgen imports.
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import {
  buildHopArcGeometry,
  CORIOLIS_GAUGE_MAX_G_RATIO,
  CORIOLIS_HOPS_EVENT,
  CORIOLIS_HOPS_READY_EVENT,
  CORIOLIS_SVG_HEIGHT,
  CORIOLIS_SVG_WIDTH,
  type CoriolisHopsHudDetail,
  computeHopMarkerPoint,
  formatGravityReadout,
  formatGravityRegimeLabel,
  formatHopComparisonLine,
  formatTangentialSpeedLine,
  type NormalizedCoriolisHopsDetail,
  normalizeCoriolisHopsDetail,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const CORIOLIS_HOPS_CSS = `
.aw-panel.aw-p-coriolis-hops {
  min-width: 15em;
  max-width: min(19.5em, calc(100vw - 24px));
  max-width: min(19.5em, calc(100dvw - 24px));
  padding: 0.52em 0.76em;
  border-radius: var(--aw-radius, 0.8em);
  background: var(--aw-bg, rgb(10 14 22 / var(--aw-bg-alpha, 0.88)));
  background-color: var(--aw-bg, rgb(10 14 22 / var(--aw-bg-alpha, 0.88)));
  color: var(--aw-text, #f4f7fc);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.24));
  font-variant-numeric: tabular-nums;
}
.aw-panel.aw-p-coriolis-hops[hidden],
html.aw-clean .aw-panel.aw-p-coriolis-hops,
body.aw-clean .aw-panel.aw-p-coriolis-hops,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-coriolis-hops,
.aw-ui.aw-clean .aw-panel.aw-p-coriolis-hops,
.aw-clean .aw-panel.aw-p-coriolis-hops {
  display: none;
}
.aw-p-coriolis-hops .aw-ch-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.55em;
}
.aw-p-coriolis-hops .aw-ch-gravity {
  font-size: 0.98em;
  font-weight: 700;
  letter-spacing: 0.01em;
  color: var(--aw-text, #f4f7fc);
  white-space: nowrap;
}
.aw-p-coriolis-hops .aw-ch-gravity[data-regime="float"],
.aw-p-coriolis-hops .aw-ch-gravity[data-regime="low-g"] {
  color: #8eeeff;
}
.aw-p-coriolis-hops .aw-ch-gravity[data-regime="high-grip"] {
  color: #ffd479;
}
.aw-p-coriolis-hops .aw-ch-badge {
  font-size: 0.76em;
  font-weight: 600;
  color: #d6e2f2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-p-coriolis-hops .aw-ch-bar {
  position: relative;
  height: 0.44em;
  margin-top: 0.36em;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.16);
  border: 1px solid var(--aw-control-line, rgb(255 255 255 / 0.22));
  overflow: hidden;
}
.aw-p-coriolis-hops .aw-ch-fill {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 0;
  width: 100%;
  transform-origin: left center;
  transform: scaleX(0.333);
  background: var(--aw-good, #7ef2a6);
  transition: transform 0.09s linear;
  will-change: transform;
}
.aw-p-coriolis-hops .aw-ch-fill[data-regime="float"],
.aw-p-coriolis-hops .aw-ch-fill[data-regime="low-g"] {
  background: #7ce6ff;
}
.aw-p-coriolis-hops .aw-ch-fill[data-regime="high-grip"] {
  background: #ffd07b;
}
.aw-p-coriolis-hops .aw-ch-nominal {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 33.333%;
  width: 1px;
  background: rgb(255 255 255 / 0.78);
  pointer-events: none;
}
.aw-p-coriolis-hops .aw-ch-speed {
  margin-top: 0.3em;
  font-size: 0.76em;
  color: #d0dcf0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-p-coriolis-hops .aw-ch-arc-wrap {
  margin-top: 0.36em;
}
.aw-p-coriolis-hops .aw-ch-arc-wrap[hidden] {
  display: none;
}
.aw-p-coriolis-hops .aw-ch-arc {
  display: block;
  width: 100%;
  height: 2.45em;
  border-radius: 0.38em;
  background: rgb(255 255 255 / 0.06);
  border: 1px solid rgb(255 255 255 / 0.16);
}
.aw-p-coriolis-hops .aw-ch-base {
  stroke: rgb(255 255 255 / 0.35);
  stroke-width: 1;
}
.aw-p-coriolis-hops .aw-ch-arc-anti {
  fill: none;
  stroke: #7ce6ff;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-dasharray: 4 2.5;
}
.aw-p-coriolis-hops .aw-ch-arc-spin {
  fill: none;
  stroke: #ffd07b;
  stroke-width: 1.8;
  stroke-linecap: round;
}
.aw-p-coriolis-hops .aw-ch-marker {
  fill: #ffffff;
  stroke: #0b111c;
  stroke-width: 1.2;
}
.aw-p-coriolis-hops .aw-ch-compare {
  margin-top: 0.24em;
  font-size: 0.72em;
  color: #cad8ec;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-p-coriolis-hops .aw-ch-live {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-coriolis-hops .aw-ch-fill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-coriolis-hops {
    forced-color-adjust: auto;
    background: Canvas;
    background-color: Canvas;
    color: CanvasText;
    border-color: Highlight;
  }
  .aw-p-coriolis-hops .aw-ch-gravity,
  .aw-p-coriolis-hops .aw-ch-gravity[data-regime="float"],
  .aw-p-coriolis-hops .aw-ch-gravity[data-regime="low-g"],
  .aw-p-coriolis-hops .aw-ch-gravity[data-regime="high-grip"],
  .aw-p-coriolis-hops .aw-ch-badge,
  .aw-p-coriolis-hops .aw-ch-speed,
  .aw-p-coriolis-hops .aw-ch-compare {
    color: CanvasText;
  }
  .aw-p-coriolis-hops .aw-ch-bar,
  .aw-p-coriolis-hops .aw-ch-arc {
    forced-color-adjust: none;
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-p-coriolis-hops .aw-ch-fill,
  .aw-p-coriolis-hops .aw-ch-fill[data-regime="float"],
  .aw-p-coriolis-hops .aw-ch-fill[data-regime="low-g"],
  .aw-p-coriolis-hops .aw-ch-fill[data-regime="high-grip"] {
    forced-color-adjust: none;
    background: Highlight;
  }
  .aw-p-coriolis-hops .aw-ch-nominal {
    forced-color-adjust: none;
    background: CanvasText;
  }
  .aw-p-coriolis-hops .aw-ch-base {
    stroke: CanvasText;
  }
  .aw-p-coriolis-hops .aw-ch-arc-anti {
    stroke: Highlight;
  }
  .aw-p-coriolis-hops .aw-ch-arc-spin {
    stroke: CanvasText;
  }
  .aw-p-coriolis-hops .aw-ch-marker {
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
  style.setAttribute('data-aw-style', 'coriolis-hops');
  style.textContent = CORIOLIS_HOPS_CSS;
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

export interface CoriolisHopsPanelHandle extends PanelInstance {
  /** Applies a snapshot directly (convenient for unit/workbench tests without DOM event dispatch). */
  applySnapshot(detail: CoriolisHopsHudDetail): void;
  destroy(): void;
}

/**
 * Mounts the dormant Coriolis Hop & Effective-Gravity Gauge HUD panel onto `host`.
 * Stays hidden (`host.hidden = true`, zero child DOM nodes, zero `<style>` injection) until activated.
 */
export function mountCoriolisHopsPanel(host: HTMLElement): CoriolisHopsPanelHandle {
  const doc = host.ownerDocument ?? document;
  host.classList.add('aw-panel', 'aw-p-coriolis-hops');
  host.hidden = true;

  let destroyed = false;
  let built = false;
  let styleAcquired = false;

  let gravityEl: HTMLElement | null = null;
  let badgeEl: HTMLElement | null = null;
  let barEl: HTMLElement | null = null;
  let fillEl: HTMLElement | null = null;
  let speedEl: HTMLElement | null = null;
  let arcWrapEl: HTMLElement | null = null;
  let svgRootEl: SVGSVGElement | null = null;
  let antiPathEl: SVGPathElement | null = null;
  let spinPathEl: SVGPathElement | null = null;
  let markerEl: SVGCircleElement | null = null;
  let compareEl: HTMLElement | null = null;
  let liveEl: HTMLElement | null = null;

  let lastFillTransform = '';
  let lastAntiPath = '';
  let lastSpinPath = '';
  let lastAnnouncedKey = '';

  const ensureDom = (): void => {
    if (built || destroyed) return;
    built = true;
    if (acquireHeadStyle(doc) !== null) {
      styleAcquired = true;
    }

    host.setAttribute('role', 'region');
    host.setAttribute('aria-label', 'Coriolis hop and effective gravity gauge');

    gravityEl = h('span', { class: 'aw-ch-gravity', 'data-regime': 'nominal' }, '1.00 g ·');
    badgeEl = h('span', { class: 'aw-ch-badge' }, 'Nominal 1g');
    const head = h('div', { class: 'aw-ch-head' }, gravityEl, badgeEl);

    fillEl = h('div', { class: 'aw-ch-fill', 'data-regime': 'nominal' });
    const nominalTick = h('div', { class: 'aw-ch-nominal', 'aria-hidden': 'true' });
    barEl = h(
      'div',
      {
        class: 'aw-ch-bar',
        role: 'meter',
        'aria-label': 'Effective gravity ratio',
        'aria-valuemin': '0',
        'aria-valuemax': String(CORIOLIS_GAUGE_MAX_G_RATIO),
        'aria-valuenow': '1.00',
        'aria-valuetext': '1.00 g · Nominal 1g',
      },
      fillEl,
      nominalTick,
    );

    speedEl = h('div', { class: 'aw-ch-speed' }, '0 m/s tangential');

    const w = CORIOLIS_SVG_WIDTH;
    const ht = CORIOLIS_SVG_HEIGHT;
    const baseY = ht - 6;
    const midX = w * 0.5;
    svgRootEl = svgEl(doc, 'svg', {
      class: 'aw-ch-arc',
      viewBox: `0 0 ${w} ${ht}`,
      role: 'img',
      'aria-label': 'Ballistic hop arc comparison: anti-spinward left, spinward right',
    });
    const baseLine = svgEl(doc, 'line', {
      class: 'aw-ch-base',
      x1: '8',
      y1: String(baseY),
      x2: String(w - 8),
      y2: String(baseY),
    });
    const centerTick = svgEl(doc, 'line', {
      class: 'aw-ch-base',
      x1: String(midX),
      y1: String(baseY - 3),
      x2: String(midX),
      y2: String(baseY + 3),
    });
    antiPathEl = svgEl(doc, 'path', { class: 'aw-ch-arc-anti', d: '' });
    spinPathEl = svgEl(doc, 'path', { class: 'aw-ch-arc-spin', d: '' });
    markerEl = svgEl(doc, 'circle', {
      class: 'aw-ch-marker',
      cx: String(midX),
      cy: String(baseY),
      r: '3',
      visibility: 'hidden',
    });
    svgRootEl.append(baseLine, centerTick, antiPathEl, spinPathEl, markerEl);

    compareEl = h('div', { class: 'aw-ch-compare' }, '');
    arcWrapEl = h('div', { class: 'aw-ch-arc-wrap', hidden: '' }, svgRootEl, compareEl);

    liveEl = h('div', { class: 'aw-ch-live', 'aria-live': 'polite', 'aria-atomic': 'true' });

    host.append(head, barEl, speedEl, arcWrapEl, liveEl);
  };

  const applyNormalized = (detail: NormalizedCoriolisHopsDetail): void => {
    if (destroyed) return;
    if (!detail.active || !detail.visible) {
      host.hidden = true;
      return;
    }

    ensureDom();
    host.hidden = false;

    const readout = formatGravityReadout(detail.effectiveG, detail.nominalG, detail.gRatio);
    const regimeLabel = formatGravityRegimeLabel(readout.regime);
    const speedLine = formatTangentialSpeedLine(detail.tangentialSpeedMps, detail.spinSpeedMps);

    if (gravityEl) {
      setText(gravityEl, readout.text);
      setAttr(gravityEl, 'data-regime', readout.regime);
    }
    if (badgeEl) {
      setText(badgeEl, detail.airborne ? `${regimeLabel} · Hop` : regimeLabel);
    }
    if (barEl) {
      const clampedRatio = Math.max(0, Math.min(CORIOLIS_GAUGE_MAX_G_RATIO, detail.gRatio));
      setAttr(barEl, 'aria-valuenow', clampedRatio.toFixed(2));
      setAttr(barEl, 'aria-valuetext', `${readout.text} (${readout.ratioText}) ${regimeLabel}`);
    }
    if (fillEl) {
      setAttr(fillEl, 'data-regime', readout.regime);
      const nextTransform = `scaleX(${Number(readout.gaugeFraction.toFixed(3))})`;
      if (nextTransform !== lastFillTransform) {
        fillEl.style.transform = nextTransform;
        lastFillTransform = nextTransform;
      }
    }
    if (speedEl) {
      setText(speedEl, speedLine);
    }

    const hasArcs = Boolean(detail.antiSpinHop || detail.spinwardHop);
    if (arcWrapEl) {
      arcWrapEl.hidden = !hasArcs;
    }
    if (hasArcs && antiPathEl && spinPathEl && markerEl && compareEl && svgRootEl) {
      const antiApex = detail.antiSpinHop?.apexM ?? 0;
      const antiRange = detail.antiSpinHop?.rangeM ?? 0;
      const spinApex = detail.spinwardHop?.apexM ?? 0;
      const spinRange = detail.spinwardHop?.rangeM ?? 0;
      const maxApex = Math.max(antiApex, spinApex, 1);
      const maxRange = Math.max(antiRange, spinRange, 1);

      const antiGeom = buildHopArcGeometry(antiApex, antiRange, maxApex, maxRange, 'anti-spin');
      const spinGeom = buildHopArcGeometry(spinApex, spinRange, maxApex, maxRange, 'spinward');

      if (antiGeom.path !== lastAntiPath) {
        setAttr(antiPathEl, 'd', antiGeom.path);
        lastAntiPath = antiGeom.path;
      }
      if (spinGeom.path !== lastSpinPath) {
        setAttr(spinPathEl, 'd', spinGeom.path);
        lastSpinPath = spinGeom.path;
      }

      const compareText = formatHopComparisonLine(detail.antiSpinHop, detail.spinwardHop);
      setText(compareEl, compareText);
      setAttr(svgRootEl, 'aria-label', `Ballistic hop arcs: ${compareText}`);

      if (
        detail.airborne &&
        detail.hopProgress !== undefined &&
        detail.hopDirection !== 'neutral'
      ) {
        const activeGeom = detail.hopDirection === 'anti-spin' ? antiGeom : spinGeom;
        const pt = computeHopMarkerPoint(activeGeom, detail.hopProgress);
        setAttr(markerEl, 'cx', pt.x.toFixed(1));
        setAttr(markerEl, 'cy', pt.y.toFixed(1));
        setAttr(markerEl, 'visibility', 'visible');
      } else {
        setAttr(markerEl, 'visibility', 'hidden');
      }
    }

    // Announce strictly on gravity regime or airborne phase transitions (never spam every tick).
    const announceKey = `${readout.regime}:${detail.airborne ? 'air' : 'ground'}`;
    if (liveEl && announceKey !== lastAnnouncedKey) {
      lastAnnouncedKey = announceKey;
      const airSuffix = detail.airborne ? ', airborne hop' : '';
      setText(liveEl, `${regimeLabel}, ${readout.text}${airSuffix}`);
    }
  };

  const applySnapshot = (detail: CoriolisHopsHudDetail): void => {
    const normalized = normalizeCoriolisHopsDetail(detail);
    if (!normalized) return;
    applyNormalized(normalized);
  };

  const onEvent = (ev: Event): void => {
    if (destroyed || !ev || typeof ev !== 'object') return;
    const custom = ev as CustomEvent<unknown>;
    const normalized = normalizeCoriolisHopsDetail(custom.detail);
    if (!normalized) return;
    applyNormalized(normalized);
  };

  doc.addEventListener(CORIOLIS_HOPS_EVENT, onEvent);
  try {
    doc.dispatchEvent(new CustomEvent(CORIOLIS_HOPS_READY_EVENT));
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
      lastAntiPath = '';
      lastSpinPath = '';
      lastAnnouncedKey = '';
      doc.removeEventListener(CORIOLIS_HOPS_EVENT, onEvent);
      if (styleAcquired) {
        styleAcquired = false;
        releaseHeadStyle(doc);
      }
      host.replaceChildren();
      host.removeAttribute('role');
      host.removeAttribute('aria-label');
      host.hidden = true;
      gravityEl = null;
      badgeEl = null;
      barEl = null;
      fillEl = null;
      speedEl = null;
      arcWrapEl = null;
      svgRootEl = null;
      antiPathEl = null;
      spinPathEl = null;
      markerEl = null;
      compareEl = null;
      liveEl = null;
    },
  };
}

const panel: Panel = {
  id: 'coriolis-hops',
  area: 'bottom-left',
  order: 26,
  mount({ el }) {
    return mountCoriolisHopsPanel(el);
  },
};

export default panel;
