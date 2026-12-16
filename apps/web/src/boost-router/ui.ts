import {
  type BoostCraftClass,
  type BoostProfileId,
  type BoostRouterSample,
  type BoostThermalRegime,
  MAX_CHANNEL_PIPS,
  type PipChannel,
} from './model.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-boost-router-style';
const styleRefCounts = new WeakMap<Document, number>();

export const BOOST_ROUTER_CSS = `
.aw-boost-router {
  position: fixed;
  right: 16px;
  top: 210px;
  left: auto;
  bottom: auto;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(368px, calc(100dvw - 32px));
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;
  border-radius: 12px;
  padding: 12px 14px;
  background: rgba(9, 14, 24, 0.92);
  color: #e2ecf8;
  border: 1px solid rgba(251, 146, 60, 0.34);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-boost-router[data-open="true"],
.aw-boost-router:has([data-open="true"]),
.aw-boost-router:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-boost-router[hidden],
.aw-boost-router[data-open='false'] {
  display: none;
}
html.aw-clean .aw-boost-router,
body.aw-clean .aw-boost-router,
.aw-clean .aw-boost-router,
.aw-ui.aw-clean .aw-boost-router,
body:has(.aw-ui.aw-clean) .aw-boost-router {
  display: none;
}
.aw-br-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-br-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #fdba74;
}
.aw-br-regime {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid rgba(52, 211, 153, 0.52);
  background: rgba(6, 95, 70, 0.36);
  color: #a7f3d0;
}
.aw-br-regime[data-regime='HOT'] {
  border-color: rgba(251, 191, 36, 0.78);
  background: rgba(180, 83, 9, 0.38);
  color: #fde68a;
}
.aw-br-regime[data-regime='OVERHEAT_RISK'] {
  border-color: rgba(248, 113, 113, 0.85);
  background: rgba(153, 27, 27, 0.48);
  color: #fecaca;
}
.aw-br-crafts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 6px;
}
.aw-br-profiles {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  margin-bottom: 8px;
}
.aw-br-btn {
  appearance: none;
  border: 1px solid rgba(148, 163, 184, 0.35);
  background: rgba(15, 23, 42, 0.86);
  color: #e2e8f0;
  border-radius: 6px;
  padding: 3px 6px;
  font: inherit;
  font-size: 10px;
  cursor: pointer;
}
.aw-br-btn[aria-pressed='true'] {
  border-color: #fb923c;
  background: rgba(154, 52, 18, 0.45);
  color: #fff7ed;
  font-weight: 700;
}
.aw-br-btn:focus-visible {
  outline: 2px solid #fdba74;
  outline-offset: 2px;
}
.aw-br-pips {
  display: grid;
  gap: 5px;
  margin-bottom: 8px;
}
.aw-br-pip-row {
  display: grid;
  grid-template-columns: 62px 24px 1fr 24px 28px;
  align-items: center;
  gap: 5px;
  font-size: 11px;
}
.aw-br-pip-track {
  display: grid;
  grid-template-columns: repeat(8, 1fr);
  gap: 2px;
}
.aw-br-pip-seg {
  height: 8px;
  border-radius: 2px;
  background: rgba(148, 163, 184, 0.2);
}
.aw-br-pip-seg[data-on='true'] {
  background: #fb923c;
}
.aw-br-body {
  display: grid;
  grid-template-columns: 112px 1fr;
  gap: 10px;
  align-items: center;
}
.aw-br-svg {
  display: block;
  width: 112px;
  height: 76px;
  background: rgba(6, 10, 19, 0.82);
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 8px;
}
.aw-br-stats {
  display: grid;
  gap: 3px;
}
.aw-br-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-br-k {
  color: #94a3b8;
}
.aw-br-v {
  color: #f8fafc;
  font-weight: 600;
}
.aw-br-status {
  margin-top: 7px;
  font-size: 10px;
  color: #cbd5e1;
}
@media (max-width: 680px) {
  .aw-boost-router {
    left: 10px;
    right: 10px;
    top: auto;
    bottom: 10px;
    width: auto;
    max-width: calc(100dvw - 20px);
    max-height: calc(100dvh - 24px);
    padding: 10px 12px;
  }
  .aw-br-btn {
    min-height: 36px;
    min-width: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-boost-router,
  .aw-boost-router * {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-boost-router {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-br-btn {
    border-color: ButtonText;
    color: ButtonText;
    background: ButtonFace;
  }
  .aw-br-regime,
  .aw-br-svg {
    border-color: ButtonText;
    color: CanvasText;
    background: Canvas;
  }
  .aw-br-pip-seg[data-on='true'] {
    forced-color-adjust: none;
    background: Highlight;
  }
  .aw-br-btn[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
    outline: 2px solid Highlight;
  }
  .aw-br-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface BoostRouterUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onSelectCraftClass?: (craftClass: BoostCraftClass) => void;
  readonly onSelectProfile?: (profileId: Exclude<BoostProfileId, 'custom'>) => void;
  readonly onAdjustPip?: (channel: PipChannel, delta: 1 | -1) => void;
  readonly onRequestClose?: () => void;
}

export interface BoostRouterUiHandle {
  readonly root: HTMLElement;
  update(sample: BoostRouterSample): void;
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

export function createBoostRouterUi(opts: BoostRouterUiOptions = {}): BoostRouterUiHandle {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = BOOST_ROUTER_CSS;
    doc.head.appendChild(styleEl);
  }
  styleRefCounts.set(doc, (styleRefCounts.get(doc) ?? 0) + 1);
  let destroyed = false;

  const root = el(doc, 'aside', 'aw-boost-router');
  root.dataset.panel = 'boost-router';
  root.setAttribute('aria-label', 'Pulse-Boost Ship & Arcward Flycycle Power/Boost Pip Router');
  root.dataset.open = 'false';
  root.hidden = true;

  const head = el(doc, 'div', 'aw-br-head');
  const title = el(doc, 'h2', 'aw-br-title', 'Boost Router');
  const regimeBadge = el(doc, 'span', 'aw-br-regime', 'NOMINAL');
  regimeBadge.dataset.regime = 'NOMINAL';
  const closeBtn = el(doc, 'button', 'aw-br-btn', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Boost Router (Alt+Shift+J)');
  closeBtn.addEventListener('click', () => safeOpts.onRequestClose?.());
  head.append(title, regimeBadge, closeBtn);
  root.appendChild(head);

  const craftRow = el(doc, 'div', 'aw-br-crafts');
  const craftBtns = new Map<BoostCraftClass, HTMLButtonElement>();
  const craftDefs: Array<[BoostCraftClass, string]> = [
    ['flycycle', 'Flycycle'],
    ['shuttle', 'Shuttle'],
    ['skiff', 'Skiff'],
  ];
  for (const [id, label] of craftDefs) {
    const btn = el(doc, 'button', 'aw-br-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'flycycle' ? 'true' : 'false');
    btn.addEventListener('click', () => safeOpts.onSelectCraftClass?.(id));
    craftRow.appendChild(btn);
    craftBtns.set(id, btn);
  }
  root.appendChild(craftRow);

  const profileRow = el(doc, 'div', 'aw-br-profiles');
  const profileBtns = new Map<Exclude<BoostProfileId, 'custom'>, HTMLButtonElement>();
  const profileDefs: Array<[Exclude<BoostProfileId, 'custom'>, string]> = [
    ['balanced', 'Balanced'],
    ['pursuit', 'Pursuit'],
    ['eco-cruise', 'Eco'],
    ['thermal-dump', 'Dump'],
  ];
  for (const [id, label] of profileDefs) {
    const btn = el(doc, 'button', 'aw-br-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'balanced' ? 'true' : 'false');
    btn.addEventListener('click', () => safeOpts.onSelectProfile?.(id));
    profileRow.appendChild(btn);
    profileBtns.set(id, btn);
  }
  root.appendChild(profileRow);

  const pipsBox = el(doc, 'div', 'aw-br-pips');
  const pipDisplays = new Map<PipChannel, { segs: HTMLSpanElement[]; countEl: HTMLSpanElement }>();
  const channels: Array<[PipChannel, string]> = [
    ['thrust', 'THRUST'],
    ['boost', 'BOOST'],
    ['cooling', 'COOL'],
  ];
  for (const [ch, label] of channels) {
    const row = el(doc, 'div', 'aw-br-pip-row');
    const nameEl = el(doc, 'span', 'aw-br-k', label);
    const decBtn = el(doc, 'button', 'aw-br-btn', '-');
    decBtn.type = 'button';
    decBtn.setAttribute('aria-label', `Decrease ${label} pips`);
    decBtn.addEventListener('click', () => safeOpts.onAdjustPip?.(ch, -1));

    const track = el(doc, 'div', 'aw-br-pip-track');
    const segs: HTMLSpanElement[] = [];
    for (let i = 0; i < MAX_CHANNEL_PIPS; i += 1) {
      const seg = el(doc, 'span', 'aw-br-pip-seg');
      seg.dataset.on = i < 4 ? 'true' : 'false';
      track.appendChild(seg);
      segs.push(seg);
    }

    const incBtn = el(doc, 'button', 'aw-br-btn', '+');
    incBtn.type = 'button';
    incBtn.setAttribute('aria-label', `Increase ${label} pips`);
    incBtn.addEventListener('click', () => safeOpts.onAdjustPip?.(ch, 1));

    const countEl = el(doc, 'span', 'aw-br-v', '4/8');
    row.append(nameEl, decBtn, track, incBtn, countEl);
    pipsBox.appendChild(row);
    pipDisplays.set(ch, { segs, countEl });
  }
  root.appendChild(pipsBox);

  const body = el(doc, 'div', 'aw-br-body');
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 112 76',
    width: '112',
    height: '76',
    class: 'aw-br-svg',
    'aria-hidden': 'true',
  });
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: 8,
      y1: 20,
      x2: 104,
      y2: 20,
      stroke: 'rgba(248,113,113,0.45)',
      'stroke-dasharray': '3 2',
      'stroke-width': 1,
    }),
  );
  const thermalCurve = svgEl(doc, 'path', {
    d: 'M 8 68 Q 56 36 104 28',
    fill: 'none',
    stroke: '#fb923c',
    'stroke-width': 2.25,
  });
  const operatingDot = svgEl(doc, 'circle', {
    cx: 60,
    cy: 40,
    r: 3.5,
    fill: '#34d399',
  });
  svg.append(thermalCurve, operatingDot);

  const stats = el(doc, 'div', 'aw-br-stats');
  function statRow(label: string) {
    const row = el(doc, 'div', 'aw-br-row');
    const k = el(doc, 'span', 'aw-br-k', label);
    const v = el(doc, 'span', 'aw-br-v', '—');
    row.append(k, v);
    stats.appendChild(row);
    return v;
  }
  const machVal = statRow('Peak Mach');
  const burnVal = statRow('Burn / Chg');
  const marginVal = statRow('Thermal Mgn');
  const ispVal = statRow('Eff Isp');

  body.append(svg, stats);
  root.appendChild(body);

  const statusLine = el(doc, 'div', 'aw-br-status', 'Alt+Shift+J toggles Boost Router.');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  root.appendChild(statusLine);

  const onRootKeyDown = (e: KeyboardEvent) => {
    const isToggle = e.code === 'KeyJ' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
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
  let lastRegime: BoostThermalRegime | null = null;
  let lastProfile: BoostProfileId | null = null;

  function setVisible(next: boolean): void {
    visible = Boolean(next);
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
  }

  function update(sample: BoostRouterSample): void {
    for (const [id, btn] of craftBtns) {
      btn.setAttribute('aria-pressed', id === sample.craftClass ? 'true' : 'false');
    }
    for (const [id, btn] of profileBtns) {
      btn.setAttribute('aria-pressed', id === sample.profileId ? 'true' : 'false');
    }
    for (const ch of ['thrust', 'boost', 'cooling'] as const) {
      const disp = pipDisplays.get(ch);
      const val = sample.pips[ch];
      if (!disp) continue;
      disp.countEl.textContent = `${val}/8`;
      disp.segs.forEach((seg, idx) => {
        seg.dataset.on = idx < val ? 'true' : 'false';
      });
    }

    regimeBadge.textContent = sample.regime;
    regimeBadge.dataset.regime = sample.regime;

    machVal.textContent = `M ${sample.peakMach.toFixed(2)} (${sample.peakSpeedMps.toFixed(0)} m/s)`;
    burnVal.textContent = `${sample.boostBurnS.toFixed(1)}s / ${sample.rechargeRatePctPerS.toFixed(0)}%/s`;
    marginVal.textContent = `${sample.thermalCeilingPct.toFixed(0)}%`;
    ispVal.textContent = `${sample.effectiveIspS.toFixed(0)} s`;

    // Update SVG boost-thermal envelope curve & operating point
    const peakY = 68 - Math.max(8, Math.min(54, ((100 - sample.thermalCeilingPct) / 100) * 56));
    const midY = 68 - (68 - peakY) * 0.65;
    thermalCurve.setAttribute('d', `M 8 68 Q 56 ${midY.toFixed(1)} 104 ${peakY.toFixed(1)}`);
    thermalCurve.setAttribute('stroke', sample.regime === 'OVERHEAT_RISK' ? '#f87171' : '#fb923c');
    const dotX = 8 + (sample.pips.boost / MAX_CHANNEL_PIPS) * 96;
    const dotY = 68 - ((100 - sample.thermalCeilingPct) / 100) * 50;
    operatingDot.setAttribute('cx', dotX.toFixed(1));
    operatingDot.setAttribute('cy', dotY.toFixed(1));
    operatingDot.setAttribute(
      'fill',
      sample.regime === 'NOMINAL' ? '#34d399' : sample.regime === 'HOT' ? '#fbbf24' : '#ef4444',
    );

    if (sample.regime !== lastRegime || sample.profileId !== lastProfile) {
      lastRegime = sample.regime;
      lastProfile = sample.profileId;
      statusLine.textContent = `${sample.craftLabel} (${sample.profileId}): Mach ${sample.peakMach.toFixed(2)}, thermal margin ${sample.thermalCeilingPct.toFixed(0)}% (${sample.regime}).`;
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
