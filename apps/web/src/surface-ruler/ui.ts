import type { RingSpec } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { SurfacePin, SurveyMeasurement } from './measure.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const SURFACE_RULER_STYLE_ID = 'aw-surface-ruler-styles';

export interface SurfaceRulerUiCallbacks {
  readonly onDropPinA: () => void;
  readonly onDropPinB: () => void;
  readonly onSwapPins: () => void;
  readonly onClearPins: () => void;
  readonly onToggleVisible: () => void;
}

export interface SurfaceRulerUiHandle {
  readonly root: HTMLElement;
  setVisible(visible: boolean): void;
  update(
    pinA: SurfacePin | null,
    pinB: SurfacePin | null,
    measurement: SurveyMeasurement | null,
    spec: Pick<RingSpec, 'name' | 'radiusM' | 'ringClass'>,
    announce: boolean,
  ): void;
  destroy(): void;
}

function ensureStyles(doc: Document): void {
  if (doc.getElementById?.(SURFACE_RULER_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = SURFACE_RULER_STYLE_ID;
  style.textContent = `
.aw-sr-hud {
  position: fixed;
  top: 72px;
  right: 16px;
  left: auto;
  bottom: auto;
  z-index: 10;
  width: 320px;
  max-width: calc(100vw - 32px);
  border-radius: 12px;
  border: 1px solid rgba(96, 165, 250, 0.42);
  background: rgba(9, 15, 27, 0.9);
  color: #e8eef8;
  font: 500 12px/1.4 system-ui, -apple-system, sans-serif;
  padding: 12px 14px;
  display: grid;
  gap: 8px;
  pointer-events: auto;
  transition: opacity 150ms ease;
}
.aw-sr-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-sr-title {
  font-weight: 700;
  font-size: 13px;
}
.aw-sr-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.aw-sr-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.35);
  border-radius: 7px;
  background: rgba(30, 41, 59, 0.75);
  color: inherit;
  font: inherit;
  padding: 4px 8px;
  cursor: pointer;
}
.aw-sr-btn:hover {
  border-color: #38bdf8;
}
.aw-sr-btn:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-sr-metrics {
  display: grid;
  gap: 3px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-sr-svg {
  width: 100%;
  height: auto;
  display: block;
  border-radius: 8px;
  background: #04070e;
  border: 1px solid rgba(51, 65, 85, 0.7);
}
.aw-sr-status {
  margin: 0;
  font-size: 11px;
  color: #93c5fd;
}
.aw-sr-hud[hidden],
html.aw-clean .aw-sr-hud,
.aw-clean .aw-sr-hud,
body:has(.aw-ui.aw-clean) .aw-sr-hud {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-sr-hud {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sr-hud {
    border: 2px solid CanvasText;
    background: Canvas;
    color: CanvasText;
  }
  .aw-sr-btn {
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-sr-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;
  (doc.head ?? doc.documentElement)?.appendChild(style);
}

function formatDist(m: number): string {
  const abs = m < 0 ? -m : m;
  if (abs >= 1_000_000) return `${(m / 1000).toFixed(0)} km`;
  if (abs >= 1_000) return `${(m / 1000).toFixed(2)} km`;
  return `${m.toFixed(1)} m`;
}

function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s';
  if (seconds < 120) return `${seconds.toFixed(1)} s`;
  if (seconds < 7200) return `${(seconds / 60).toFixed(1)} min`;
  return `${(seconds / 3600).toFixed(2)} h`;
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

export function renderSurveyCurvatureSvg(
  doc: Document,
  measurement: SurveyMeasurement | null,
): SVGSVGElement {
  const w = 290;
  const h = 92;
  const padL = 8;
  const padR = 8;
  const padT = 12;
  const padB = 18;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const baseY = padT + plotH;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${w} ${h}`,
    class: 'aw-sr-svg',
    role: 'img',
    'aria-label': 'Ringworld ground curvature rise profile between Pin A and Pin B',
  });
  svg.appendChild(svgEl(doc, 'title', {}, 'Ringworld curvature rise d^2 / (2*R) profile'));

  svg.appendChild(
    svgEl(doc, 'line', {
      x1: padL,
      y1: baseY,
      x2: w - padR,
      y2: baseY,
      stroke: '#334155',
      'stroke-width': 1,
    }),
  );

  if (!measurement || measurement.curve.length < 2) {
    svg.appendChild(
      svgEl(
        doc,
        'text',
        { x: w * 0.5, y: h * 0.52, fill: '#94a3b8', 'font-size': 10, 'text-anchor': 'middle' },
        'Drop Pin A & Pin B to measure rise',
      ),
    );
    return svg;
  }

  let maxRise = 0.1;
  for (const pt of measurement.curve) {
    if (pt.curvatureRiseM > maxRise) maxRise = pt.curvatureRiseM;
  }

  let path = '';
  for (let i = 0; i < measurement.curve.length; i++) {
    const pt = measurement.curve[i];
    if (!pt) continue;
    const x = padL + pt.fraction * plotW;
    const y = baseY - clamp(pt.curvatureRiseM / maxRise, 0, 1) * plotH;
    path += `${i === 0 ? 'M' : ' L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
  }

  svg.appendChild(
    svgEl(doc, 'path', {
      d: path,
      fill: 'none',
      stroke: '#38bdf8',
      'stroke-width': 2.2,
    }),
  );
  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: padL, y: h - 4, fill: '#94a3b8', 'font-size': 9 },
      `Pin A -> Pin B rise: +${formatDist(measurement.curvatureRiseM)}`,
    ),
  );

  return svg;
}

export function createSurfaceRulerUi(
  doc: Document,
  callbacks: SurfaceRulerUiCallbacks,
): SurfaceRulerUiHandle {
  ensureStyles(doc);

  const root = doc.createElement('section');
  root.className = 'aw-sr-hud';
  root.dataset.panel = 'surface-ruler';
  root.setAttribute('aria-label', 'Ringworld Surface Ruler');

  const header = doc.createElement('div');
  header.className = 'aw-sr-header';
  const title = doc.createElement('span');
  title.className = 'aw-sr-title';
  title.textContent = 'Surface Survey Tape';
  const hideBtn = doc.createElement('button');
  hideBtn.type = 'button';
  hideBtn.className = 'aw-sr-btn';
  hideBtn.dataset.action = 'toggle';
  hideBtn.textContent = 'Hide (Alt+Shift+D)';
  header.append(title, hideBtn);

  const controls = doc.createElement('div');
  controls.className = 'aw-sr-controls';
  const makeBtn = (action: string, label: string): HTMLButtonElement => {
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = 'aw-sr-btn';
    b.dataset.action = action;
    b.textContent = label;
    return b;
  };
  const btnA = makeBtn('pin-a', 'Drop Pin A');
  const btnB = makeBtn('pin-b', 'Drop Pin B');
  const btnSwap = makeBtn('swap', 'Swap');
  const btnClear = makeBtn('clear', 'Clear');
  controls.append(btnA, btnB, btnSwap, btnClear);

  const metrics = doc.createElement('div');
  metrics.className = 'aw-sr-metrics';
  const linePins = doc.createElement('div');
  const lineDist = doc.createElement('div');
  const lineRise = doc.createElement('div');
  const lineEta = doc.createElement('div');
  metrics.append(linePins, lineDist, lineRise, lineEta);

  const svgHost = doc.createElement('div');

  const statusLine = doc.createElement('p');
  statusLine.className = 'aw-sr-status';
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  root.replaceChildren(header, controls, metrics, svgHost, statusLine);

  const abort = new AbortController();
  const signal = abort.signal;

  btnA.addEventListener('click', () => callbacks.onDropPinA(), { signal });
  btnB.addEventListener('click', () => callbacks.onDropPinB(), { signal });
  btnSwap.addEventListener('click', () => callbacks.onSwapPins(), { signal });
  btnClear.addEventListener('click', () => callbacks.onClearPins(), { signal });
  hideBtn.addEventListener('click', () => callbacks.onToggleVisible(), { signal });

  // Prevent WASD/Space/Enter/Arrow keys inside HUD controls from steering the craft/walker,
  // while letting shell shortcuts (Escape, KeyH, Alt+Shift+D) bubble cleanly.
  root.addEventListener(
    'keydown',
    (e) => {
      if (
        e.code === 'Escape' ||
        e.code === 'KeyH' ||
        (e.code === 'KeyD' && e.altKey && e.shiftKey)
      ) {
        return;
      }
      e.stopPropagation();
    },
    { signal },
  );

  (doc.body ?? doc.documentElement)?.appendChild(root);

  return {
    root,
    setVisible(visible: boolean) {
      root.style.display = visible ? 'grid' : 'none';
      hideBtn.setAttribute('aria-pressed', visible ? 'false' : 'true');
    },
    update(pinA, pinB, measurement, spec, announce) {
      const aTxt = pinA ? `${pinA.label} (${formatDist(pinA.pos.u)})` : 'unset';
      const bTxt = pinB ? `${pinB.label} (${formatDist(pinB.pos.u)})` : 'unset';
      linePins.textContent = `A: ${aTxt} | B: ${bTxt}`;

      if (!measurement) {
        lineDist.textContent = `Dist: -- | Bearing: -- (${spec.ringClass})`;
        lineRise.textContent = 'Curvature rise: -- | Grade: --';
        lineEta.textContent = 'ETAs: --';
      } else {
        lineDist.textContent = `Dist: ${formatDist(measurement.horizontalDistM)} | Brg ${measurement.bearingDeg.toFixed(1)} deg`;
        lineRise.textContent = `Rise: +${formatDist(measurement.curvatureRiseM)} | dH ${measurement.deltaHeightM.toFixed(1)} m (${measurement.gradePct.toFixed(1)}%)`;
        lineEta.textContent = `Walk ${formatEta(measurement.walkEtaS)} | Fly ${formatEta(measurement.flycycleEtaS)} | Ship ${formatEta(measurement.shipEtaS)}`;
      }

      svgHost.replaceChildren(renderSurveyCurvatureSvg(doc, measurement));

      if (announce) {
        statusLine.textContent = measurement
          ? `${spec.name}: ${formatDist(measurement.horizontalDistM)}, bearing ${measurement.bearingDeg.toFixed(1)} deg, upward rise +${formatDist(measurement.curvatureRiseM)}.`
          : `Surface Ruler active on ${spec.name}. Drop Pin A and Pin B to measure.`;
      }
    },
    destroy() {
      abort.abort();
      root.remove?.();
      const styleNode = doc.getElementById?.(SURFACE_RULER_STYLE_ID);
      styleNode?.remove?.();
    },
  };
}
