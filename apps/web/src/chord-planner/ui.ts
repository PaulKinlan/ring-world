import { dcos, dsin } from '@arcward/detmath';
import {
  type ChordAdvisory,
  type ChordPlanResult,
  type ChordPresetId,
  MAX_ARC_DEG,
  MIN_ARC_DEG,
  normZero,
} from './planner.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-chord-planner-style';

const PLANNER_CSS = `
.aw-chord-planner {
  position: fixed;
  left: 16px;
  bottom: 16px;
  top: auto;
  right: auto;
  z-index: 19;
  width: min(360px, calc(100vw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 12px 14px;
  background: rgba(9, 14, 24, 0.92);
  color: #e2ecf8;
  border: 1px solid rgba(125, 211, 252, 0.28);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-chord-planner[hidden],
.aw-chord-planner[data-open='false'] {
  display: none;
}
html.aw-clean .aw-chord-planner,
.aw-clean .aw-chord-planner,
body:has(.aw-ui.aw-clean) .aw-chord-planner {
  display: none;
}
.aw-cp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-cp-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #7dd3fc;
}
.aw-cp-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 116, 144, 0.3);
  color: #bae6fd;
}
.aw-cp-badge[data-advisory='RIM_RISK'] {
  border-color: rgba(251, 191, 36, 0.78);
  background: rgba(180, 83, 9, 0.36);
  color: #fde68a;
}
.aw-cp-badge[data-advisory='CORONA_CAUTION'] {
  border-color: rgba(248, 113, 113, 0.85);
  background: rgba(185, 28, 28, 0.46);
  color: #fecaca;
}
.aw-cp-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 8px;
}
.aw-cp-btn {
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
.aw-cp-btn[aria-pressed='true'] {
  border-color: #38bdf8;
  background: rgba(14, 116, 144, 0.48);
  color: #f0f9ff;
  font-weight: 700;
}
.aw-cp-btn:focus-visible,
.aw-cp-slider:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
.aw-cp-slider-row {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-cp-slider {
  flex: 1;
  accent-color: #38bdf8;
}
.aw-cp-body {
  display: grid;
  grid-template-columns: 112px 1fr;
  gap: 10px;
  align-items: center;
}
.aw-cp-svg {
  display: block;
  width: 112px;
  height: 112px;
  background: rgba(5, 9, 17, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 8px;
}
.aw-cp-stats {
  display: grid;
  gap: 3px;
}
.aw-cp-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-cp-k {
  color: #94a3b8;
}
.aw-cp-v {
  color: #f8fafc;
  font-weight: 600;
}
.aw-cp-status {
  margin-top: 7px;
  font-size: 10px;
  color: #cbd5e1;
}
@media (prefers-reduced-motion: reduce) {
  .aw-chord-planner,
  .aw-chord-planner * {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-chord-planner {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-cp-btn,
  .aw-cp-badge,
  .aw-cp-svg {
    border-color: ButtonText;
    color: CanvasText;
    background: Canvas;
  }
  .aw-cp-btn[aria-pressed='true'] {
    outline: 2px solid Highlight;
  }
  .aw-cp-btn:focus-visible,
  .aw-cp-slider:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface ChordPlannerUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onSelectPreset?: (presetId: ChordPresetId) => void;
  readonly onChangeArcDeg?: (arcDeg: number) => void;
  readonly onRequestClose?: () => void;
}

export interface ChordPlannerUiHandle {
  readonly root: HTMLElement;
  update(plan: ChordPlanResult): void;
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

function fmtMeters(m: number): string {
  const clean = normZero(m);
  if (clean >= 1_000_000_000) return `${(clean / 1_000_000_000).toFixed(2)} Gm`;
  if (clean >= 1_000_000) return `${(clean / 1_000_000).toFixed(1)} Mm`;
  if (clean >= 1_000) return `${(clean / 1_000).toFixed(1)} km`;
  return `${clean.toFixed(0)} m`;
}

function fmtSpeed(mps: number): string {
  const clean = normZero(mps);
  if (clean >= 1_000) return `${(clean / 1_000).toFixed(1)} km/s`;
  return `${clean.toFixed(0)} m/s`;
}

function fmtDuration(sec: number): string {
  const clean = normZero(sec < 0 ? -sec : sec);
  const sign = sec < 0 ? '-' : '';
  if (clean >= 86_400) return `${sign}${(clean / 86_400).toFixed(1)} d`;
  if (clean >= 3600) return `${sign}${(clean / 3600).toFixed(1)} h`;
  if (clean >= 60) return `${sign}${(clean / 60).toFixed(1)} m`;
  return `${sign}${clean.toFixed(0)} s`;
}

export function createChordPlannerUi(opts: ChordPlannerUiOptions = {}): ChordPlannerUiHandle {
  const doc = opts.doc ?? globalThis.document;
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  let createdStyle = false;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = PLANNER_CSS;
    doc.head.appendChild(styleEl);
    createdStyle = true;
  }

  const root = el(doc, 'aside', 'aw-chord-planner');
  root.dataset.panel = 'chord-planner';
  root.setAttribute('aria-label', 'Ringworld Ballistic-Chord Planner');
  root.dataset.open = 'false';
  root.hidden = true;

  const head = el(doc, 'div', 'aw-cp-head');
  const title = el(doc, 'h2', 'aw-cp-title', 'Chord Planner');
  const badge = el(doc, 'span', 'aw-cp-badge', 'NOMINAL');
  badge.dataset.advisory = 'NOMINAL';
  const closeBtn = el(doc, 'button', 'aw-cp-btn', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Chord Planner (Alt+Shift+P)');
  closeBtn.addEventListener('click', () => opts.onRequestClose?.());
  head.append(title, badge, closeBtn);
  root.appendChild(head);

  const presetsRow = el(doc, 'div', 'aw-cp-presets');
  const presetBtns = new Map<ChordPresetId, HTMLButtonElement>();
  const presetDefs: Array<[ChordPresetId, string]> = [
    ['live', 'Live'],
    ['great', 'Great'],
    ['small', 'Small'],
    ['bishop', 'Bishop'],
  ];
  for (const [id, label] of presetDefs) {
    const btn = el(doc, 'button', 'aw-cp-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'live' ? 'true' : 'false');
    btn.addEventListener('click', () => opts.onSelectPreset?.(id));
    presetsRow.appendChild(btn);
    presetBtns.set(id, btn);
  }
  root.appendChild(presetsRow);

  const sliderRow = el(doc, 'div', 'aw-cp-slider-row');
  const arcLabel = el(doc, 'span', 'aw-cp-k', 'Arc 45°');
  const slider = el(doc, 'input', 'aw-cp-slider');
  slider.type = 'range';
  slider.min = String(MIN_ARC_DEG);
  slider.max = String(MAX_ARC_DEG);
  slider.step = '1';
  slider.value = '45';
  slider.setAttribute('aria-label', 'Chord arc angle in degrees');
  slider.addEventListener('input', () => {
    const parsed = Number.parseFloat(slider.value);
    if (Number.isFinite(parsed)) opts.onChangeArcDeg?.(parsed);
  });
  sliderRow.append(arcLabel, slider);
  root.appendChild(sliderRow);

  const body = el(doc, 'div', 'aw-cp-body');
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 112 112',
    width: '112',
    height: '112',
    class: 'aw-cp-svg',
    'aria-hidden': 'true',
  });
  const cx = 56;
  const cy = 56;
  const ringR = 44;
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
  const coronaZone = svgEl(doc, 'circle', {
    cx,
    cy,
    r: (ringR * 0.3).toFixed(1),
    fill: 'rgba(248,113,113,0.16)',
    stroke: 'rgba(248,113,113,0.65)',
    'stroke-width': 1,
  });
  const arcPath = svgEl(doc, 'path', {
    d: 'M 56 12 A 44 44 0 0 1 100 56',
    fill: 'none',
    stroke: '#64748b',
    'stroke-width': 2.5,
  });
  const chordLine = svgEl(doc, 'line', {
    x1: cx,
    y1: cy - ringR,
    x2: cx + ringR,
    y2: cy,
    stroke: '#38bdf8',
    'stroke-width': 2.5,
  });
  const sagittaLine = svgEl(doc, 'line', {
    x1: cx,
    y1: cy,
    x2: cx,
    y2: cy,
    stroke: '#fbbf24',
    'stroke-width': 1.25,
    'stroke-dasharray': '2 2',
  });
  const startDot = svgEl(doc, 'circle', { cx, cy: cy - ringR, r: 3, fill: '#22c55e' });
  const targetDot = svgEl(doc, 'circle', { cx: cx + ringR, cy, r: 3, fill: '#38bdf8' });
  svg.append(coronaZone, arcPath, sagittaLine, chordLine, startDot, targetDot);

  const stats = el(doc, 'div', 'aw-cp-stats');
  function statRow(label: string) {
    const row = el(doc, 'div', 'aw-cp-row');
    const k = el(doc, 'span', 'aw-cp-k', label);
    const v = el(doc, 'span', 'aw-cp-v', '—');
    row.append(k, v);
    stats.appendChild(row);
    return v;
  }
  const chordVal = statRow('Chord Dist');
  const rimVal = statRow('Rim Arc');
  const sagVal = statRow('Sagitta Drop');
  const dvVal = statRow('Launch ΔV');
  const effGVal = statRow('Min Eff-G');
  const savedFlyVal = statRow('vs Flycycle');
  const savedShipVal = statRow('vs Ship');
  const dropVal = statRow('Drop s');

  body.append(svg, stats);
  root.appendChild(body);

  const statusLine = el(doc, 'div', 'aw-cp-status', 'Alt+Shift+P toggles Chord Planner.');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  root.appendChild(statusLine);

  const onRootKeyDown = (e: KeyboardEvent) => {
    const isToggle = e.code === 'KeyP' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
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
  let lastAdvisory: ChordAdvisory = 'NOMINAL';
  let lastPresetId: ChordPresetId | null = null;

  function setVisible(next: boolean): void {
    visible = Boolean(next);
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
  }

  function update(plan: ChordPlanResult): void {
    for (const [id, btn] of presetBtns) {
      btn.setAttribute('aria-pressed', id === plan.presetId ? 'true' : 'false');
    }
    arcLabel.textContent = `Arc ${plan.arcDeg.toFixed(0)}°`;
    slider.value = String(Math.round(plan.arcDeg));

    badge.textContent =
      plan.advisory === 'CORONA_CAUTION'
        ? 'CORONA'
        : plan.advisory === 'RIM_RISK'
          ? 'RIMWALL'
          : 'NOMINAL';
    badge.dataset.advisory = plan.advisory;

    chordVal.textContent = fmtMeters(plan.chordDistM);
    rimVal.textContent = fmtMeters(plan.rimArcM);
    sagVal.textContent = fmtMeters(plan.sagittaDropM);
    dvVal.textContent = fmtSpeed(plan.launchDeltaVMps);
    effGVal.textContent = `${plan.minEffectiveG.toFixed(2)} g`;
    savedFlyVal.textContent = `-${fmtDuration(plan.savedVsFlycycleS)}`;
    savedShipVal.textContent = `-${fmtDuration(plan.savedVsShipS)}`;
    dropVal.textContent = fmtMeters(plan.targetAbsSM);

    // Update curved ring-arc + ballistic chord SVG
    const x0 = cx;
    const y0 = cy - ringR;
    const x1 = cx + ringR * dsin(plan.phiRad);
    const y1 = cy - ringR * dcos(plan.phiRad);
    const largeArc = plan.arcDeg > 180 ? 1 : 0;
    arcPath.setAttribute(
      'd',
      `M ${x0.toFixed(1)} ${y0.toFixed(1)} A ${ringR} ${ringR} 0 ${largeArc} 1 ${x1.toFixed(1)} ${y1.toFixed(1)}`,
    );
    chordLine.setAttribute('x1', x0.toFixed(1));
    chordLine.setAttribute('y1', y0.toFixed(1));
    chordLine.setAttribute('x2', x1.toFixed(1));
    chordLine.setAttribute('y2', y1.toFixed(1));
    chordLine.setAttribute('stroke', plan.coronaWarning ? '#f87171' : '#38bdf8');
    targetDot.setAttribute('cx', x1.toFixed(1));
    targetDot.setAttribute('cy', y1.toFixed(1));

    const midChordX = (x0 + x1) * 0.5;
    const midChordY = (y0 + y1) * 0.5;
    const halfPhi = plan.phiRad * 0.5;
    const midArcX = cx + ringR * dsin(halfPhi);
    const midArcY = cy - ringR * dcos(halfPhi);
    sagittaLine.setAttribute('x1', midArcX.toFixed(1));
    sagittaLine.setAttribute('y1', midArcY.toFixed(1));
    sagittaLine.setAttribute('x2', midChordX.toFixed(1));
    sagittaLine.setAttribute('y2', midChordY.toFixed(1));

    coronaZone.setAttribute(
      'fill',
      plan.coronaWarning ? 'rgba(248,113,113,0.34)' : 'rgba(248,113,113,0.1)',
    );

    if (plan.advisory !== lastAdvisory || plan.presetId !== lastPresetId) {
      lastAdvisory = plan.advisory;
      lastPresetId = plan.presetId;
      statusLine.textContent = plan.coronaWarning
        ? `${plan.presetLabel}: SOLAR CORONA CAUTION — closest pass ${fmtMeters(plan.minAxisDistM)}.`
        : plan.rimwallRisk
          ? `${plan.presetLabel}: near Rimwall (${fmtMeters(plan.rimwallDistM)} margin).`
          : `${plan.presetLabel}: chord ${fmtMeters(plan.chordDistM)}, saves ${fmtDuration(plan.savedVsShipS)} vs Ship.`;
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
