import { dcos, dsin } from '@arcward/detmath';
import {
  type GravityLabSample,
  type GravityPresetId,
  type GravityStatusBand,
  normZero,
} from './centrifuge.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-gravity-lab-style';

const GRAVITY_LAB_CSS = `
.aw-gravity-lab {
  position: fixed;
  left: 16px;
  top: 64px;
  right: auto;
  bottom: auto;
  z-index: 19;
  width: min(352px, calc(100vw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 12px 14px;
  background: rgba(10, 16, 26, 0.92);
  color: #e2ecf8;
  border: 1px solid rgba(52, 211, 153, 0.34);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-gravity-lab[hidden],
.aw-gravity-lab[data-open='false'] {
  display: none;
}
html.aw-clean .aw-gravity-lab,
.aw-clean .aw-gravity-lab,
body:has(.aw-ui.aw-clean) .aw-gravity-lab {
  display: none;
}
.aw-gl-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-gl-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #6ee7b7;
}
.aw-gl-band {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid rgba(52, 211, 153, 0.5);
  background: rgba(6, 95, 70, 0.36);
  color: #a7f3d0;
}
.aw-gl-band[data-band='MICRO_G'] {
  border-color: rgba(96, 165, 250, 0.72);
  background: rgba(30, 58, 138, 0.45);
  color: #bfdbfe;
}
.aw-gl-band[data-band='HEAVY_G'] {
  border-color: rgba(248, 113, 113, 0.8);
  background: rgba(153, 27, 27, 0.45);
  color: #fecaca;
}
.aw-gl-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 8px;
}
.aw-gl-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.86);
  color: #e2e8f0;
  border-radius: 6px;
  padding: 4px 6px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-gl-btn[aria-pressed='true'] {
  border-color: #34d399;
  background: rgba(6, 95, 70, 0.48);
  color: #ecfdf5;
  font-weight: 700;
}
.aw-gl-btn:focus-visible,
.aw-gl-slider:focus-visible {
  outline: 2px solid #6ee7b7;
  outline-offset: 2px;
}
.aw-gl-slider-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-gl-slider {
  flex: 1;
  accent-color: #34d399;
}
.aw-gl-body {
  display: grid;
  grid-template-columns: 112px 1fr;
  gap: 10px;
  align-items: center;
}
.aw-gl-svg {
  display: block;
  width: 112px;
  height: 112px;
  background: rgba(6, 10, 19, 0.8);
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 8px;
}
.aw-gl-stats {
  display: grid;
  gap: 3px;
}
.aw-gl-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-gl-k {
  color: #94a3b8;
}
.aw-gl-v {
  color: #f8fafc;
  font-weight: 600;
}
.aw-gl-vectors {
  margin-top: 7px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.2);
  display: grid;
  gap: 2px;
  font-size: 10px;
  color: #cbd5e1;
}
.aw-gl-status {
  margin-top: 6px;
  font-size: 10px;
  color: #94a3b8;
}
@media (prefers-reduced-motion: reduce) {
  .aw-gravity-lab,
  .aw-gravity-lab * {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-gravity-lab {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-gl-btn,
  .aw-gl-band,
  .aw-gl-svg {
    border-color: ButtonText;
    color: CanvasText;
    background: Canvas;
  }
  .aw-gl-btn[aria-pressed='true'],
  .aw-gl-btn:focus-visible,
  .aw-gl-slider:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface GravityLabUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onSelectPreset?: (presetId: GravityPresetId) => void;
  readonly onChangeOffsetFraction?: (fractionOfSpin: number) => void;
  readonly onRequestClose?: () => void;
}

export interface GravityLabUiHandle {
  readonly root: HTMLElement;
  update(sample: GravityLabSample, offsetFraction: number): void;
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

function fmtSpeed(mps: number): string {
  const abs = Math.abs(mps);
  const sign = mps < 0 ? '-' : '';
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)} km/s`;
  return `${sign}${abs.toFixed(0)} m/s`;
}

export function createGravityLabUi(opts: GravityLabUiOptions = {}): GravityLabUiHandle {
  const doc = opts.doc ?? globalThis.document;
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  let createdStyle = false;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = GRAVITY_LAB_CSS;
    doc.head.appendChild(styleEl);
    createdStyle = true;
  }

  const root = el(doc, 'aside', 'aw-gravity-lab');
  root.dataset.panel = 'gravity-lab';
  root.setAttribute('aria-label', 'Artificial-Gravity & Coriolis Plumb-Bob HUD');
  root.dataset.open = 'false';
  root.hidden = true;

  const head = el(doc, 'div', 'aw-gl-head');
  const title = el(doc, 'h2', 'aw-gl-title', 'Gravity Lab');
  const bandBadge = el(doc, 'span', 'aw-gl-band', 'EARTHLIKE');
  bandBadge.dataset.band = 'EARTHLIKE';
  const closeBtn = el(doc, 'button', 'aw-gl-btn', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Gravity Lab (Alt+Shift+Y)');
  closeBtn.addEventListener('click', () => opts.onRequestClose?.());
  head.append(title, bandBadge, closeBtn);
  root.appendChild(head);

  const presetsRow = el(doc, 'div', 'aw-gl-presets');
  const presetBtns = new Map<GravityPresetId, HTMLButtonElement>();
  const presetDefs: Array<[GravityPresetId, string]> = [
    ['live', 'Live'],
    ['great', 'Great'],
    ['small', 'Small'],
    ['bishop', 'Bishop'],
  ];
  for (const [id, label] of presetDefs) {
    const btn = el(doc, 'button', 'aw-gl-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'live' ? 'true' : 'false');
    btn.addEventListener('click', () => opts.onSelectPreset?.(id));
    presetsRow.appendChild(btn);
    presetBtns.set(id, btn);
  }
  root.appendChild(presetsRow);

  const sliderRow = el(doc, 'div', 'aw-gl-slider-row');
  const boostLabel = el(doc, 'span', 'aw-gl-k', 'Spin +0%');
  const slider = el(doc, 'input', 'aw-gl-slider');
  slider.type = 'range';
  slider.min = '-100';
  slider.max = '100';
  slider.step = '5';
  slider.value = '0';
  slider.setAttribute('aria-label', 'Anti-spinward to spinward velocity fraction (%)');
  slider.addEventListener('input', () => {
    const pct = Number.parseFloat(slider.value);
    if (Number.isFinite(pct)) opts.onChangeOffsetFraction?.(pct / 100);
  });
  sliderRow.append(boostLabel, slider);
  root.appendChild(sliderRow);

  const body = el(doc, 'div', 'aw-gl-body');
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 112 112',
    width: '112',
    height: '112',
    class: 'aw-gl-svg',
    'aria-hidden': 'true',
  });
  // Plumb-bob pendulum pivot at top (56, 16) + quadratic centrifuge g-curve across bottom
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: 56,
      y1: 14,
      x2: 56,
      y2: 72,
      stroke: 'rgba(148,163,184,0.35)',
      'stroke-dasharray': '2 2',
      'stroke-width': 1,
    }),
  );
  const plumbWire = svgEl(doc, 'line', {
    x1: 56,
    y1: 14,
    x2: 56,
    y2: 64,
    stroke: '#34d399',
    'stroke-width': 2.5,
  });
  const plumbBob = svgEl(doc, 'circle', {
    cx: 56,
    cy: 64,
    r: 5,
    fill: '#6ee7b7',
  });
  const gCurvePath = svgEl(doc, 'path', {
    d: 'M 10 102 Q 56 96 102 74',
    fill: 'none',
    stroke: '#38bdf8',
    'stroke-width': 2,
  });
  const gMarker = svgEl(doc, 'circle', { cx: 56, cy: 90, r: 3.5, fill: '#fbbf24' });
  svg.append(gCurvePath, plumbWire, plumbBob, gMarker);

  const stats = el(doc, 'div', 'aw-gl-stats');
  function statRow(label: string) {
    const row = el(doc, 'div', 'aw-gl-row');
    const k = el(doc, 'span', 'aw-gl-k', label);
    const v = el(doc, 'span', 'aw-gl-v', '—');
    row.append(k, v);
    stats.appendChild(row);
    return v;
  }
  const effGVal = statRow('Effective G');
  const spinVal = statRow('Rim Spin');
  const zeroGVal = statRow('Zero-G v');
  const driftVal = statRow('100m Drift');
  const cantVal = statRow('Plumb Cant');

  body.append(svg, stats);
  root.appendChild(body);

  const vectorsBox = el(doc, 'div', 'aw-gl-vectors');
  const vectorRows = [
    el(doc, 'div', 'aw-gl-vector-row', 'Walk: —'),
    el(doc, 'div', 'aw-gl-vector-row', 'Flycycle: —'),
    el(doc, 'div', 'aw-gl-vector-row', 'Ship: —'),
  ];
  for (const r of vectorRows) {
    vectorsBox.appendChild(r);
  }
  root.appendChild(vectorsBox);

  const statusLine = el(doc, 'div', 'aw-gl-status', 'Alt+Shift+Y toggles Gravity Lab.');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  root.appendChild(statusLine);

  const onRootKeyDown = (e: KeyboardEvent) => {
    const isToggle = e.code === 'KeyY' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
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
  let lastBand: GravityStatusBand | null = null;
  let lastPresetId: GravityPresetId | null = null;

  function setVisible(next: boolean): void {
    visible = Boolean(next);
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
  }

  function update(sample: GravityLabSample, offsetFraction: number): void {
    for (const [id, btn] of presetBtns) {
      btn.setAttribute('aria-pressed', id === sample.presetId ? 'true' : 'false');
    }
    const pct = Math.round(normZero(offsetFraction) * 100);
    boostLabel.textContent = `Spin ${pct >= 0 ? `+${pct}` : String(pct)}%`;
    slider.value = String(pct);

    bandBadge.textContent = sample.band;
    bandBadge.dataset.band = sample.band;

    effGVal.textContent = `${sample.effectiveG.toFixed(3)} g`;
    spinVal.textContent = fmtSpeed(sample.spinVelocityMps);
    zeroGVal.textContent = fmtSpeed(sample.zeroGThresholdMps);
    driftVal.textContent = `${sample.coriolisDriftM.toFixed(2)} m`;
    cantVal.textContent = `${sample.plumbCantDeg.toFixed(2)}°`;

    sample.craftVectors.forEach((vec, i) => {
      const row = vectorRows[i];
      if (!row) return;
      row.textContent = `${vec.label} (${vec.speedMps}m/s): +${vec.spinwardG.toFixed(4)}g / -${vec.antiSpinwardG.toFixed(4)}g`;
    });

    // Update SVG plumb-bob angle & centrifuge marker
    const clampedRad = Math.max(-0.7, Math.min(0.7, (sample.plumbCantDeg * Math.PI) / 180));
    const len = 48;
    const bx = 56 + len * dsin(clampedRad);
    const by = 14 + len * dcos(clampedRad);
    plumbWire.setAttribute('x2', bx.toFixed(1));
    plumbWire.setAttribute('y2', by.toFixed(1));
    plumbBob.setAttribute('cx', bx.toFixed(1));
    plumbBob.setAttribute('cy', by.toFixed(1));

    const normFrac = Math.max(-1, Math.min(1, offsetFraction));
    const mx = 56 + normFrac * 46;
    const gRatio = Math.max(0, Math.min(4, sample.effectiveG / Math.max(0.1, sample.baseG)));
    const my = 102 - (gRatio / 4) * 28;
    gMarker.setAttribute('cx', mx.toFixed(1));
    gMarker.setAttribute('cy', my.toFixed(1));

    if (sample.band !== lastBand || sample.presetId !== lastPresetId) {
      lastBand = sample.band;
      lastPresetId = sample.presetId;
      statusLine.textContent = `${sample.presetLabel}: ${sample.effectiveG.toFixed(2)} g (${sample.band}), 100m Coriolis drift ${sample.coriolisDriftM.toFixed(2)} m.`;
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
