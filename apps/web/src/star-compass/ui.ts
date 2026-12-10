// Accessible #5106 Star Compass HUD + safe `createElementNS` SVG Heading Rose (#2330).
// Zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, full forced-colors & Clean View support.
import {
  compassPolarPoint,
  formatCompassBearing,
  formatCompassDistanceM,
  formatCompassSignedDeg,
  type StarCompassSnapshot,
} from './model.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-star-compass-style';
const styleRefCounts = new WeakMap<Document, number>();

export const STAR_COMPASS_CSS = `
.aw-star-compass {
  position: fixed;
  bottom: 16px;
  left: 16px;
  top: auto;
  right: auto;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(308px, calc(100dvw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(9, 14, 24, 0.86);
  color: #edf2ff;
  border: 1px solid rgba(56, 189, 248, 0.34);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font: 12px/1.38 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
  user-select: none;
}
.aw-star-compass[data-open="true"],
.aw-star-compass:has([data-open="true"]),
.aw-star-compass:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-star-compass[data-open='false'] .aw-sc-body,
.aw-star-compass[data-open='false'] .aw-sc-status {
  display: none;
}
.aw-sc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-sc-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #7dd3fc;
}
.aw-sc-toggle {
  appearance: none;
  border: 1px solid rgba(56, 189, 248, 0.42);
  background: rgba(56, 189, 248, 0.14);
  color: #e0f2fe;
  border-radius: 999px;
  padding: 3px 9px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-sc-toggle:hover {
  background: rgba(56, 189, 248, 0.28);
}
.aw-sc-toggle:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-sc-toggle[aria-expanded='false'] {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.32);
  color: #cbd5e1;
}
.aw-sc-body {
  display: grid;
  grid-template-columns: 112px 1fr;
  gap: 10px;
  align-items: center;
  margin-top: 8px;
}
.aw-sc-svg {
  width: 112px;
  height: 112px;
  display: block;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-sc-metrics {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.aw-sc-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-sc-label {
  color: #94a3b8;
}
.aw-sc-value {
  color: #f8fafc;
  font-weight: 600;
  text-align: right;
}
.aw-sc-status {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 11px;
  color: #e2e8f0;
}
html.aw-clean .aw-star-compass,
body.aw-clean .aw-star-compass,
.aw-clean .aw-star-compass,
.aw-ui.aw-clean .aw-star-compass,
body:has(.aw-ui.aw-clean) .aw-star-compass {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-star-compass,
  .aw-sc-toggle {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-star-compass {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
  .aw-sc-title,
  .aw-sc-value,
  .aw-sc-status {
    color: CanvasText;
  }
  .aw-sc-label {
    color: GrayText;
  }
  .aw-sc-toggle,
  .aw-sc-toggle:hover,
  .aw-sc-toggle[aria-expanded='false'] {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-sc-toggle:focus-visible {
    outline: 2px solid Highlight;
  }
  .aw-sc-svg {
    background: Canvas;
    border: 1px solid CanvasText;
  }
}
`;

export interface StarCompassUiOptions {
  readonly doc?: Document;
  readonly initialOpen?: boolean;
  readonly onToggle?: (open: boolean) => void;
}

export interface StarCompassUiHandle {
  readonly root: HTMLElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  update(snapshot: StarCompassSnapshot): void;
  destroy(): void;
}

function retainStyle(doc: Document): void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const target = doc.head ?? doc.documentElement ?? doc.body;
  if (!target || typeof doc.createElement !== 'function') return;
  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent = STAR_COMPASS_CSS;
  target.appendChild(styleEl);
}

function releaseStyle(doc: Document): void {
  const prev = styleRefCounts.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next > 0) {
    styleRefCounts.set(doc, next);
    return;
  }
  styleRefCounts.delete(doc);
  if (typeof doc.getElementById === 'function') {
    const existing = doc.getElementById(STYLE_ID);
    existing?.remove?.();
  }
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const el =
    typeof doc.createElementNS === 'function'
      ? (doc.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[K])
      : (doc.createElement(tag) as unknown as SVGElementTagNameMap[K]);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

export function createStarCompassUi(options: StarCompassUiOptions = {}): StarCompassUiHandle {
  const doc = options.doc ?? document;
  retainStyle(doc);

  let open = options.initialOpen ?? true;
  let destroyed = false;

  const root = doc.createElement('section');
  root.className = 'aw-star-compass';
  root.setAttribute('aria-label', 'Star Compass Ring Heading Rose');
  root.setAttribute('data-open', open ? 'true' : 'false');

  const head = doc.createElement('div');
  head.className = 'aw-sc-head';

  const title = doc.createElement('h2');
  title.className = 'aw-sc-title';
  title.textContent = 'Star Compass';

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-sc-toggle';
  const syncToggleUi = (): void => {
    root.setAttribute('data-open', open ? 'true' : 'false');
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggleBtn.setAttribute('aria-label', open ? 'Collapse Star Compass' : 'Expand Star Compass');
    toggleBtn.textContent = open ? 'Rose · Alt+Shift+C' : '000° SPN';
  };
  syncToggleUi();

  const onToggleClick = (): void => {
    if (destroyed) return;
    open = !open;
    syncToggleUi();
    options.onToggle?.(open);
  };
  toggleBtn.addEventListener('click', onToggleClick);
  head.append(title, toggleBtn);

  const body = doc.createElement('div');
  body.className = 'aw-sc-body';

  // Heading-up SVG Rose (`viewBox 0 0 112 112`, center `(56, 56)`, dial radius `42`).
  const CX = 56;
  const CY = 56;
  const DIAL_R = 40;
  const LABEL_R = 45;
  const svg = svgEl(doc, 'svg', {
    class: 'aw-sc-svg',
    viewBox: '0 0 112 112',
    role: 'img',
    'aria-label':
      'Heading-up ring heading rose showing Spinward, Anti-Spinward, Rim, and Star vectors',
  });

  const outerRing = svgEl(doc, 'circle', {
    cx: String(CX),
    cy: String(CY),
    r: String(DIAL_R),
    fill: 'none',
    stroke: '#334155',
    'stroke-width': '1.5',
  });
  const innerRing = svgEl(doc, 'circle', {
    cx: String(CX),
    cy: String(CY),
    r: '22',
    fill: 'none',
    stroke: '#1e293b',
    'stroke-width': '1',
    'stroke-dasharray': '2 3',
  });
  // Arch meridian spine (`+s` Spinward to `-s` Anti-Spinward) and Rim cross axis (`+u` to `-u`).
  const archLine = svgEl(doc, 'line', {
    x1: '56',
    y1: '16',
    x2: '56',
    y2: '96',
    stroke: '#38bdf8',
    'stroke-width': '2',
    'stroke-opacity': '0.5',
  });
  const rimLine = svgEl(doc, 'line', {
    x1: '16',
    y1: '56',
    x2: '96',
    y2: '56',
    stroke: '#64748b',
    'stroke-width': '1',
    'stroke-dasharray': '2 2',
  });
  // Fixed forward gaze lubber triangle at 12 o'clock.
  const lubber = svgEl(doc, 'polygon', {
    points: '56,4 52,12 60,12',
    fill: '#f8fafc',
  });
  const spinTip = svgEl(doc, 'circle', {
    cx: '56',
    cy: '16',
    r: '4',
    fill: '#38bdf8',
    stroke: '#082f49',
    'stroke-width': '1',
  });
  const antiTip = svgEl(doc, 'circle', {
    cx: '56',
    cy: '96',
    r: '3',
    fill: '#94a3b8',
  });
  const solarRay = svgEl(doc, 'line', {
    x1: '56',
    y1: '56',
    x2: '56',
    y2: '30',
    stroke: '#fbbf24',
    'stroke-width': '1.5',
    'stroke-opacity': '0.85',
  });
  const solarMarker = svgEl(doc, 'circle', {
    cx: '56',
    cy: '30',
    r: '4.2',
    fill: '#fbbf24',
    stroke: '#fef3c7',
    'stroke-width': '1',
  });
  const centerDot = svgEl(doc, 'circle', {
    cx: '56',
    cy: '56',
    r: '2.5',
    fill: '#f8fafc',
  });

  const makeCardinalText = (text: string, fill: string): SVGTextElement => {
    const el = svgEl(doc, 'text', {
      x: '56',
      y: '11',
      fill,
      'font-size': '8',
      'font-weight': '700',
      'text-anchor': 'middle',
      'dominant-baseline': 'central',
    });
    el.textContent = text;
    return el;
  };
  const labelSpn = makeCardinalText('+S', '#7dd3fc');
  const labelAnti = makeCardinalText('-S', '#94a3b8');
  const labelStbd = makeCardinalText('+U', '#cbd5e1');
  const labelPort = makeCardinalText('-U', '#cbd5e1');

  svg.append(
    outerRing,
    innerRing,
    archLine,
    rimLine,
    lubber,
    spinTip,
    antiTip,
    solarRay,
    solarMarker,
    centerDot,
    labelSpn,
    labelAnti,
    labelStbd,
    labelPort,
  );

  const metrics = doc.createElement('div');
  metrics.className = 'aw-sc-metrics';
  const makeRow = (labelText: string): HTMLSpanElement => {
    const row = doc.createElement('div');
    row.className = 'aw-sc-row';
    const label = doc.createElement('span');
    label.className = 'aw-sc-label';
    label.textContent = labelText;
    const value = doc.createElement('span');
    value.className = 'aw-sc-value';
    value.textContent = '--';
    row.append(label, value);
    metrics.append(row);
    return value;
  };

  const headingVal = makeRow('Heading');
  const spinRelVal = makeRow('Spin (+s)');
  const starVal = makeRow('Star');
  const archVal = makeRow('Arch');
  const rimVal = makeRow('Rim Clear');
  body.append(svg, metrics);

  const statusEl = doc.createElement('div');
  statusEl.className = 'aw-sc-status';
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  statusEl.textContent = 'Awaiting ring pose…';

  root.append(head, body, statusEl);
  const host = doc.body ?? doc.documentElement;
  host?.appendChild?.(root);

  let lastHeadingBadge = '000° SPN';

  return {
    root,
    isOpen: () => open,
    setOpen(next) {
      if (destroyed) return;
      const clean = Boolean(next);
      if (open === clean) return;
      open = clean;
      syncToggleUi();
      if (!open) toggleBtn.textContent = lastHeadingBadge;
    },
    update(snapshot) {
      if (destroyed) return;
      const headingStr = `${formatCompassBearing(snapshot.headingDeg)} ${snapshot.cardinal}`;
      lastHeadingBadge = headingStr;
      if (!open) toggleBtn.textContent = headingStr;

      const spnPt = compassPolarPoint(CX, CY, DIAL_R, snapshot.spinRelDeg);
      const antiPt = compassPolarPoint(CX, CY, DIAL_R, snapshot.antiRelDeg);
      const stbdPt = compassPolarPoint(CX, CY, DIAL_R, snapshot.starboardRelDeg);
      const portPt = compassPolarPoint(CX, CY, DIAL_R, snapshot.portRelDeg);

      archLine.setAttribute('x1', spnPt.x.toFixed(1));
      archLine.setAttribute('y1', spnPt.y.toFixed(1));
      archLine.setAttribute('x2', antiPt.x.toFixed(1));
      archLine.setAttribute('y2', antiPt.y.toFixed(1));

      rimLine.setAttribute('x1', stbdPt.x.toFixed(1));
      rimLine.setAttribute('y1', stbdPt.y.toFixed(1));
      rimLine.setAttribute('x2', portPt.x.toFixed(1));
      rimLine.setAttribute('y2', portPt.y.toFixed(1));

      spinTip.setAttribute('cx', spnPt.x.toFixed(1));
      spinTip.setAttribute('cy', spnPt.y.toFixed(1));
      antiTip.setAttribute('cx', antiPt.x.toFixed(1));
      antiTip.setAttribute('cy', antiPt.y.toFixed(1));

      const spnLbl = compassPolarPoint(CX, CY, LABEL_R, snapshot.spinRelDeg);
      const antiLbl = compassPolarPoint(CX, CY, LABEL_R, snapshot.antiRelDeg);
      const stbdLbl = compassPolarPoint(CX, CY, LABEL_R, snapshot.starboardRelDeg);
      const portLbl = compassPolarPoint(CX, CY, LABEL_R, snapshot.portRelDeg);
      labelSpn.setAttribute('x', spnLbl.x.toFixed(1));
      labelSpn.setAttribute('y', spnLbl.y.toFixed(1));
      labelAnti.setAttribute('x', antiLbl.x.toFixed(1));
      labelAnti.setAttribute('y', antiLbl.y.toFixed(1));
      labelStbd.setAttribute('x', stbdLbl.x.toFixed(1));
      labelStbd.setAttribute('y', stbdLbl.y.toFixed(1));
      labelPort.setAttribute('x', portLbl.x.toFixed(1));
      labelPort.setAttribute('y', portLbl.y.toFixed(1));

      // Project star from center (90 deg zenith = center, 0 deg horizon = outer ring).
      const solarR = Math.max(0, 1 - Math.max(0, snapshot.solarElevDeg) / 90) * (DIAL_R - 6);
      const starPt = compassPolarPoint(CX, CY, solarR, snapshot.solarRelDeg);
      solarRay.setAttribute('x2', starPt.x.toFixed(1));
      solarRay.setAttribute('y2', starPt.y.toFixed(1));
      solarMarker.setAttribute('cx', starPt.x.toFixed(1));
      solarMarker.setAttribute('cy', starPt.y.toFixed(1));
      solarMarker.setAttribute(
        'fill',
        snapshot.sunVisible >= 0.5 ? '#fbbf24' : snapshot.sunVisible > 0.04 ? '#f59e0b' : '#64748b',
      );

      headingVal.textContent = `${headingStr} (${formatCompassSignedDeg(snapshot.pitchDeg)})`;
      spinRelVal.textContent = `${formatCompassSignedDeg(snapshot.spinRelDeg)} · ${snapshot.spinSpeedKms.toFixed(1)} km/s`;
      starVal.textContent = `${formatCompassBearing(snapshot.solarBearingDeg)} · ${Math.round(snapshot.solarElevDeg)}°`;
      archVal.textContent = `${snapshot.archAlignment} (${snapshot.archTiltDeg.toFixed(1)}°)`;
      rimVal.textContent = `${formatCompassDistanceM(snapshot.rimClearanceM)}`;
      statusEl.textContent = `${snapshot.cardinalTitle} · ${snapshot.solarStatus} (${Math.round(snapshot.sunVisible * 100)}% sun)`;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
      root.remove?.();
      releaseStyle(doc);
    },
  };
}
