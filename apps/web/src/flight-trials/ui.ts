// Safe-DOM Time-Trial HUD chip, course drawer & SVG elevation profile (createElement/createElementNS/textContent only, #5106 compliant).
import {
  CURATED_FLIGHT_COURSES,
  FLIGHT_TRIALS_TOGGLE_KEY,
  type FlightCourseSpec,
  type GateTelemetry,
  type ResolvedFlightGate,
} from './courses.ts';
import type { CoursePbRecord, TrialRunState } from './timer.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const FLIGHT_TRIALS_STYLE_ID = 'aw-flight-trials-style';

interface StyleRefEntry {
  count: number;
  styleEl: HTMLStyleElement;
}
const styleRefMap = new WeakMap<Document, StyleRefEntry>();

function acquireFlightTrialsStyle(doc: Document): () => void {
  const existing = styleRefMap.get(doc);
  if (existing) {
    existing.count += 1;
  } else {
    const styleEl = doc.createElement('style');
    styleEl.setAttribute('id', FLIGHT_TRIALS_STYLE_ID);
    styleEl.textContent = FLIGHT_TRIALS_CSS;
    doc.head?.appendChild(styleEl);
    styleRefMap.set(doc, { count: 1, styleEl });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = styleRefMap.get(doc);
    if (!cur) return;
    if (cur.count <= 1) {
      styleRefMap.delete(doc);
      try {
        cur.styleEl.remove();
      } catch {
        // Ignore style removal errors.
      }
    } else {
      cur.count -= 1;
    }
  };
}

export const FLIGHT_TRIALS_CSS = `
.aw-trials-root {
  box-sizing: border-box;
  position: fixed;
  left: 50%;
  top: 60px;
  transform: translateX(-50%);
  z-index: var(--aw-z-hud-pill, 15);
  max-width: calc(100vw - 16px);
  font: 13px/1.35 system-ui, -apple-system, sans-serif;
  color: #f4f6f8;
  pointer-events: none;
  display: grid;
  justify-items: center;
  gap: 0.45rem;
}
.aw-trials-root[data-open="true"],
.aw-trials-root:has([data-open="true"]),
.aw-trials-root:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
body:has(.aw-oneill-pill:not([hidden])) .aw-trials-root,
body:has(.aw-first-light:not([hidden])) .aw-trials-root {
  top: 108px;
}
.aw-trials-chip,
.aw-trials-drawer {
  box-sizing: border-box;
  pointer-events: auto;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(14, 18, 24, 0.92);
  border-radius: 10px;
}
.aw-trials-chip {
  padding: 0.4rem 0.65rem;
  display: inline-flex;
  align-items: center;
  gap: 0.45rem;
}
.aw-trials-drawer {
  width: min(27rem, calc(100vw - 24px));
  max-height: min(72dvh, 32rem);
  overflow: auto;
  overscroll-behavior: contain;
  padding: 0.8rem 0.95rem;
  display: grid;
  gap: 0.55rem;
}
.aw-trials-chip[hidden],
.aw-trials-drawer[hidden] {
  display: none;
}
.aw-trials-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
}
.aw-trials-title {
  margin: 0;
  font-size: 0.95rem;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.aw-trials-status {
  font-size: 0.8rem;
  color: #c9d4e0;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
.aw-trials-row {
  display: flex;
  flex-wrap: wrap;
  gap: 0.35rem;
}
.aw-trials-btn {
  appearance: none;
  border: 1px solid rgba(255, 255, 255, 0.22);
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  padding: 0.25rem 0.55rem;
  cursor: pointer;
}
.aw-trials-btn[aria-pressed='true'] {
  background: #f2b33d;
  color: #101418;
  border-color: #f2b33d;
  font-weight: 600;
}
.aw-trials-btn:focus-visible {
  outline: 2px solid #f2b33d;
  outline-offset: 2px;
}
.aw-trials-svg {
  display: block;
  width: 100%;
  height: auto;
  background: rgba(255, 255, 255, 0.04);
  border-radius: 7px;
}
.aw-trials-metrics {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.25rem 0.65rem;
  font-size: 0.8rem;
  font-variant-numeric: tabular-nums;
  overflow-wrap: anywhere;
}
@media (max-width: 640px) {
  .aw-trials-chip {
    flex-wrap: wrap;
    justify-content: center;
  }
  .aw-trials-drawer {
    width: calc(100dvw - 16px);
    max-width: calc(100dvw - 16px);
    max-height: calc(100dvh - 156px);
    padding: 0.7rem 0.75rem;
  }
  .aw-trials-btn {
    min-height: 36px;
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) .aw-trials-drawer {
  max-height: min(62dvh, calc(100dvh - 220px));
}
@media (prefers-reduced-motion: reduce) {
  .aw-trials-root,
  .aw-trials-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-trials-drawer {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-trials-chip {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-trials-btn {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-trials-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-trials-btn[aria-pressed='true'] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-trials-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
html.aw-clean .aw-trials-root,
body.aw-clean .aw-trials-root,
.aw-clean .aw-trials-root,
body:has(.aw-ui.aw-clean) .aw-trials-root {
  display: none;
}
`;

export interface FlightTrialsUiViewModel {
  readonly open: boolean;
  readonly course: FlightCourseSpec;
  readonly gates: readonly ResolvedFlightGate[];
  readonly run: TrialRunState;
  readonly gateTelemetry: GateTelemetry;
  readonly pb: CoursePbRecord | undefined;
}

export interface FlightTrialsUiCallbacks {
  onToggleOpen(): void;
  onSelectCourse(id: string): void;
  onStartCourse(): void;
  onResetRun(): void;
}

export interface FlightTrialsUi {
  sync(vm: FlightTrialsUiViewModel): void;
  dispose(): void;
}

/** Builds a safe SVG elevation profile across the course gates (`0` HTML strings). */
export function renderElevationProfileSvg(
  doc: Document,
  gates: readonly ResolvedFlightGate[],
  nextGateIndex: number,
): SVGSVGElement {
  const width = 320;
  const height = 84;
  const padX = 16;
  const padY = 14;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const svg = doc.createElementNS(SVG_NS, 'svg') as unknown as SVGSVGElement;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'aw-trials-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `Course elevation profile across ${gates.length} gates`);

  if (gates.length === 0) return svg;
  const maxDist = Math.max(1, gates[gates.length - 1]?.cumulativeDistM ?? 1);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (const g of gates) {
    if (g.pos.h < minH) minH = g.pos.h;
    if (g.pos.h > maxH) maxH = g.pos.h;
  }
  const spanH = Math.max(20, maxH - minH);

  const pts: string[] = [];
  const coords: Array<{ x: number; y: number; index: number }> = [];
  for (const g of gates) {
    const x = padX + (g.cumulativeDistM / maxDist) * innerW;
    const y = padY + innerH - ((g.pos.h - minH) / spanH) * innerH;
    pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
    coords.push({ x, y, index: g.index });
  }

  const line = doc.createElementNS(SVG_NS, 'polyline');
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', '#63c7b2');
  line.setAttribute('stroke-width', '2');
  line.setAttribute('points', pts.join(' '));
  svg.appendChild(line);

  for (const pt of coords) {
    const dot = doc.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', pt.x.toFixed(1));
    dot.setAttribute('cy', pt.y.toFixed(1));
    dot.setAttribute('r', pt.index === nextGateIndex ? '4.5' : '3');
    dot.setAttribute(
      'fill',
      pt.index < nextGateIndex ? '#4db8a8' : pt.index === nextGateIndex ? '#f2b33d' : '#9fb0c2',
    );
    svg.appendChild(dot);
  }
  return svg;
}

function makeEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const el = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  if (text !== undefined) el.textContent = text;
  return el;
}

/** Mounts the safe-DOM Time-Trial HUD chip & drawer (createElement/createElementNS/textContent only). */
export function createFlightTrialsUi(doc: Document, cb: FlightTrialsUiCallbacks): FlightTrialsUi {
  const releaseStyle = acquireFlightTrialsStyle(doc);

  const root = makeEl(doc, 'div', {
    class: 'aw-trials-root',
    'data-panel': 'flight-trials',
    'data-flight-trials': 'root',
  });
  const onRootKeyDown = (ev: KeyboardEvent): void => {
    // Allow Escape, plain H (Clean View), and Alt+Shift+T toggle through; stop Space/Enter/WASD bubbling.
    if (
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.altKey &&
      !ev.shiftKey &&
      (ev.code === 'Escape' || ev.code === 'KeyH')
    ) {
      return;
    }
    if (
      ev.altKey &&
      ev.shiftKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      ev.code === FLIGHT_TRIALS_TOGGLE_KEY
    ) {
      return;
    }
    ev.stopPropagation();
  };
  root.addEventListener('keydown', onRootKeyDown);

  const chip = makeEl(doc, 'div', { class: 'aw-trials-chip' });
  const chipStatus = makeEl(
    doc,
    'span',
    { class: 'aw-trials-status', role: 'status', 'aria-live': 'polite' },
    'Trials Idle',
  );
  const chipBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-trials-btn', 'aria-expanded': 'false' },
    'Trials (Alt+Shift+T)',
  );
  chipBtn.addEventListener('click', () => cb.onToggleOpen());
  chip.append(chipBtn, chipStatus);

  const drawer = makeEl(doc, 'section', {
    class: 'aw-trials-drawer',
    role: 'region',
    'aria-label': 'Ringworld Flight Time Trials',
  });
  drawer.hidden = true;

  const header = makeEl(doc, 'div', { class: 'aw-trials-header' });
  const titleEl = makeEl(doc, 'h2', { class: 'aw-trials-title' }, 'Flight Trials');
  const closeBtn = makeEl(
    doc,
    'button',
    { type: 'button', class: 'aw-trials-btn', 'aria-expanded': 'true' },
    'Hide',
  );
  closeBtn.addEventListener('click', () => cb.onToggleOpen());
  header.append(titleEl, closeBtn);

  const actionRow = makeEl(doc, 'div', { class: 'aw-trials-row' });
  const startBtn = makeEl(doc, 'button', { type: 'button', class: 'aw-trials-btn' }, 'Start Run');
  startBtn.addEventListener('click', () => cb.onStartCourse());
  const resetBtn = makeEl(doc, 'button', { type: 'button', class: 'aw-trials-btn' }, 'Reset');
  resetBtn.addEventListener('click', () => cb.onResetRun());
  actionRow.append(startBtn, resetBtn);

  const courseRow = makeEl(doc, 'div', { class: 'aw-trials-row' });
  const courseButtons = new Map<string, HTMLButtonElement>();
  for (const c of CURATED_FLIGHT_COURSES) {
    const b = makeEl(
      doc,
      'button',
      { type: 'button', class: 'aw-trials-btn', 'aria-pressed': 'false' },
      c.title,
    );
    b.addEventListener('click', () => cb.onSelectCourse(c.id));
    courseButtons.set(c.id, b);
    courseRow.append(b);
  }

  const metricsEl = makeEl(doc, 'div', { class: 'aw-trials-metrics' });
  const timerEl = makeEl(doc, 'span', {}, 'Time: 0.0 s');
  const gateEl = makeEl(doc, 'span', {}, 'Gate: 1 / 5');
  const distEl = makeEl(doc, 'span', {}, 'Range: --');
  const pbEl = makeEl(doc, 'span', {}, 'PB: --');
  metricsEl.append(timerEl, gateEl, distEl, pbEl);

  const chartHost = makeEl(doc, 'div', {});
  drawer.append(header, courseRow, actionRow, metricsEl, chartHost);
  root.append(chip, drawer);
  doc.body?.appendChild(root);

  let disposed = false;
  let lastChartCourseId = '';
  let lastChartGates: readonly ResolvedFlightGate[] | null = null;
  let lastChartNextGate = -1;

  return {
    sync(vm: FlightTrialsUiViewModel): void {
      if (disposed) return;
      chip.hidden = vm.open;
      drawer.hidden = !vm.open;
      chipBtn.setAttribute('aria-expanded', vm.open ? 'true' : 'false');
      titleEl.textContent = vm.course.title;

      const gateNum = Math.min(vm.gates.length, vm.run.nextGateIndex + 1);
      const nextGate = vm.gates[vm.run.nextGateIndex];
      if (vm.run.finished) {
        chipStatus.textContent = `${vm.run.elapsedS.toFixed(1)} s · ${vm.run.medal.toUpperCase()}`;
      } else if (vm.run.active) {
        chipStatus.textContent = `Gate ${gateNum}/${vm.gates.length} · ${vm.run.elapsedS.toFixed(1)} s`;
      } else {
        chipStatus.textContent = `${vm.course.title} (${vm.gates.length} gates)`;
      }

      for (const [id, b] of courseButtons) {
        b.setAttribute('aria-pressed', vm.course.id === id ? 'true' : 'false');
      }

      if (!vm.open) return;

      timerEl.textContent = `Time: ${vm.run.elapsedS.toFixed(1)} s`;
      gateEl.textContent = nextGate
        ? `Gate ${gateNum}/${vm.gates.length}: ${nextGate.label}`
        : `Finished (${vm.run.medal.toUpperCase()})`;
      distEl.textContent = Number.isFinite(vm.gateTelemetry.distanceM)
        ? `Range: ${Math.round(vm.gateTelemetry.distanceM)} m · ${Math.round(vm.gateTelemetry.bearingDeg)}°`
        : 'Range: --';
      pbEl.textContent = vm.pb
        ? `PB: ${vm.pb.bestTimeS.toFixed(1)} s (${vm.pb.medal})`
        : `Gold <= ${vm.course.goldS} s`;

      if (
        lastChartCourseId !== vm.course.id ||
        lastChartGates !== vm.gates ||
        lastChartNextGate !== vm.run.nextGateIndex
      ) {
        lastChartCourseId = vm.course.id;
        lastChartGates = vm.gates;
        lastChartNextGate = vm.run.nextGateIndex;
        chartHost.replaceChildren(renderElevationProfileSvg(doc, vm.gates, vm.run.nextGateIndex));
      }
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      lastChartGates = null;
      try {
        root.removeEventListener('keydown', onRootKeyDown);
      } catch {
        // Ignore listener removal errors.
      }
      try {
        root.remove();
      } catch {
        // Ignore DOM removal errors.
      }
      releaseStyle();
    },
  };
}
