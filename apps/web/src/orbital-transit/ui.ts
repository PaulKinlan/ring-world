import { dcos, dsin } from '@arcward/detmath';
import {
  normZero,
  type OrbitalTransitSample,
  type TransitPresetId,
  type TransitRouteId,
} from './schedule.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-orbital-transit-style';

const TRANSIT_CSS = `
.aw-orbital-transit {
  position: fixed;
  left: 16px;
  bottom: 186px;
  top: auto;
  right: auto;
  z-index: 19;
  width: min(376px, calc(100vw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 12px 14px;
  background: rgba(9, 14, 24, 0.92);
  color: #e2ecf8;
  border: 1px solid rgba(167, 139, 250, 0.34);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-orbital-transit[hidden],
.aw-orbital-transit[data-open='false'] {
  display: none;
}
html.aw-clean .aw-orbital-transit,
.aw-clean .aw-orbital-transit,
body:has(.aw-ui.aw-clean) .aw-orbital-transit {
  display: none;
}
.aw-ot-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-ot-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #c4b5fd;
}
.aw-ot-mode {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid rgba(167, 139, 250, 0.52);
  background: rgba(91, 33, 182, 0.36);
  color: #ddd6fe;
}
.aw-ot-presets,
.aw-ot-routes {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 6px;
}
.aw-ot-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.86);
  color: #e2e8f0;
  border-radius: 6px;
  padding: 3px 5px;
  font: inherit;
  font-size: 10px;
  cursor: pointer;
}
.aw-ot-btn[aria-pressed='true'] {
  border-color: #a78bfa;
  background: rgba(91, 33, 182, 0.48);
  color: #f5f3ff;
  font-weight: 700;
}
.aw-ot-btn:focus-visible {
  outline: 2px solid #c4b5fd;
  outline-offset: 2px;
}
.aw-ot-body {
  display: grid;
  grid-template-columns: 112px 1fr;
  gap: 10px;
  align-items: center;
  margin-top: 6px;
}
.aw-ot-svg {
  display: block;
  width: 112px;
  height: 112px;
  background: rgba(6, 10, 19, 0.82);
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 8px;
}
.aw-ot-stats {
  display: grid;
  gap: 3px;
}
.aw-ot-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-ot-k {
  color: #94a3b8;
}
.aw-ot-v {
  color: #f8fafc;
  font-weight: 600;
}
.aw-ot-board {
  margin-top: 7px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.2);
  display: grid;
  gap: 2px;
  font-size: 10px;
  color: #cbd5e1;
}
.aw-ot-status {
  margin-top: 6px;
  font-size: 10px;
  color: #94a3b8;
}
@media (prefers-reduced-motion: reduce) {
  .aw-orbital-transit,
  .aw-orbital-transit * {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-orbital-transit {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ot-btn,
  .aw-ot-mode,
  .aw-ot-svg {
    border-color: ButtonText;
    color: CanvasText;
    background: Canvas;
  }
  .aw-ot-btn[aria-pressed='true'],
  .aw-ot-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface OrbitalTransitUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onSelectPreset?: (presetId: TransitPresetId) => void;
  readonly onSelectRoute?: (routeId: TransitRouteId) => void;
  readonly onRequestClose?: () => void;
}

export interface OrbitalTransitUiHandle {
  readonly root: HTMLElement;
  update(sample: OrbitalTransitSample): void;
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

function fmtDuration(sec: number): string {
  const clean = normZero(Math.max(sec, 0));
  if (clean >= 86_400) return `${(clean / 86_400).toFixed(1)} d`;
  if (clean >= 3600) return `${(clean / 3600).toFixed(1)} h`;
  if (clean >= 60) return `${(clean / 60).toFixed(1)} m`;
  return `${clean.toFixed(0)} s`;
}

export function createOrbitalTransitUi(opts: OrbitalTransitUiOptions = {}): OrbitalTransitUiHandle {
  const doc = opts.doc ?? globalThis.document;
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  let createdStyle = false;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = TRANSIT_CSS;
    doc.head.appendChild(styleEl);
    createdStyle = true;
  }

  const root = el(doc, 'aside', 'aw-orbital-transit');
  root.dataset.panel = 'orbital-transit';
  root.setAttribute('aria-label', 'Builder Transit & Orbital Station Map HUD');
  root.dataset.open = 'false';
  root.hidden = true;

  const head = el(doc, 'div', 'aw-ot-head');
  const title = el(doc, 'h2', 'aw-ot-title', 'Orbital Transit');
  const modeBadge = el(doc, 'span', 'aw-ot-mode', 'RAIL');
  const closeBtn = el(doc, 'button', 'aw-ot-btn', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Orbital Transit Map (Alt+Shift+Q)');
  closeBtn.addEventListener('click', () => opts.onRequestClose?.());
  head.append(title, modeBadge, closeBtn);
  root.appendChild(head);

  const presetsRow = el(doc, 'div', 'aw-ot-presets');
  const presetBtns = new Map<TransitPresetId, HTMLButtonElement>();
  for (const [id, label] of [
    ['live', 'Live'],
    ['great', 'Great'],
    ['small', 'Small'],
    ['bishop', 'Bishop'],
  ] as const) {
    const btn = el(doc, 'button', 'aw-ot-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'live' ? 'true' : 'false');
    btn.addEventListener('click', () => opts.onSelectPreset?.(id));
    presetsRow.appendChild(btn);
    presetBtns.set(id, btn);
  }
  root.appendChild(presetsRow);

  const routesRow = el(doc, 'div', 'aw-ot-routes');
  const routeBtns = new Map<TransitRouteId, HTMLButtonElement>();
  for (const [id, label] of [
    ['rim-express', 'Rim Rail'],
    ['arch-chord', 'Chord Ferry'],
    ['spill-maglev', 'Maglev'],
    ['terminator-shuttle', 'Terminator'],
  ] as const) {
    const btn = el(doc, 'button', 'aw-ot-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'rim-express' ? 'true' : 'false');
    btn.addEventListener('click', () => opts.onSelectRoute?.(id));
    routesRow.appendChild(btn);
    routeBtns.set(id, btn);
  }
  root.appendChild(routesRow);

  const body = el(doc, 'div', 'aw-ot-body');
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 112 112',
    width: '112',
    height: '112',
    class: 'aw-ot-svg',
    'aria-hidden': 'true',
  });
  const cx = 56;
  const cy = 56;
  const ringR = 42;
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx,
      cy,
      r: ringR,
      fill: 'none',
      stroke: 'rgba(148,163,184,0.35)',
      'stroke-width': 2,
    }),
  );
  const chordLine = svgEl(doc, 'line', {
    x1: cx,
    y1: cy - ringR,
    x2: cx + ringR,
    y2: cy,
    stroke: '#a78bfa',
    'stroke-width': 2,
    'stroke-dasharray': '4 2',
  });
  const stationDots = [0, 1, 2, 3].map(() =>
    svgEl(doc, 'circle', { cx, cy: cy - ringR, r: 3.5, fill: '#38bdf8' }),
  );
  const playerDot = svgEl(doc, 'circle', {
    cx,
    cy: cy - ringR,
    r: 4,
    fill: '#facc15',
  });
  svg.append(chordLine, ...stationDots, playerDot);

  const stats = el(doc, 'div', 'aw-ot-stats');
  function statRow(label: string) {
    const row = el(doc, 'div', 'aw-ot-row');
    const k = el(doc, 'span', 'aw-ot-k', label);
    const v = el(doc, 'span', 'aw-ot-v', '—');
    row.append(k, v);
    stats.appendChild(row);
    return v;
  }
  const nextVal = statRow('Next Stop');
  const etaVal = statRow('Next ETA');
  const savingsVal = statRow('Chord Save');
  const gLoadVal = statRow('Spin / Anti G');

  body.append(svg, stats);
  root.appendChild(body);

  const boardBox = el(doc, 'div', 'aw-ot-board');
  const boardRows = [0, 1, 2, 3].map(() => el(doc, 'div', 'aw-ot-board-row', '—'));
  for (const r of boardRows) {
    boardBox.appendChild(r);
  }
  root.appendChild(boardBox);

  const statusLine = el(doc, 'div', 'aw-ot-status', 'Alt+Shift+Q toggles Orbital Transit Map.');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  root.appendChild(statusLine);

  const onRootKeyDown = (e: KeyboardEvent) => {
    const isToggle = e.code === 'KeyQ' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
    if (
      e.code === 'Escape' ||
      isToggle ||
      (e.code === 'KeyH' && !e.altKey && !e.ctrlKey && !e.metaKey)
    ) {
      return;
    }
    e.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  const mountTarget = opts.container ?? doc.body ?? doc.documentElement;
  mountTarget?.appendChild(root);

  let visible = false;
  let lastRouteId: TransitRouteId | null = null;
  let lastPresetId: TransitPresetId | null = null;

  function setVisible(next: boolean): void {
    visible = Boolean(next);
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
  }

  function update(sample: OrbitalTransitSample): void {
    for (const [id, btn] of presetBtns) {
      btn.setAttribute('aria-pressed', id === sample.presetId ? 'true' : 'false');
    }
    for (const [id, btn] of routeBtns) {
      btn.setAttribute('aria-pressed', id === sample.routeId ? 'true' : 'false');
    }

    modeBadge.textContent = sample.transitMode.toUpperCase();
    nextVal.textContent = sample.nextStationName;
    etaVal.textContent = fmtDuration(sample.nextStationEtaS);
    savingsVal.textContent = `${sample.legSavings.savedPct.toFixed(1)}% (${sample.legSavings.arcDeg.toFixed(0)}°)`;
    gLoadVal.textContent = `${sample.spinwardG.toFixed(3)} / ${sample.antiSpinwardG.toFixed(3)}`;

    sample.stations.forEach((st, i) => {
      const row = boardRows[i];
      if (row) {
        row.textContent = `${st.name} · ETA ${fmtDuration(st.etaS)} · Elev ${st.elevationM.toFixed(0)}m`;
      }
      const dot = stationDots[i];
      if (dot) {
        const theta = (st.arcDeg * Math.PI) / 180;
        const elevOffset = Math.min(8, st.elevationM / 2000);
        const rDot = ringR - elevOffset;
        dot.setAttribute('cx', (cx + rDot * dsin(theta)).toFixed(1));
        dot.setAttribute('cy', (cy - rDot * dcos(theta)).toFixed(1));
      }
    });

    // Chord shortcut line across legArcDeg from player dot at top (cx, cy - ringR)
    const legPhi = (sample.legSavings.arcDeg * Math.PI) / 180;
    chordLine.setAttribute('x1', String(cx));
    chordLine.setAttribute('y1', String(cy - ringR));
    chordLine.setAttribute('x2', (cx + ringR * dsin(legPhi)).toFixed(1));
    chordLine.setAttribute('y2', (cy - ringR * dcos(legPhi)).toFixed(1));
    chordLine.setAttribute('opacity', sample.transitMode === 'chord' ? '1' : '0.35');

    if (sample.routeId !== lastRouteId || sample.presetId !== lastPresetId) {
      lastRouteId = sample.routeId;
      lastPresetId = sample.presetId;
      statusLine.textContent = `${sample.presetLabel} · ${sample.routeLabel}: next stop ${sample.nextStationName} in ${fmtDuration(sample.nextStationEtaS)}.`;
    }
  }

  function setStatus(message: string): void {
    statusLine.textContent = message;
  }

  function destroy(): void {
    root.removeEventListener('keydown', onRootKeyDown);
    root.remove();
    if (createdStyle) styleEl?.remove();
  }

  return {
    root,
    update,
    setVisible,
    isVisible: () => visible,
    setStatus,
    destroy,
  };
}
