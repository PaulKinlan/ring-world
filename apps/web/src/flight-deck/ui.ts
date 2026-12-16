import { clamp, floorMod } from '@arcward/detmath';
import {
  type FlightDeckProfile,
  type FlightDeckTelemetry,
  formatCompassCardinal,
  formatSigned,
  normZero,
} from './telemetry.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-flight-deck-style';

export const FLIGHT_DECK_CSS = `
.aw-flight-deck {
  position: fixed;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  width: min(368px, calc(100dvw - 32px));
  max-height: calc(100dvh - 108px);
  overflow-y: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(10, 15, 24, 0.88);
  color: #e8f1fb;
  border: 1px solid rgba(148, 197, 255, 0.28);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  font: 12px/1.35 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-flight-deck[data-open="true"],
.aw-flight-deck:has([data-open="true"]),
.aw-flight-deck:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-flight-deck {
  bottom: 64px;
  max-height: calc(100dvh - 160px);
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-flight-deck,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-flight-deck {
  bottom: 116px;
  max-height: calc(100dvh - 212px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-flight-deck,
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-flight-deck {
  bottom: 152px;
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-toast.aw-show):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-flight-deck {
  bottom: 188px;
  max-height: calc(100dvh - 284px);
}
@media (min-width: 720px) and (max-width: 1120px) {
  .aw-flight-deck {
    width: min(368px, max(240px, calc(100vw - 676px)));
  }
}
.aw-flight-deck[data-open='false'],
.aw-flight-deck[hidden] {
  display: none;
}
html.aw-clean .aw-flight-deck,
body.aw-clean .aw-flight-deck,
.aw-ui.aw-clean .aw-flight-deck,
.aw-clean .aw-flight-deck,
body:has(.aw-ui.aw-clean) .aw-flight-deck {
  display: none;
}
.aw-fd-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-fd-title {
  margin: 0;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #bfe0ff;
}
.aw-fd-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  border: 1px solid rgba(125, 211, 252, 0.4);
  background: rgba(14, 116, 144, 0.28);
  color: #bae6fd;
}
.aw-fd-badge[data-status='boost'] {
  border-color: rgba(56, 189, 248, 0.75);
  background: rgba(2, 132, 199, 0.35);
  color: #e0f2fe;
}
.aw-fd-badge[data-status='stall'],
.aw-fd-badge[data-status='overspeed'] {
  border-color: rgba(251, 191, 36, 0.8);
  background: rgba(180, 83, 9, 0.42);
  color: #fef3c7;
}
.aw-fd-badge[data-status='vacuum'] {
  border-color: rgba(192, 132, 252, 0.7);
  background: rgba(88, 28, 135, 0.35);
  color: #f3e8ff;
}
.aw-fd-badge[data-status='microgravity'] {
  border-color: rgba(129, 140, 248, 0.8);
  background: rgba(49, 46, 129, 0.48);
  color: #e0e7ff;
}
.aw-fd-close {
  appearance: none;
  border: 1px solid rgba(148, 197, 255, 0.3);
  background: rgba(24, 34, 52, 0.85);
  color: #e8f1fb;
  border-radius: 6px;
  min-width: 28px;
  min-height: 28px;
  padding: 2px 8px;
  cursor: pointer;
  font: inherit;
  font-weight: 700;
}
.aw-fd-close:hover {
  background: rgba(38, 54, 82, 0.95);
}
.aw-fd-adi {
  display: block;
  width: 100%;
  max-width: 220px;
  height: auto;
  border-radius: 8px;
  border: 1px solid rgba(148, 197, 255, 0.24);
  background: #08101c;
  margin: 0 auto 6px;
}
.aw-fd-profiles {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 6px;
  margin-bottom: 6px;
}
.aw-fd-profile-btn {
  appearance: none;
  border: 1px solid rgba(148, 197, 255, 0.26);
  background: rgba(18, 27, 43, 0.85);
  color: #cbd5e1;
  border-radius: 6px;
  min-height: 28px;
  padding: 4px 6px;
  cursor: pointer;
  font: inherit;
  font-size: 11px;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.aw-fd-profile-btn[aria-pressed='true'] {
  background: rgba(14, 116, 144, 0.5);
  border-color: #7dd3fc;
  color: #f8fafc;
  font-weight: 700;
}
.aw-fd-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
  margin-bottom: 6px;
}
.aw-fd-card {
  border: 1px solid rgba(148, 197, 255, 0.16);
  background: rgba(15, 23, 38, 0.72);
  border-radius: 8px;
  padding: 6px 8px;
}
.aw-fd-label {
  display: block;
  font-size: 10px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #93c5fd;
  margin-bottom: 2px;
}
.aw-fd-value {
  display: block;
  font-size: 14px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-fd-sub {
  display: block;
  font-size: 11px;
  color: #cbd5e1;
}
.aw-fd-boost-wrap {
  border: 1px solid rgba(148, 197, 255, 0.18);
  background: rgba(15, 23, 38, 0.72);
  border-radius: 8px;
  padding: 6px 8px;
  margin-bottom: 8px;
}
.aw-fd-boost-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 4px;
  font-size: 11px;
}
.aw-fd-boost-bar {
  width: 100%;
  height: 8px;
  border-radius: 999px;
  background: rgba(30, 41, 59, 0.9);
  overflow: hidden;
}
.aw-fd-boost-fill {
  height: 100%;
  width: 100%;
  border-radius: 999px;
  background: linear-gradient(90deg, #0284c7, #38bdf8);
  transition: width 90ms linear;
}
.aw-fd-status {
  margin: 0;
  min-height: 16px;
  font-size: 11px;
  color: #bae6fd;
  overflow-wrap: anywhere;
}
.aw-flight-deck button:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
@media (max-width: 600px) {
  .aw-fd-close,
  .aw-fd-profile-btn {
    min-height: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-fd-profile-btn,
  .aw-fd-boost-fill {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-flight-deck, .aw-fd-card, .aw-fd-boost-wrap, .aw-fd-adi, .aw-fd-badge {
    background: Canvas; color: CanvasText; border-color: CanvasText; forced-color-adjust: auto;
  }
  .aw-fd-close, .aw-fd-close:hover, .aw-fd-profile-btn {
    background: ButtonFace; color: ButtonText; border-color: ButtonText; forced-color-adjust: auto;
  }
  .aw-fd-close:hover {
    border-color: Highlight;
  }
  .aw-fd-profile-btn[aria-pressed='true'] {
    background: Highlight; color: HighlightText; border-color: Highlight; outline: 2px solid Highlight;
  }
  .aw-fd-boost-fill {
    background: Highlight;
  }
  .aw-flight-deck button:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface OutpostFlightDeckUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onSelectProfile?: (profile: FlightDeckProfile) => void;
  readonly onRequestClose?: () => void;
}

export interface FlightDeckUiHandle {
  readonly root: HTMLElement;
  update(telemetry: FlightDeckTelemetry): void;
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

interface HeadingTickNode {
  readonly line: SVGElement;
  readonly label: SVGElement;
}

const styleRefCounts = new WeakMap<Document, number>();

function acquireFlightDeckStyle(doc: Document): () => void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (prev === 0 && !doc.getElementById(STYLE_ID) && doc.head) {
    const styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = FLIGHT_DECK_CSS;
    doc.head.appendChild(styleEl);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const next = (styleRefCounts.get(doc) ?? 1) - 1;
    if (next <= 0) {
      styleRefCounts.delete(doc);
      try {
        doc.getElementById(STYLE_ID)?.remove();
      } catch {
        // Ignore teardown removal failures.
      }
    } else {
      styleRefCounts.set(doc, next);
    }
  };
}

export function createFlightDeckUi(opts: OutpostFlightDeckUiOptions = {}): FlightDeckUiHandle {
  const doc = opts.doc ?? globalThis.document;
  const releaseStyle = acquireFlightDeckStyle(doc);

  const root = el(doc, 'aside', 'aw-flight-deck');
  root.setAttribute('data-panel', 'flight-deck');
  root.setAttribute('aria-label', 'Ringworld Flight Telemetry Deck');
  root.dataset.open = 'false';
  root.hidden = true;

  // Header
  const header = el(doc, 'div', 'aw-fd-header');
  const title = el(doc, 'h2', 'aw-fd-title', 'Flight Telemetry Deck');
  const badge = el(doc, 'span', 'aw-fd-badge', 'NOMINAL');
  badge.dataset.status = 'nominal';
  const closeBtn = el(doc, 'button', 'aw-fd-close', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Flight Telemetry Deck (Alt+Shift+F)');
  closeBtn.addEventListener('click', () => {
    opts.onRequestClose?.();
  });
  header.append(title, badge, closeBtn);
  root.appendChild(header);

  // SVG Artificial Horizon / Pitch Ladder / Heading Tape
  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 220 120',
    width: '220',
    height: '120',
    class: 'aw-fd-adi',
    'aria-hidden': 'true',
  });

  const defs = svgEl(doc, 'defs', {});
  const clip = svgEl(doc, 'clipPath', { id: 'aw-fd-adi-clip' });
  clip.appendChild(svgEl(doc, 'rect', { x: 8, y: 24, width: 204, height: 90, rx: 6 }));
  defs.appendChild(clip);
  svg.appendChild(defs);

  // Heading tape at y = 0..22
  svg.appendChild(svgEl(doc, 'rect', { x: 0, y: 0, width: 220, height: 22, fill: '#0b1424' }));
  const headingTapeGroup = svgEl(doc, 'g', {});
  const headingTicks: HeadingTickNode[] = [];
  for (let i = 0; i < 8; i++) {
    const line = svgEl(doc, 'line', {
      x1: 0,
      y1: 15,
      x2: 0,
      y2: 21,
      stroke: '#93c5fd',
      'stroke-width': '1',
    });
    const label = svgEl(doc, 'text', {
      x: 0,
      y: 12,
      'text-anchor': 'middle',
      fill: '#dbeafe',
      'font-size': '8',
      'font-family': 'ui-monospace, monospace',
    });
    headingTapeGroup.append(line, label);
    headingTicks.push({ line, label });
  }
  svg.appendChild(headingTapeGroup);
  svg.appendChild(
    svgEl(doc, 'polygon', {
      points: '106,22 114,22 110,17',
      fill: '#38bdf8',
    }),
  );

  // Artificial Horizon + Pitch Ladder clipped inside viewport
  const adiClipped = svgEl(doc, 'g', { 'clip-path': 'url(#aw-fd-adi-clip)' });
  const horizonGroup = svgEl(doc, 'g', { transform: 'translate(0 0)' });
  horizonGroup.appendChild(
    svgEl(doc, 'rect', { x: -120, y: -160, width: 460, height: 229, fill: '#123a63' }),
  );
  horizonGroup.appendChild(
    svgEl(doc, 'rect', { x: -120, y: 69, width: 460, height: 220, fill: '#3d2817' }),
  );
  horizonGroup.appendChild(
    svgEl(doc, 'line', {
      x1: -120,
      y1: 69,
      x2: 340,
      y2: 69,
      stroke: '#e2e8f0',
      'stroke-width': '1.5',
    }),
  );
  const pitchDegrees = [-20, -10, 10, 20] as const;
  for (const deg of pitchDegrees) {
    const py = 69 - deg * 1.4;
    const halfW = deg % 20 === 0 ? 28 : 18;
    horizonGroup.appendChild(
      svgEl(doc, 'line', {
        x1: 110 - halfW,
        y1: py,
        x2: 110 + halfW,
        y2: py,
        stroke: '#bae6fd',
        'stroke-width': '1',
        'stroke-dasharray': deg < 0 ? '3 2' : 'none',
      }),
    );
    const lbl = svgEl(doc, 'text', {
      x: 110 + halfW + 4,
      y: py + 3,
      fill: '#bae6fd',
      'font-size': '7',
      'font-family': 'ui-monospace, monospace',
    });
    lbl.textContent = String(deg > 0 ? `+${deg}` : deg);
    horizonGroup.appendChild(lbl);
  }
  adiClipped.appendChild(horizonGroup);
  svg.appendChild(adiClipped);

  // Fixed boresight reticle
  svg.appendChild(
    svgEl(doc, 'polyline', {
      points: '88,69 102,69 110,75 118,69 132,69',
      fill: 'none',
      stroke: '#fbbf24',
      'stroke-width': '2',
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    }),
  );
  svg.appendChild(svgEl(doc, 'circle', { cx: 110, cy: 69, r: 2, fill: '#fbbf24' }));
  root.appendChild(svg);

  // Profile selector
  const profileRow = el(doc, 'div', 'aw-fd-profiles');
  profileRow.setAttribute('role', 'group');
  profileRow.setAttribute('aria-label', 'Flight Envelope Profile');
  const profiles: ReadonlyArray<readonly [FlightDeckProfile, string]> = [
    ['walk', 'Walk / Suit'],
    ['flycycle', 'Flycycle'],
    ['ship', 'Ship'],
  ];
  const profileBtns = new Map<FlightDeckProfile, HTMLButtonElement>();
  for (const [id, label] of profiles) {
    const btn = el(doc, 'button', 'aw-fd-profile-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'flycycle' ? 'true' : 'false');
    btn.addEventListener('click', () => {
      opts.onSelectProfile?.(id);
    });
    profileRow.appendChild(btn);
    profileBtns.set(id, btn);
  }
  root.appendChild(profileRow);

  // Instrument grid
  const grid = el(doc, 'div', 'aw-fd-grid');
  function makeCard(heading: string) {
    const card = el(doc, 'div', 'aw-fd-card');
    const lbl = el(doc, 'span', 'aw-fd-label', heading);
    const val = el(doc, 'span', 'aw-fd-value', '--');
    const sub = el(doc, 'span', 'aw-fd-sub', '--');
    card.append(lbl, val, sub);
    grid.appendChild(card);
    return { val, sub };
  }

  const speedCard = makeCard('IAS / Mach');
  const altCard = makeCard('ALT AGL / VSI');
  const hdgCard = makeCard('HDG / ATT');
  const ringCard = makeCard('Ring Δg / 2ω·dv');
  root.appendChild(grid);

  // Boost meter
  const boostWrap = el(doc, 'div', 'aw-fd-boost-wrap');
  const boostHead = el(doc, 'div', 'aw-fd-boost-head');
  const boostLabel = el(doc, 'span', undefined, 'BOOST CAPACITOR');
  const boostPctText = el(doc, 'span', undefined, '100%');
  boostHead.append(boostLabel, boostPctText);
  const boostBar = el(doc, 'div', 'aw-fd-boost-bar');
  boostBar.setAttribute('role', 'progressbar');
  boostBar.setAttribute('aria-label', 'Boost pulse charge');
  boostBar.setAttribute('aria-valuemin', '0');
  boostBar.setAttribute('aria-valuemax', '100');
  boostBar.setAttribute('aria-valuenow', '100');
  const boostFill = el(doc, 'div', 'aw-fd-boost-fill');
  boostBar.appendChild(boostFill);
  boostWrap.append(boostHead, boostBar);
  root.appendChild(boostWrap);

  // Discrete polite status line
  const statusLine = el(doc, 'p', 'aw-fd-status');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  statusLine.setAttribute('aria-atomic', 'true');
  root.appendChild(statusLine);

  // Prevent WASD/Space/Enter inside deck controls from leaking to sim; pass Escape, Alt+Shift+F, plain H
  const onRootKeyDown = (e: KeyboardEvent) => {
    if (e.code === 'Escape') return;
    if (e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyF') return;
    if (!e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.code === 'KeyH') return;
    e.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  const parent = opts.container ?? doc.body ?? doc.documentElement;
  parent?.appendChild(root);

  let destroyed = false;
  let lastStatusText = '';
  let lastBadgeKey = '';

  function setStatus(message: string): void {
    if (destroyed || message === lastStatusText) return;
    lastStatusText = message;
    statusLine.textContent = message;
  }

  function updateHeadingTape(headingDeg: number): void {
    const centerDeg = floorMod(headingDeg, 360);
    const pxPerDeg = 2.1;
    const baseTick = Math.floor(centerDeg / 45) * 45;
    for (let i = 0; i < headingTicks.length; i++) {
      const tick = headingTicks[i];
      if (!tick) continue;
      const tickDeg = baseTick + (i - 3) * 45;
      const diff = floorMod(tickDeg - centerDeg + 180, 360) - 180;
      const x = 110 + diff * pxPerDeg;
      const inView = x >= 8 && x <= 212;
      tick.line.setAttribute('x1', x.toFixed(1));
      tick.line.setAttribute('x2', x.toFixed(1));
      tick.line.setAttribute('opacity', inView ? '1' : '0');
      tick.label.setAttribute('x', x.toFixed(1));
      tick.label.setAttribute('opacity', inView ? '1' : '0');
      tick.label.textContent = formatCompassCardinal(tickDeg);
    }
  }

  function update(t: FlightDeckTelemetry): void {
    if (destroyed) return;
    const badgeKey = `${t.status}:${t.statusLabel}`;
    if (badgeKey !== lastBadgeKey) {
      lastBadgeKey = badgeKey;
      badge.dataset.status = t.status;
      badge.textContent = t.statusLabel;
    }
    for (const [id, btn] of profileBtns) {
      btn.setAttribute('aria-pressed', id === t.profile ? 'true' : 'false');
    }

    const pitchOffsetPx = clamp(t.pitchDeg, -38, 38) * 1.4;
    const bankDeg = clamp(t.bankDeg, -45, 45);
    horizonGroup.setAttribute(
      'transform',
      `rotate(${(-normZero(bankDeg)).toFixed(1)} 110 69) translate(0 ${normZero(pitchOffsetPx).toFixed(1)})`,
    );
    updateHeadingTape(t.headingDeg);

    const machStr = t.mach === null ? 'VAC' : `M ${t.mach.toFixed(2)}`;
    speedCard.val.textContent = `${t.speedMps.toFixed(1)} m/s`;
    speedCard.sub.textContent = `${t.speedKph.toFixed(0)} km/h · ${machStr}`;

    altCard.val.textContent = `${t.altAglM.toFixed(0)} m AGL`;
    altCard.sub.textContent = `${t.altMslM.toFixed(0)} m MSL · VSI ${formatSigned(t.verticalVelMps, 1)} m/s`;

    const hdgStr = `${Math.round(floorMod(t.headingDeg, 360)).toString().padStart(3, '0')}° ${formatCompassCardinal(t.headingDeg)}`;
    hdgCard.val.textContent = hdgStr;
    hdgCard.sub.textContent = `P ${formatSigned(t.pitchDeg, 1)}° · R ${formatSigned(t.bankDeg, 1)}°`;

    ringCard.val.textContent = `${t.effectiveG.toFixed(3)} g`;
    ringCard.sub.textContent =
      t.isCylinder && t.cylinderAxisRadiusM !== null
        ? `AXIS r ${t.cylinderAxisRadiusM.toFixed(0)} m · 2ωv ${t.coriolisTotalMps2.toFixed(3)} m/s²`
        : `Δg ${formatSigned(t.deltaCentrifugalG, 4)} · 2ωv ${t.coriolisTotalMps2.toFixed(3)} m/s²`;

    boostPctText.textContent = t.boostActive
      ? `${t.boostChargePct}% BOOST`
      : `${t.boostChargePct}%`;
    boostBar.setAttribute('aria-valuenow', String(t.boostChargePct));
    boostFill.style.width = `${t.boostChargePct}%`;

    if (t.status === 'stall') {
      setStatus(`Low airspeed (${t.speedMps.toFixed(1)} m/s) in ${t.profileLabel} profile.`);
    } else if (t.status === 'overspeed') {
      setStatus(`Overspeed (${t.speedMps.toFixed(0)} m/s, ${t.effectiveG.toFixed(2)} g).`);
    } else if (t.status === 'vacuum') {
      setStatus(
        `Vacuum regime (${t.altMslM.toFixed(0)} m MSL, density ${t.airDensity.toFixed(3)}).`,
      );
    } else if (t.status === 'microgravity') {
      const axisStr =
        t.cylinderAxisRadiusM !== null ? `${t.cylinderAxisRadiusM.toFixed(0)} m` : '0 m';
      setStatus(`Microgravity axis corridor (r = ${axisStr}, ${t.effectiveG.toFixed(2)} g).`);
    } else if (t.status === 'boost') {
      setStatus(`Boost active (${t.speedMps.toFixed(0)} m/s, capacitor ${t.boostChargePct}%).`);
    } else if (root.dataset.open === 'true') {
      setStatus('Flight telemetry deck open (Alt+Shift+F to hide).');
    }
  }

  function setVisible(visible: boolean): void {
    if (destroyed) return;
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
    setStatus(
      visible
        ? 'Flight telemetry deck open (Alt+Shift+F to hide).'
        : 'Flight telemetry deck hidden.',
    );
  }

  function isVisible(): boolean {
    return !destroyed && root.dataset.open === 'true';
  }

  function destroy(): void {
    if (destroyed) return;
    destroyed = true;
    try {
      root.removeEventListener('keydown', onRootKeyDown);
      root.remove();
    } catch {
      // Ignore teardown DOM failures.
    }
    releaseStyle();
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
