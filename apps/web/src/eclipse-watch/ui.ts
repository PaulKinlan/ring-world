// Accessible #5106 Eclipse Watch HUD + safe `createElementNS` SVG ring-orbit mini-diagram (#2283).
// Zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, full forced-colors & Clean View support.
import { type EclipseWatchSnapshot, formatCountdownS, polarPoint } from './model.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-eclipse-watch-style';
const styleRefCounts = new WeakMap<Document, number>();

export const ECLIPSE_WATCH_CSS = `
.aw-eclipse-watch {
  position: fixed;
  top: 64px;
  right: 16px;
  left: auto;
  bottom: auto;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(312px, calc(100dvw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(9, 14, 24, 0.86);
  color: #edf2ff;
  border: 1px solid rgba(251, 191, 36, 0.34);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font: 12px/1.38 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
  user-select: none;
}
.aw-eclipse-watch[data-open="true"],
.aw-eclipse-watch:has([data-open="true"]),
.aw-eclipse-watch:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-eclipse-watch[data-open='false'] .aw-ew-body {
  display: none;
}
.aw-ew-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ew-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #fcd34d;
}
.aw-ew-toggle {
  appearance: none;
  border: 1px solid rgba(251, 191, 36, 0.42);
  background: rgba(251, 191, 36, 0.14);
  color: #fef3c7;
  border-radius: 999px;
  padding: 3px 9px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-ew-toggle:hover {
  background: rgba(251, 191, 36, 0.28);
}
.aw-ew-toggle:focus-visible {
  outline: 2px solid #fbbf24;
  outline-offset: 2px;
}
.aw-ew-toggle[aria-expanded='false'] {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.32);
  color: #cbd5e1;
}
.aw-ew-body {
  display: grid;
  grid-template-columns: 116px 1fr;
  gap: 10px;
  align-items: center;
  margin-top: 8px;
}
.aw-ew-svg {
  width: 116px;
  height: 116px;
  display: block;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-ew-metrics {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.aw-ew-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-ew-label {
  color: #94a3b8;
}
.aw-ew-value {
  color: #f8fafc;
  font-weight: 600;
  text-align: right;
}
.aw-ew-status {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 11px;
  color: #e2e8f0;
}
html.aw-clean .aw-eclipse-watch,
body.aw-clean .aw-eclipse-watch,
.aw-clean .aw-eclipse-watch,
.aw-ui.aw-clean .aw-eclipse-watch,
body:has(.aw-ui.aw-clean) .aw-eclipse-watch {
  display: none;
}
@media (max-width: 600px) {
  .aw-eclipse-watch {
    top: auto;
    bottom: 16px;
    left: 10px;
    right: 10px;
    width: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-eclipse-watch,
  .aw-ew-toggle {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-eclipse-watch {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ew-svg {
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-ew-title,
  .aw-ew-label,
  .aw-ew-value,
  .aw-ew-status {
    color: CanvasText;
  }
  .aw-ew-toggle,
  .aw-ew-toggle:hover,
  .aw-ew-toggle[aria-expanded='false'] {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-ew-toggle:focus-visible {
    outline-color: Highlight;
    border-color: Highlight;
  }
}
`;

export interface EclipseWatchUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onToggle?: (open: boolean) => void;
}

export interface EclipseWatchUiHandle {
  readonly root: HTMLElement;
  readonly svg: SVGElement;
  readonly statusEl: HTMLElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  update(snapshot: EclipseWatchSnapshot): void;
  destroy(): void;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function svgEl(doc: Document, tag: string, attrs: Record<string, string | number>): SVGElement {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  return node;
}

export function createEclipseWatchUi(opts: EclipseWatchUiOptions = {}): EclipseWatchUiHandle {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;

  const prevCount = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prevCount + 1);
  if (prevCount === 0 && !doc.getElementById?.(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = ECLIPSE_WATCH_CSS;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }

  let destroyed = false;
  let open = true;
  let lastStatusText = '';

  const root = el(doc, 'aside', 'aw-eclipse-watch');
  root.setAttribute('aria-label', 'Shadow-plate eclipse and solar-day predictor');
  root.dataset.panel = 'eclipse-watch';
  root.dataset.testid = 'eclipse-watch-hud';
  root.dataset.open = 'true';

  const head = el(doc, 'div', 'aw-ew-head');
  const title = el(doc, 'h2', 'aw-ew-title', 'Eclipse Watch');
  const toggleBtn = el(doc, 'button', 'aw-ew-toggle', 'Hide (Shift+E)');
  toggleBtn.type = 'button';
  toggleBtn.setAttribute('aria-expanded', 'true');
  toggleBtn.setAttribute('title', 'Toggle Eclipse Watch (Shift+E)');
  head.appendChild(title);
  head.appendChild(toggleBtn);
  root.appendChild(head);

  const body = el(doc, 'div', 'aw-ew-body');
  const svg = svgEl(doc, 'svg', {
    class: 'aw-ew-svg',
    viewBox: '0 0 140 140',
    role: 'img',
    'aria-label': 'Ring orbit and shadow-plate diagram',
  });
  body.appendChild(svg);

  const metrics = el(doc, 'div', 'aw-ew-metrics');
  const makeMetricRow = (labelText: string): HTMLSpanElement => {
    const row = el(doc, 'div', 'aw-ew-row');
    row.appendChild(el(doc, 'span', 'aw-ew-label', labelText));
    const val = el(doc, 'span', 'aw-ew-value', '--');
    row.appendChild(val);
    metrics.appendChild(row);
    return val;
  };
  const valPhase = makeMetricRow('Phase');
  const valIllum = makeMetricRow('Arch Lit');
  const valNextEclipse = makeMetricRow('Eclipse');
  const valNextNoon = makeMetricRow('Noon');
  const valDawnDusk = makeMetricRow('Dawn / Dusk');
  body.appendChild(metrics);
  root.appendChild(body);

  const statusEl = el(doc, 'div', 'aw-ew-status', 'Shadow-Plates · Full Daylight');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  root.appendChild(statusEl);

  const stopKeyLeak = (ev: Event): void => {
    const ke = ev as KeyboardEvent;
    if (ke.code === 'Space' || ke.code === 'Enter') {
      ke.stopPropagation();
    }
  };
  root.addEventListener('keydown', stopKeyLeak);

  const setOpen = (next: boolean): void => {
    if (destroyed) return;
    open = Boolean(next);
    root.dataset.open = open ? 'true' : 'false';
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggleBtn.textContent = open ? 'Hide (Shift+E)' : 'Eclipse (Shift+E)';
  };

  const onToggleClick = (): void => {
    if (destroyed) return;
    setOpen(!open);
    safeOpts.onToggle?.(open);
  };
  toggleBtn.addEventListener('click', onToggleClick);

  const renderSvgDiagram = (snapshot: EclipseWatchSnapshot): void => {
    while (svg.firstChild) {
      svg.removeChild(svg.firstChild);
    }
    const cx = 70;
    const cy = 70;
    const ringR = 54;

    // Outer habitat ring track.
    svg.appendChild(
      svgEl(doc, 'circle', {
        cx,
        cy,
        r: ringR,
        fill: 'none',
        stroke: 'rgba(148, 163, 184, 0.36)',
        'stroke-width': 2.5,
      }),
    );

    // Inner shadow-plate orbit + plates (for Scheme A rings).
    if (snapshot.plates.length > 0 && snapshot.plateRadiusRatio > 0) {
      const orbitR = 16 + (ringR - 20) * snapshot.plateRadiusRatio;
      svg.appendChild(
        svgEl(doc, 'circle', {
          cx,
          cy,
          r: orbitR.toFixed(1),
          fill: 'none',
          stroke: 'rgba(148, 163, 184, 0.22)',
          'stroke-dasharray': '2 3',
          'stroke-width': 1,
        }),
      );
      for (const plate of snapshot.plates) {
        const halfA = plate.angularWidthRad * 0.45;
        const [x1, y1] = polarPoint(cx, cy, orbitR, plate.angleRad - halfA);
        const [x2, y2] = polarPoint(cx, cy, orbitR, plate.angleRad + halfA);
        svg.appendChild(
          svgEl(doc, 'line', {
            x1: x1.toFixed(1),
            y1: y1.toFixed(1),
            x2: x2.toFixed(1),
            y2: y2.toFixed(1),
            stroke: plate.occultsStar ? '#fbbf24' : '#64748b',
            'stroke-width': plate.occultsStar ? 3.5 : 2.2,
            'stroke-linecap': 'round',
          }),
        );
      }
    }

    // Star sightline from center to player position.
    const [px, py] = polarPoint(cx, cy, ringR, snapshot.playerAngleRad);
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: cx,
        y1: cy,
        x2: px.toFixed(1),
        y2: py.toFixed(1),
        stroke:
          snapshot.sunVisible < 0.96 ? 'rgba(148, 163, 184, 0.35)' : 'rgba(253, 224, 71, 0.55)',
        'stroke-width': 1.25,
        'stroke-dasharray': snapshot.sunVisible < 0.08 ? '3 3' : 'none',
      }),
    );

    // Central star marker.
    svg.appendChild(
      svgEl(doc, 'circle', {
        cx,
        cy,
        r: snapshot.sunVisible < 0.08 ? 4.2 : 5.5,
        fill: snapshot.sunVisible < 0.08 ? '#94a3b8' : '#fde047',
      }),
    );

    // Player ring position marker.
    svg.appendChild(
      svgEl(doc, 'circle', {
        cx: px.toFixed(1),
        cy: py.toFixed(1),
        r: 4,
        fill: '#38bdf8',
        stroke: '#0f172a',
        'stroke-width': 1.2,
      }),
    );
  };

  const update = (snapshot: EclipseWatchSnapshot): void => {
    if (destroyed) return;
    valPhase.textContent = snapshot.phaseLabel;
    valIllum.textContent = `${snapshot.archIlluminationPercent}%`;
    valNextEclipse.textContent =
      snapshot.sunVisible <= 0.04 ? 'ACTIVE' : formatCountdownS(snapshot.nextEclipseS);
    valNextNoon.textContent = formatCountdownS(snapshot.timeToNoonS);
    valDawnDusk.textContent = `${formatCountdownS(snapshot.nextDawnS)} / ${formatCountdownS(
      snapshot.nextDuskS,
    )}`;

    renderSvgDiagram(snapshot);

    const nextText = `${snapshot.lightKindLabel} · ${snapshot.phaseLabel} · Next ${snapshot.nextSpectacle.label} ${formatCountdownS(snapshot.nextSpectacle.waitS)}`;
    if (nextText !== lastStatusText) {
      lastStatusText = nextText;
      statusEl.textContent = nextText;
    }
  };

  const host = safeOpts.container ?? doc.body ?? doc.documentElement;
  host?.appendChild(root);

  return {
    root,
    svg,
    statusEl,
    isOpen: () => open,
    setOpen,
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
      root.removeEventListener('keydown', stopKeyLeak);
      try {
        root.remove?.();
      } catch {
        // Ignore stub DOM removal errors.
      }
      const prev = styleRefCounts.get(doc) ?? 1;
      const next = prev > 0 ? prev - 1 : 0;
      if (next === 0) {
        styleRefCounts.delete(doc);
        try {
          doc.getElementById?.(STYLE_ID)?.remove?.();
        } catch {
          // Ignore stub DOM removal errors.
        }
      } else {
        styleRefCounts.set(doc, next);
      }
    },
  };
}
