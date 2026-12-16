import {
  type HorizonRegime,
  normZero,
  type SpinHorizonPresetId,
  type SpinHorizonSample,
} from './telemetry.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-spin-horizon-style';
const styleRefCounts = new WeakMap<Document, number>();

export const SPIN_HORIZON_CSS = `
.aw-spin-horizon {
  position: fixed;
  top: auto;
  left: auto;
  right: 16px;
  bottom: 186px;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(352px, calc(100dvw - 32px));
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;
  border-radius: 12px;
  padding: 12px 14px;
  background: rgba(8, 13, 23, 0.92);
  color: #e2ecf8;
  border: 1px solid rgba(56, 189, 248, 0.34);
  box-shadow: 0 14px 34px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-spin-horizon[data-open="true"],
.aw-spin-horizon:has([data-open="true"]),
.aw-spin-horizon:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-spin-horizon[hidden],
.aw-spin-horizon[data-open='false'] {
  display: none;
}
html.aw-clean .aw-spin-horizon,
body.aw-clean .aw-spin-horizon,
.aw-clean .aw-spin-horizon,
.aw-ui.aw-clean .aw-spin-horizon,
body:has(.aw-ui.aw-clean) .aw-spin-horizon {
  display: none;
}
.aw-sh-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-sh-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #7dd3fc;
}
.aw-sh-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid rgba(52, 211, 153, 0.55);
  background: rgba(6, 95, 70, 0.36);
  color: #a7f3d0;
}
.aw-sh-badge[data-regime='CAUTION'] {
  border-color: rgba(251, 191, 36, 0.78);
  background: rgba(180, 83, 9, 0.38);
  color: #fde68a;
}
.aw-sh-badge[data-regime='STALL_WARN'] {
  border-color: rgba(248, 113, 113, 0.85);
  background: rgba(153, 27, 27, 0.48);
  color: #fecaca;
}
.aw-sh-presets {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 8px;
}
.aw-sh-btn {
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
.aw-sh-btn[aria-pressed='true'] {
  border-color: #38bdf8;
  background: rgba(14, 116, 144, 0.48);
  color: #f0f9ff;
  font-weight: 700;
}
.aw-sh-btn:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
.aw-sh-body {
  display: grid;
  grid-template-columns: 112px 1fr;
  gap: 10px;
  align-items: center;
}
.aw-sh-svg {
  display: block;
  width: 112px;
  height: 112px;
  background: rgba(5, 10, 19, 0.85);
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 50%;
}
.aw-sh-stats {
  display: grid;
  gap: 3px;
}
.aw-sh-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-sh-k {
  color: #94a3b8;
}
.aw-sh-v {
  color: #f8fafc;
  font-weight: 600;
}
.aw-sh-status {
  margin-top: 7px;
  font-size: 10px;
  color: #cbd5e1;
}
@media (max-width: 680px) {
  .aw-spin-horizon {
    left: 10px;
    right: 10px;
    bottom: 10px;
    width: auto;
    max-width: calc(100dvw - 20px);
    max-height: calc(100dvh - 24px);
    padding: 10px 12px;
  }
  .aw-sh-btn {
    min-height: 36px;
    min-width: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-spin-horizon,
  .aw-spin-horizon * {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-spin-horizon {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-sh-btn {
    border-color: ButtonText;
    color: ButtonText;
    background: ButtonFace;
  }
  .aw-sh-badge,
  .aw-sh-svg {
    border-color: ButtonText;
    color: CanvasText;
    background: Canvas;
  }
  .aw-sh-btn[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
    outline: 2px solid Highlight;
  }
  .aw-sh-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface SpinHorizonUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onSelectPreset?: (presetId: SpinHorizonPresetId) => void;
  readonly onRequestClose?: () => void;
}

export interface SpinHorizonUiHandle {
  readonly root: HTMLElement;
  update(sample: SpinHorizonSample): void;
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

export function createSpinHorizonUi(opts: SpinHorizonUiOptions = {}): SpinHorizonUiHandle {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = SPIN_HORIZON_CSS;
    doc.head.appendChild(styleEl);
  }
  styleRefCounts.set(doc, (styleRefCounts.get(doc) ?? 0) + 1);
  let destroyed = false;

  const root = el(doc, 'aside', 'aw-spin-horizon');
  root.setAttribute('aria-label', 'Flycycle & Ship Artificial Horizon + Coriolis HUD');
  root.dataset.panel = 'spin-horizon';
  root.dataset.open = 'false';
  root.hidden = true;

  const head = el(doc, 'div', 'aw-sh-head');
  const title = el(doc, 'h2', 'aw-sh-title', 'Spin Horizon');
  const regimeBadge = el(doc, 'span', 'aw-sh-badge', 'NOMINAL');
  regimeBadge.dataset.regime = 'NOMINAL';
  const closeBtn = el(doc, 'button', 'aw-sh-btn', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Spin Horizon (Alt+Shift+H)');
  closeBtn.addEventListener('click', () => safeOpts.onRequestClose?.());
  head.append(title, regimeBadge, closeBtn);
  root.appendChild(head);

  const presetsRow = el(doc, 'div', 'aw-sh-presets');
  const presetBtns = new Map<SpinHorizonPresetId, HTMLButtonElement>();
  const presetDefs: Array<[SpinHorizonPresetId, string]> = [
    ['live', 'Live'],
    ['great', 'Great'],
    ['small', 'Small'],
    ['bishop', 'Bishop'],
  ];
  for (const [id, label] of presetDefs) {
    const btn = el(doc, 'button', 'aw-sh-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'live' ? 'true' : 'false');
    btn.addEventListener('click', () => safeOpts.onSelectPreset?.(id));
    presetsRow.appendChild(btn);
    presetBtns.set(id, btn);
  }
  root.appendChild(presetsRow);

  const body = el(doc, 'div', 'aw-sh-body');
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 112 112',
    width: '112',
    height: '112',
    class: 'aw-sh-svg',
    'aria-hidden': 'true',
  });
  const clipId = 'aw-sh-dial-clip';
  const defs = svgEl(doc, 'defs', {});
  const clip = svgEl(doc, 'clipPath', { id: clipId });
  clip.appendChild(svgEl(doc, 'circle', { cx: 56, cy: 56, r: 46 }));
  defs.appendChild(clip);
  svg.appendChild(defs);

  // Attitude gimbal group transformed with pitch translateY + roll rotate
  const attitudeGroup = svgEl(doc, 'g', {
    'clip-path': `url(#${clipId})`,
  });
  const horizonGroup = svgEl(doc, 'g', {
    transform: 'translate(56, 56)',
  });
  horizonGroup.appendChild(
    svgEl(doc, 'rect', { x: -70, y: -70, width: 140, height: 70, fill: '#0c4a6e' }),
  );
  horizonGroup.appendChild(
    svgEl(doc, 'rect', { x: -70, y: 0, width: 140, height: 70, fill: '#451a03' }),
  );
  horizonGroup.appendChild(
    svgEl(doc, 'line', { x1: -70, y1: 0, x2: 70, y2: 0, stroke: '#f8fafc', 'stroke-width': 2 }),
  );
  horizonGroup.appendChild(
    svgEl(doc, 'line', { x1: -20, y1: -14, x2: 20, y2: -14, stroke: '#bae6fd', 'stroke-width': 1 }),
  );
  horizonGroup.appendChild(
    svgEl(doc, 'line', { x1: -20, y1: 14, x2: 20, y2: 14, stroke: '#fed7aa', 'stroke-width': 1 }),
  );
  attitudeGroup.appendChild(horizonGroup);

  // Fixed boresight gull-wing + vertical G-meter bar + spin vector pill
  const aircraftSymbol = svgEl(doc, 'path', {
    d: 'M 36 56 L 48 56 L 56 62 L 64 56 L 76 56',
    fill: 'none',
    stroke: '#facc15',
    'stroke-width': 2.5,
  });
  const gMeterBg = svgEl(doc, 'rect', {
    x: 98,
    y: 22,
    width: 6,
    height: 68,
    fill: 'rgba(148,163,184,0.22)',
  });
  const gMeterFill = svgEl(doc, 'rect', {
    x: 98,
    y: 66,
    width: 6,
    height: 24,
    fill: '#34d399',
  });
  const dirBar = svgEl(doc, 'circle', {
    cx: 56,
    cy: 12,
    r: 3.5,
    fill: '#38bdf8',
  });
  svg.append(attitudeGroup, aircraftSymbol, gMeterBg, gMeterFill, dirBar);

  const stats = el(doc, 'div', 'aw-sh-stats');
  function statRow(label: string) {
    const row = el(doc, 'div', 'aw-sh-row');
    const k = el(doc, 'span', 'aw-sh-k', label);
    const v = el(doc, 'span', 'aw-sh-v', '—');
    row.append(k, v);
    stats.appendChild(row);
    return v;
  }
  const pitchRollVal = statRow('Pitch / Bank');
  const effGVal = statRow('Eff / Boost');
  const coriolisVal = statRow('Coriolis Bank');
  const spinVsAntiVal = statRow('Spin / Anti');
  const dynPressVal = statRow('Dyn Press q');
  const stallVal = statRow('Stall Margin');

  body.append(svg, stats);
  root.appendChild(body);

  const statusLine = el(doc, 'div', 'aw-sh-status', 'Alt+Shift+H toggles Spin Horizon.');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  root.appendChild(statusLine);

  const onRootKeyDown = (e: KeyboardEvent) => {
    const isToggle = e.code === 'KeyH' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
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

  const mountTarget = safeOpts.container ?? doc.body ?? doc.documentElement;
  mountTarget?.appendChild(root);

  let visible = false;
  let lastRegime: HorizonRegime | null = null;
  let lastPresetId: SpinHorizonPresetId | null = null;

  function setVisible(next: boolean): void {
    visible = Boolean(next);
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
  }

  function update(sample: SpinHorizonSample): void {
    for (const [id, btn] of presetBtns) {
      btn.setAttribute('aria-pressed', id === sample.presetId ? 'true' : 'false');
    }
    regimeBadge.textContent = sample.regime;
    regimeBadge.dataset.regime = sample.regime;

    pitchRollVal.textContent = `${normZero(sample.pitchDeg).toFixed(1)}° / ${normZero(sample.rollDeg).toFixed(1)}°`;
    effGVal.textContent = `${sample.effectiveG.toFixed(2)}g / ${sample.boostGLoad.toFixed(2)}g`;
    coriolisVal.textContent = `${normZero(sample.coriolisBankDeg).toFixed(2)}°`;
    spinVsAntiVal.textContent = `${sample.spinwardG.toFixed(3)} / ${sample.antiSpinwardG.toFixed(3)}`;
    dynPressVal.textContent =
      Math.round(sample.dynPressurePa) >= 1000
        ? `${(sample.dynPressurePa / 1000).toFixed(1)} kPa`
        : `${normZero(Math.round(sample.dynPressurePa))} Pa`;
    const marginRounded = normZero(Math.round(sample.stallMarginPct));
    stallVal.textContent = `${marginRounded >= 0 ? '+' : ''}${marginRounded}% (${sample.direction})`;

    // Update artificial horizon transform + G-meter bar + spinward indicator
    const pitchPx = Math.max(-28, Math.min(28, sample.pitchDeg * 0.7));
    const rollDeg = Math.max(-60, Math.min(60, sample.rollDeg));
    horizonGroup.setAttribute(
      'transform',
      `translate(56, ${(56 + pitchPx).toFixed(1)}) rotate(${rollDeg.toFixed(1)})`,
    );

    const gNorm = Math.max(0, Math.min(1, sample.boostGLoad / 4));
    const gH = Math.max(2, gNorm * 68);
    gMeterFill.setAttribute('y', (90 - gH).toFixed(1));
    gMeterFill.setAttribute('height', gH.toFixed(1));
    gMeterFill.setAttribute('fill', sample.boostGLoad > 2.8 ? '#f87171' : '#34d399');

    dirBar.setAttribute(
      'fill',
      sample.direction === 'SPINWARD'
        ? '#22c55e'
        : sample.direction === 'ANTISPINWARD'
          ? '#f97316'
          : '#38bdf8',
    );

    if (sample.regime !== lastRegime || sample.presetId !== lastPresetId) {
      lastRegime = sample.regime;
      lastPresetId = sample.presetId;
      statusLine.textContent =
        sample.regime === 'STALL_WARN'
          ? `${sample.presetLabel}: STALL WARNING — speed below ${sample.stallSpeedMps.toFixed(0)} m/s.`
          : `${sample.presetLabel}: ${sample.regime}, ${sample.effectiveG.toFixed(2)} g ${sample.direction}.`;
    }
  }

  function setStatus(message: string): void {
    statusLine.textContent = message;
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    root.removeEventListener('keydown', onRootKeyDown);
    root.remove();
    const remaining = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
    if (remaining === 0) {
      styleRefCounts.delete(doc);
      styleEl?.remove();
    } else {
      styleRefCounts.set(doc, remaining);
    }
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
