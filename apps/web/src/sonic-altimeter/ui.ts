import { type AltimeterBand, type AltimeterSample, normZero } from './altimeter.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-sonic-altimeter-style';

const ALTIMETER_CSS = `
.aw-sonic-altimeter {
  position: fixed;
  right: 16px;
  bottom: 16px;
  top: auto;
  left: auto;
  z-index: 18;
  width: min(296px, calc(100vw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(10, 15, 24, 0.9);
  color: #e8f1fb;
  border: 1px solid rgba(148, 197, 255, 0.28);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-sonic-altimeter[hidden],
.aw-sonic-altimeter[data-open='false'] {
  display: none;
}
html.aw-clean .aw-sonic-altimeter,
.aw-clean .aw-sonic-altimeter,
body:has(.aw-ui.aw-clean) .aw-sonic-altimeter {
  display: none;
}
.aw-sa-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 8px;
}
.aw-sa-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #bae6fd;
}
.aw-sa-band {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 116, 144, 0.28);
  color: #bae6fd;
}
.aw-sa-band[data-band='LOW'] {
  border-color: rgba(251, 191, 36, 0.75);
  background: rgba(180, 83, 9, 0.35);
  color: #fef3c7;
}
.aw-sa-band[data-band='TERRAIN'],
.aw-sa-band[data-band='RIMWALL'] {
  border-color: rgba(248, 113, 113, 0.85);
  background: rgba(153, 27, 27, 0.48);
  color: #fee2e2;
}
.aw-sa-body {
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  gap: 10px;
  align-items: stretch;
  margin-bottom: 8px;
}
.aw-sa-svg {
  display: block;
  width: 96px;
  height: auto;
  border-radius: 8px;
  border: 1px solid rgba(148, 197, 255, 0.22);
  background: #08101c;
}
.aw-sa-stats {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.aw-sa-row {
  border: 1px solid rgba(148, 197, 255, 0.16);
  background: rgba(15, 23, 38, 0.72);
  border-radius: 7px;
  padding: 4px 7px;
}
.aw-sa-k {
  display: block;
  font-size: 10px;
  color: #93c5fd;
  text-transform: uppercase;
}
.aw-sa-v {
  display: block;
  font-size: 12px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-sa-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  margin-bottom: 6px;
}
.aw-sa-btn {
  appearance: none;
  border: 1px solid rgba(148, 197, 255, 0.28);
  background: rgba(20, 31, 49, 0.88);
  color: #e2ecf8;
  border-radius: 6px;
  min-height: 28px;
  padding: 3px 8px;
  cursor: pointer;
  font: inherit;
  font-size: 11px;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-sa-btn[aria-pressed='true'] {
  border-color: #38bdf8;
  background: rgba(14, 116, 144, 0.45);
  font-weight: 700;
}
.aw-sa-status {
  margin: 0;
  min-height: 16px;
  font-size: 11px;
  color: #bae6fd;
}
.aw-sonic-altimeter button:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-sa-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-sonic-altimeter,
  .aw-sa-row,
  .aw-sa-svg,
  .aw-sa-band,
  .aw-sa-btn {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    forced-color-adjust: auto;
  }
  .aw-sa-btn[aria-pressed='true'] {
    outline: 2px solid Highlight;
  }
  .aw-sonic-altimeter button:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface SonicAltimeterUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onToggleMute?: () => void;
  readonly onRequestClose?: () => void;
}

export interface SonicAltimeterUiHandle {
  readonly root: HTMLElement;
  update(sample: AltimeterSample, muted: boolean): void;
  setVisible(visible: boolean): void;
  isVisible(): boolean;
  setStatus(message: string): void;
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

export function createSonicAltimeterUi(opts: SonicAltimeterUiOptions = {}): SonicAltimeterUiHandle {
  const doc = opts.doc ?? globalThis.document;
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  let createdStyle = false;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = ALTIMETER_CSS;
    doc.head.appendChild(styleEl);
    createdStyle = true;
  }

  const root = el(doc, 'aside', 'aw-sonic-altimeter');
  root.dataset.panel = 'sonic-altimeter';
  root.setAttribute('aria-label', 'Sonic Terrain & Rimwall Altimeter');
  root.dataset.open = 'false';
  root.hidden = true;

  const head = el(doc, 'div', 'aw-sa-head');
  const title = el(doc, 'h2', 'aw-sa-title', 'Sonic Altimeter');
  const bandBadge = el(doc, 'span', 'aw-sa-band', 'CRUISE');
  bandBadge.dataset.band = 'CRUISE';
  const closeBtn = el(doc, 'button', 'aw-sa-btn', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Sonic Altimeter (Alt+Shift+V)');
  closeBtn.addEventListener('click', () => opts.onRequestClose?.());
  head.append(title, bandBadge, closeBtn);
  root.appendChild(head);

  // Body: vertical clearance SVG tape + numeric stats
  const body = el(doc, 'div', 'aw-sa-body');
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 96 144',
    width: '96',
    height: '144',
    class: 'aw-sa-svg',
    'aria-hidden': 'true',
  });
  // Caution & Terrain bands near bottom of tape
  svg.appendChild(svgEl(doc, 'rect', { x: 10, y: 120, width: 16, height: 14, fill: '#991b1b' }));
  svg.appendChild(svgEl(doc, 'rect', { x: 10, y: 104, width: 16, height: 16, fill: '#b45309' }));
  svg.appendChild(svgEl(doc, 'rect', { x: 10, y: 14, width: 16, height: 90, fill: '#0f2942' }));
  for (const mark of [0, 50, 100, 150, 200, 250]) {
    const y = 134 - (mark / 250) * 120;
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: 26,
        y1: y.toFixed(1),
        x2: 34,
        y2: y.toFixed(1),
        stroke: '#93c5fd',
        'stroke-width': '1',
      }),
    );
    const lbl = svgEl(doc, 'text', {
      x: 38,
      y: (y + 3).toFixed(1),
      fill: '#cbd5e1',
      'font-size': '8',
      'font-family': 'ui-monospace, monospace',
    });
    lbl.textContent = `${mark}m`;
    svg.appendChild(lbl);
  }
  const needle = svgEl(doc, 'polygon', {
    points: '6,134 14,130 14,138',
    fill: '#fbbf24',
  });
  svg.appendChild(needle);
  body.appendChild(svg);

  const statsCol = el(doc, 'div', 'aw-sa-stats');
  function makeRow(k: string) {
    const row = el(doc, 'div', 'aw-sa-row');
    const lbl = el(doc, 'span', 'aw-sa-k', k);
    const val = el(doc, 'span', 'aw-sa-v', '--');
    row.append(lbl, val);
    statsCol.appendChild(row);
    return val;
  }
  const aglVal = makeRow('AGL / VSI');
  const ttiVal = makeRow('Time To Impact');
  const rimVal = makeRow('Rimwall Clearance');
  const airVal = makeRow('Air Margin');
  body.appendChild(statsCol);
  root.appendChild(body);

  const actions = el(doc, 'div', 'aw-sa-actions');
  const muteBtn = el(doc, 'button', 'aw-sa-btn', 'Cue: Muted');
  muteBtn.type = 'button';
  muteBtn.setAttribute('aria-pressed', 'false');
  muteBtn.addEventListener('click', () => opts.onToggleMute?.());
  actions.appendChild(muteBtn);
  root.appendChild(actions);

  const statusLine = el(doc, 'p', 'aw-sa-status');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  statusLine.setAttribute('aria-atomic', 'true');
  root.appendChild(statusLine);

  const onRootKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Escape') return;
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyV') return;
    if (!e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') return;
    e.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  const parent = opts.container ?? doc.body ?? doc.documentElement;
  parent?.appendChild(root);

  let destroyed = false;
  let lastStatus = '';
  let lastBand: AltimeterBand | '' = '';

  function setStatus(message: string): void {
    if (destroyed || message === lastStatus) return;
    lastStatus = message;
    statusLine.textContent = message;
  }

  function update(s: AltimeterSample, muted: boolean): void {
    if (destroyed) return;
    if (s.band !== lastBand) {
      lastBand = s.band;
      bandBadge.dataset.band = s.band;
      bandBadge.textContent = s.band;
      if (s.band === 'TERRAIN') {
        setStatus(`Terrain pull-up advisory: ${s.altAglM.toFixed(0)} m AGL.`);
      } else if (s.band === 'RIMWALL') {
        setStatus(`Rimwall boundary proximity: ${(s.rimwallDistM / 1000).toFixed(2)} km.`);
      } else if (s.band === 'LOW') {
        setStatus(`Low clearance: ${s.altAglM.toFixed(0)} m AGL.`);
      }
    }

    const offsetPx = normZero(-s.tapeNeedleNorm01 * 120);
    needle.setAttribute('transform', `translate(0 ${offsetPx.toFixed(1)})`);

    const sign = s.climbRateMps > 0.05 ? '+' : '';
    aglVal.textContent = `${s.altAglM.toFixed(0)}m (${sign}${s.climbRateMps.toFixed(1)} m/s)`;
    ttiVal.textContent = s.ttiSec === null ? 'Climbing / Level' : `${s.ttiSec.toFixed(1)} s`;
    rimVal.textContent = `${(s.rimwallDistM / 1000).toFixed(1)} km (${s.rimwallMarginPct.toFixed(0)}%)`;
    airVal.textContent = `${s.airMarginPct.toFixed(0)}% (H ${(s.scaleHeightM / 1000).toFixed(1)}km)`;

    muteBtn.setAttribute('aria-pressed', muted ? 'false' : 'true');
    muteBtn.textContent = muted ? 'Cue: Muted' : 'Cue: Armed';
  }

  function setVisible(visible: boolean): void {
    if (destroyed) return;
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
    setStatus(visible ? 'Sonic altimeter open (Alt+Shift+V to hide).' : 'Sonic altimeter hidden.');
  }

  function isVisible(): boolean {
    return !destroyed && root.dataset.open === 'true';
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    root.removeEventListener('keydown', onRootKeyDown);
    root.remove();
    if (createdStyle) {
      styleEl?.remove();
    }
  }

  return {
    root,
    update,
    setVisible,
    isVisible,
    setStatus,
    destroy,
  };
}
