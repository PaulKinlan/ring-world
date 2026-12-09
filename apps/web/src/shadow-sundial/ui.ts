import { dcos, dsin } from '@arcward/detmath';
import { normZero, type SolarPhase, type SundialPresetId, type SundialSample } from './sundial.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-shadow-sundial-style';
const TWO_PI = 2 * Math.PI;

const SUNDIAL_CSS = `
.aw-shadow-sundial {
  position: fixed;
  right: 16px;
  top: 64px;
  left: auto;
  bottom: auto;
  z-index: 19;
  width: min(332px, calc(100vw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 12px 14px;
  background: rgba(11, 15, 25, 0.92);
  color: #f1f5f9;
  border: 1px solid rgba(251, 191, 36, 0.34);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.5);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-shadow-sundial[hidden],
.aw-shadow-sundial[data-open='false'] {
  display: none;
}
html.aw-clean .aw-shadow-sundial,
.aw-clean .aw-shadow-sundial,
body:has(.aw-ui.aw-clean) .aw-shadow-sundial {
  display: none;
}
.aw-sd-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-sd-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #fde68a;
}
.aw-sd-phase {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid rgba(250, 204, 21, 0.55);
  background: rgba(161, 98, 7, 0.35);
  color: #fef08a;
}
.aw-sd-phase[data-phase='UMBRA'] {
  border-color: rgba(129, 140, 248, 0.6);
  background: rgba(30, 27, 75, 0.65);
  color: #c7d2fe;
}
.aw-sd-phase[data-phase='DAWN'],
.aw-sd-phase[data-phase='DUSK'] {
  border-color: rgba(251, 146, 60, 0.72);
  background: rgba(154, 52, 18, 0.45);
  color: #fed7aa;
}
.aw-sd-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 8px;
}
.aw-sd-scrub-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 8px;
}
.aw-sd-btn {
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
.aw-sd-btn[aria-pressed='true'] {
  border-color: #fbbf24;
  background: rgba(161, 98, 7, 0.45);
  color: #fef9c3;
  font-weight: 700;
}
.aw-sd-btn:focus-visible {
  outline: 2px solid #fde68a;
  outline-offset: 2px;
}
.aw-sd-body {
  display: grid;
  grid-template-columns: 108px 1fr;
  gap: 10px;
  align-items: center;
}
.aw-sd-svg {
  display: block;
  width: 108px;
  height: 108px;
  background: rgba(6, 10, 19, 0.8);
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 50%;
}
.aw-sd-stats {
  display: grid;
  gap: 3px;
}
.aw-sd-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-sd-k {
  color: #94a3b8;
}
.aw-sd-v {
  color: #f8fafc;
  font-weight: 600;
}
.aw-sd-status {
  margin-top: 7px;
  font-size: 10px;
  color: #cbd5e1;
}
@media (prefers-reduced-motion: reduce) {
  .aw-shadow-sundial,
  .aw-shadow-sundial * {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-shadow-sundial {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-sd-btn,
  .aw-sd-phase,
  .aw-sd-svg {
    border-color: ButtonText;
    color: CanvasText;
    background: Canvas;
  }
  .aw-sd-btn[aria-pressed='true'],
  .aw-sd-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface ShadowSundialUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onSelectPreset?: (presetId: SundialPresetId) => void;
  readonly onScrubStep?: (deltaFraction: number | 'reset') => void;
  readonly onRequestClose?: () => void;
}

export interface ShadowSundialUiHandle {
  readonly root: HTMLElement;
  update(sample: SundialSample): void;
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

export function createShadowSundialUi(opts: ShadowSundialUiOptions = {}): ShadowSundialUiHandle {
  const doc = opts.doc ?? globalThis.document;
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  let createdStyle = false;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = SUNDIAL_CSS;
    doc.head.appendChild(styleEl);
    createdStyle = true;
  }

  const root = el(doc, 'aside', 'aw-shadow-sundial');
  root.dataset.panel = 'shadow-sundial';
  root.setAttribute('aria-label', 'Ringworld Shadow-Square Sundial');
  root.dataset.open = 'false';
  root.hidden = true;

  const head = el(doc, 'div', 'aw-sd-head');
  const title = el(doc, 'h2', 'aw-sd-title', 'Shadow Sundial');
  const phaseBadge = el(doc, 'span', 'aw-sd-phase', 'DAYLIGHT');
  phaseBadge.dataset.phase = 'DAYLIGHT';
  const closeBtn = el(doc, 'button', 'aw-sd-btn', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Shadow Sundial (Alt+Shift+U)');
  closeBtn.addEventListener('click', () => opts.onRequestClose?.());
  head.append(title, phaseBadge, closeBtn);
  root.appendChild(head);

  const presetsRow = el(doc, 'div', 'aw-sd-presets');
  const presetBtns = new Map<SundialPresetId, HTMLButtonElement>();
  const presetDefs: Array<[SundialPresetId, string]> = [
    ['live', 'Live'],
    ['great', 'Great'],
    ['small', 'Small'],
    ['bishop', 'Bishop'],
  ];
  for (const [id, label] of presetDefs) {
    const btn = el(doc, 'button', 'aw-sd-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'live' ? 'true' : 'false');
    btn.addEventListener('click', () => opts.onSelectPreset?.(id));
    presetsRow.appendChild(btn);
    presetBtns.set(id, btn);
  }
  root.appendChild(presetsRow);

  const scrubRow = el(doc, 'div', 'aw-sd-scrub-row');
  const stepBack = el(doc, 'button', 'aw-sd-btn', '-1/8 Day');
  stepBack.type = 'button';
  stepBack.addEventListener('click', () => opts.onScrubStep?.(-0.125));
  const stepReset = el(doc, 'button', 'aw-sd-btn', 'Sync Now');
  stepReset.type = 'button';
  stepReset.addEventListener('click', () => opts.onScrubStep?.('reset'));
  const stepFwd = el(doc, 'button', 'aw-sd-btn', '+1/8 Day');
  stepFwd.type = 'button';
  stepFwd.addEventListener('click', () => opts.onScrubStep?.(0.125));
  scrubRow.append(stepBack, stepReset, stepFwd);
  root.appendChild(scrubRow);

  const body = el(doc, 'div', 'aw-sd-body');
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 108 108',
    width: '108',
    height: '108',
    class: 'aw-sd-svg',
    'aria-hidden': 'true',
  });
  const cx = 54;
  const cy = 54;
  const outerR = 44;
  const innerR = 26;
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx,
      cy,
      r: outerR,
      fill: 'none',
      stroke: 'rgba(148,163,184,0.35)',
      'stroke-width': 2,
    }),
  );
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx,
      cy,
      r: innerR,
      fill: 'none',
      stroke: 'rgba(251,191,36,0.3)',
      'stroke-width': 1.5,
      'stroke-dasharray': '3 3',
    }),
  );
  svg.appendChild(svgEl(doc, 'circle', { cx, cy, r: 6, fill: '#fbbf24' }));
  const handLine = svgEl(doc, 'line', {
    x1: cx,
    y1: cy,
    x2: cx,
    y2: cy - outerR,
    stroke: '#fde68a',
    'stroke-width': 2,
  });
  const plateArc = svgEl(doc, 'line', {
    x1: cx - 7,
    y1: cy - innerR,
    x2: cx + 7,
    y2: cy - innerR,
    stroke: '#6366f1',
    'stroke-width': 4,
    'stroke-linecap': 'round',
  });
  const phaseDot = svgEl(doc, 'circle', { cx, cy: cy - outerR, r: 4, fill: '#facc15' });
  svg.append(handLine, plateArc, phaseDot);

  const stats = el(doc, 'div', 'aw-sd-stats');
  function statRow(label: string) {
    const row = el(doc, 'div', 'aw-sd-row');
    const k = el(doc, 'span', 'aw-sd-k', label);
    const v = el(doc, 'span', 'aw-sd-v', '—');
    row.append(k, v);
    stats.appendChild(row);
    return v;
  }
  const clockVal = statRow('Solar Time');
  const plateVal = statRow('Square / Sun');
  const nextVal = statRow('Next Shift');
  const irradVal = statRow('Irradiance');
  const archVal = statRow('Arch Lux');
  const dayLenVal = statRow('Day Cycle');

  body.append(svg, stats);
  root.appendChild(body);

  const statusLine = el(doc, 'div', 'aw-sd-status', 'Alt+Shift+U toggles Shadow Sundial.');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  root.appendChild(statusLine);

  const onRootKeyDown = (e: KeyboardEvent) => {
    const isToggle = e.code === 'KeyU' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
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
  let lastPhase: SolarPhase | null = null;
  let lastPresetId: SundialPresetId | null = null;

  function setVisible(next: boolean): void {
    visible = Boolean(next);
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
  }

  function update(sample: SundialSample): void {
    for (const [id, btn] of presetBtns) {
      btn.setAttribute('aria-pressed', id === sample.presetId ? 'true' : 'false');
    }
    phaseBadge.textContent = sample.phase;
    phaseBadge.dataset.phase = sample.phase;

    clockVal.textContent = sample.localClockLabel;
    plateVal.textContent =
      sample.plateIndex !== null
        ? `#${sample.plateIndex + 1}/${sample.plateCount} (${sample.transitAngleDeg.toFixed(1)}°)`
        : `${sample.lightKind} (${sample.transitAngleDeg.toFixed(1)}°)`;
    nextVal.textContent = `${sample.nextTransitionLabel} in ${fmtDuration(sample.nextTransitionS)}`;
    irradVal.textContent = `${sample.irradianceWm2.toFixed(0)} W/m²`;
    archVal.textContent = `${sample.archTwilightLux.toFixed(0)} lx`;
    dayLenVal.textContent = fmtDuration(sample.dayLengthS);

    // 0 = midnight at bottom (+Y), 0.5 = noon at top (-Y)
    const theta = (sample.dayFraction - 0.5) * TWO_PI;
    const dotX = cx + outerR * dsin(theta);
    const dotY = cy - outerR * dcos(theta);
    handLine.setAttribute('x2', dotX.toFixed(1));
    handLine.setAttribute('y2', dotY.toFixed(1));
    phaseDot.setAttribute('cx', dotX.toFixed(1));
    phaseDot.setAttribute('cy', dotY.toFixed(1));
    phaseDot.setAttribute(
      'fill',
      sample.phase === 'UMBRA' ? '#818cf8' : sample.phase === 'DAYLIGHT' ? '#facc15' : '#fb923c',
    );

    // Shadow-Square plate sits between star (center) and ground at midnight (theta ~ PI)
    const plateTheta = sample.dayFraction * TWO_PI + Math.PI;
    const px = cx + innerR * dsin(plateTheta);
    const py = cy - innerR * dcos(plateTheta);
    const tx = dcos(plateTheta) * 8;
    const ty = dsin(plateTheta) * 8;
    plateArc.setAttribute('x1', (px - tx).toFixed(1));
    plateArc.setAttribute('y1', (py - ty).toFixed(1));
    plateArc.setAttribute('x2', (px + tx).toFixed(1));
    plateArc.setAttribute('y2', (py + ty).toFixed(1));
    plateArc.setAttribute('opacity', sample.lightKind === 'squares' ? '1' : '0.25');

    if (sample.phase !== lastPhase || sample.presetId !== lastPresetId) {
      lastPhase = sample.phase;
      lastPresetId = sample.presetId;
      statusLine.textContent = `${sample.presetLabel}: ${sample.phase} (${sample.localClockLabel}), ${sample.nextTransitionLabel} in ${fmtDuration(sample.nextTransitionS)}.`;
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
