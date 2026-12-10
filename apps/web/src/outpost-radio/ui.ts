// Accessible #5106 Outpost VHF Relay Receiver HUD + `createElementNS` SVG spectrum meter (#2330).
// Zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, full forced-colors & Clean View support.
import { clamp } from '@arcward/detmath';
import {
  formatRangeDistance,
  type OutpostRadioSnapshot,
  RADIO_MAX_FREQ_MHZ,
  RADIO_MIN_FREQ_MHZ,
  RADIO_SPECTRUM_BINS,
  RADIO_STEP_MHZ,
  tuneFrequencyMhz,
} from './model.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-outpost-radio-style';
const styleRefCounts = new WeakMap<Document, number>();

export const OUTPOST_RADIO_CSS = `
.aw-outpost-radio {
  position: fixed;
  top: 64px;
  right: 16px;
  left: auto;
  bottom: auto;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(328px, calc(100dvw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(9, 14, 24, 0.88);
  color: #edf2ff;
  border: 1px solid rgba(56, 189, 248, 0.38);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font: 12px/1.38 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
  user-select: none;
}
.aw-outpost-radio[data-open="true"],
.aw-outpost-radio:has([data-open="true"]),
.aw-outpost-radio:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-outpost-radio[data-open='false'] .aw-or-body {
  display: none;
}
.aw-or-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-or-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #7dd3fc;
}
.aw-or-btn {
  appearance: none;
  border: 1px solid rgba(56, 189, 248, 0.42);
  background: rgba(56, 189, 248, 0.14);
  color: #e0f2fe;
  border-radius: 999px;
  padding: 3px 9px;
  min-height: 24px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-or-btn:hover {
  background: rgba(56, 189, 248, 0.28);
}
.aw-or-btn:focus-visible,
.aw-or-slider:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
.aw-or-btn[aria-expanded='false'],
.aw-or-btn[aria-pressed='false'] {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.34);
  color: #cbd5e1;
}
.aw-or-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
.aw-or-tuner {
  display: flex;
  align-items: center;
  gap: 6px;
}
.aw-or-freq {
  font-size: 15px;
  font-weight: 700;
  color: #f8fafc;
  min-width: 84px;
}
.aw-or-slider {
  flex: 1 1 auto;
  min-width: 80px;
  accent-color: #38bdf8;
  cursor: pointer;
}
.aw-or-controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.aw-or-svg {
  width: 100%;
  height: 76px;
  display: block;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.24);
}
.aw-or-metrics {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.aw-or-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}
.aw-or-label {
  color: #94a3b8;
}
.aw-or-value {
  color: #f8fafc;
  font-weight: 600;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-or-bulletin {
  padding: 6px 8px;
  border-radius: 6px;
  background: rgba(15, 23, 42, 0.65);
  border: 1px solid rgba(148, 163, 184, 0.2);
  font-size: 11px;
  color: #dbeafe;
  line-height: 1.35;
}
.aw-or-status {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 11px;
  color: #cbd5e1;
}
html.aw-clean .aw-outpost-radio,
body.aw-clean .aw-outpost-radio,
.aw-clean .aw-outpost-radio,
.aw-ui.aw-clean .aw-outpost-radio,
body:has(.aw-ui.aw-clean) .aw-outpost-radio {
  display: none;
}
@media (max-width: 600px) {
  .aw-outpost-radio {
    top: auto;
    bottom: 16px;
    left: 10px;
    right: 10px;
    width: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-outpost-radio,
  .aw-or-btn,
  .aw-or-slider {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-outpost-radio {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-or-svg,
  .aw-or-bulletin {
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-or-title,
  .aw-or-freq,
  .aw-or-label,
  .aw-or-value,
  .aw-or-bulletin,
  .aw-or-status {
    color: CanvasText;
  }
  .aw-or-btn,
  .aw-or-btn:hover,
  .aw-or-btn[aria-expanded='false'],
  .aw-or-btn[aria-pressed='false'] {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-or-btn[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-or-btn:focus-visible,
  .aw-or-slider:focus-visible {
    outline-color: Highlight;
  }
}
`;

export interface OutpostRadioUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly initialFreqMhz?: number;
  readonly onToggle?: (open: boolean) => void;
  readonly onTune?: (freqMhz: number) => void;
  readonly onScan?: (dir: -1 | 1) => void;
  readonly onMonitorToggle?: (enabled: boolean) => void;
}

export interface OutpostRadioUiHandle {
  readonly root: HTMLElement;
  readonly svg: SVGElement;
  readonly statusEl: HTMLElement;
  readonly toggleBtn: HTMLButtonElement;
  readonly sliderEl: HTMLInputElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  setMonitorState(enabled: boolean, muted: boolean): void;
  update(snapshot: OutpostRadioSnapshot): void;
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

export function createOutpostRadioUi(opts: OutpostRadioUiOptions = {}): OutpostRadioUiHandle {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;

  const prevCount = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prevCount + 1);
  if (prevCount === 0 && !doc.getElementById?.(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = OUTPOST_RADIO_CSS;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }

  let destroyed = false;
  let open = true;
  let monitorEnabled = false;
  let audioMuted = false;
  let lastStatusText = '';

  const root = el(doc, 'aside', 'aw-outpost-radio');
  root.setAttribute('aria-label', 'Outpost VHF relay receiver');
  root.dataset.panel = 'outpost-radio';
  root.dataset.testid = 'outpost-radio-hud';
  root.dataset.open = 'true';

  const head = el(doc, 'div', 'aw-or-head');
  const title = el(doc, 'h2', 'aw-or-title', 'Outpost Radio');
  const toggleBtn = el(doc, 'button', 'aw-or-btn', 'Hide (Alt+Shift+R)');
  toggleBtn.type = 'button';
  toggleBtn.setAttribute('aria-expanded', 'true');
  toggleBtn.setAttribute('aria-keyshortcuts', 'Alt+Shift+R');
  toggleBtn.setAttribute('title', 'Toggle Outpost Radio (Alt+Shift+R)');
  head.appendChild(title);
  head.appendChild(toggleBtn);
  root.appendChild(head);

  const body = el(doc, 'div', 'aw-or-body');

  const initialFreq = tuneFrequencyMhz(safeOpts.initialFreqMhz ?? 121.5);
  const tunerRow = el(doc, 'div', 'aw-or-tuner');
  const freqReadout = el(doc, 'span', 'aw-or-freq', `${initialFreq.toFixed(1)} MHz`);
  const sliderEl = el(doc, 'input', 'aw-or-slider');
  sliderEl.type = 'range';
  sliderEl.min = String(RADIO_MIN_FREQ_MHZ);
  sliderEl.max = String(RADIO_MAX_FREQ_MHZ);
  sliderEl.step = String(RADIO_STEP_MHZ);
  sliderEl.value = initialFreq.toFixed(1);
  sliderEl.setAttribute('aria-label', 'Receiver frequency MHz');
  tunerRow.appendChild(freqReadout);
  tunerRow.appendChild(sliderEl);
  body.appendChild(tunerRow);

  const controlsRow = el(doc, 'div', 'aw-or-controls');
  const scanPrevBtn = el(doc, 'button', 'aw-or-btn', 'Scan -');
  scanPrevBtn.type = 'button';
  scanPrevBtn.dataset.radioAction = 'scan-prev';
  const scanNextBtn = el(doc, 'button', 'aw-or-btn', 'Scan +');
  scanNextBtn.type = 'button';
  scanNextBtn.dataset.radioAction = 'scan-next';
  const monitorBtn = el(doc, 'button', 'aw-or-btn', 'Monitor: Off');
  monitorBtn.type = 'button';
  monitorBtn.dataset.radioAction = 'monitor';
  monitorBtn.setAttribute('aria-pressed', 'false');
  controlsRow.appendChild(scanPrevBtn);
  controlsRow.appendChild(scanNextBtn);
  controlsRow.appendChild(monitorBtn);
  body.appendChild(controlsRow);

  const svg = svgEl(doc, 'svg', {
    class: 'aw-or-svg',
    viewBox: '0 0 288 76',
    role: 'img',
    'aria-label': '118.0 to 136.0 MHz relay carrier spectrum meter',
  });

  // Pre-build 36 static spectrum bars + frequency cursor so frame updates mutate attributes cleanly.
  const bars: SVGElement[] = [];
  for (let i = 0; i < RADIO_SPECTRUM_BINS; i++) {
    const x = 6 + i * 7.75;
    const bar = svgEl(doc, 'rect', {
      x: x.toFixed(1),
      y: '54',
      width: '5.5',
      height: '4',
      rx: '1.2',
      fill: '#38bdf8',
      'data-bin': String(i),
    });
    bars.push(bar);
    svg.appendChild(bar);
  }
  const cursorLine = svgEl(doc, 'line', {
    x1: '62',
    y1: '6',
    x2: '62',
    y2: '60',
    stroke: '#facc15',
    'stroke-width': '1.6',
  });
  svg.appendChild(cursorLine);
  for (const labelMhz of [118, 124, 130, 136]) {
    const frac = (labelMhz - RADIO_MIN_FREQ_MHZ) / (RADIO_MAX_FREQ_MHZ - RADIO_MIN_FREQ_MHZ);
    const lx = 6 + frac * 274;
    const labelNode = svgEl(doc, 'text', {
      x: lx.toFixed(1),
      y: '72',
      fill: '#94a3b8',
      'font-size': '8.5',
      'text-anchor': labelMhz === 118 ? 'start' : labelMhz === 136 ? 'end' : 'middle',
    });
    labelNode.textContent = `${labelMhz}`;
    svg.appendChild(labelNode);
  }
  body.appendChild(svg);

  const metrics = el(doc, 'div', 'aw-or-metrics');
  const makeRow = (labelText: string): HTMLSpanElement => {
    const row = el(doc, 'div', 'aw-or-row');
    row.appendChild(el(doc, 'span', 'aw-or-label', labelText));
    const val = el(doc, 'span', 'aw-or-value', '--');
    row.appendChild(val);
    metrics.appendChild(row);
    return val;
  };
  const valCallsign = makeRow('Station');
  const valKind = makeRow('Class');
  const valBearing = makeRow('Bearing');
  const valSignal = makeRow('Signal');
  body.appendChild(metrics);

  const bulletinEl = el(doc, 'div', 'aw-or-bulletin', 'Scanning VHF relays...');
  body.appendChild(bulletinEl);
  root.appendChild(body);

  const statusEl = el(doc, 'div', 'aw-or-status', `${initialFreq.toFixed(1)} MHz · Standby`);
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  root.appendChild(statusEl);

  const stopKeyLeak = (ev: Event): void => {
    const ke = ev as KeyboardEvent;
    if (
      ke.code === 'Space' ||
      ke.code === 'Enter' ||
      ke.code === 'ArrowLeft' ||
      ke.code === 'ArrowRight' ||
      ke.code === 'ArrowUp' ||
      ke.code === 'ArrowDown'
    ) {
      ke.stopPropagation();
    }
  };
  root.addEventListener('keydown', stopKeyLeak);

  const setOpen = (next: boolean): void => {
    if (destroyed) return;
    open = Boolean(next);
    root.dataset.open = open ? 'true' : 'false';
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggleBtn.textContent = open ? 'Hide (Alt+Shift+R)' : 'Radio (Alt+Shift+R)';
  };

  const syncMonitorBtn = (): void => {
    monitorBtn.setAttribute('aria-pressed', monitorEnabled ? 'true' : 'false');
    if (audioMuted) {
      monitorBtn.textContent = 'Monitor: Muted';
    } else {
      monitorBtn.textContent = monitorEnabled ? 'Monitor: On' : 'Monitor: Off';
    }
  };

  const setMonitorState = (enabled: boolean, muted: boolean): void => {
    if (destroyed) return;
    monitorEnabled = Boolean(enabled);
    audioMuted = Boolean(muted);
    syncMonitorBtn();
  };

  const onToggleClick = (): void => {
    if (destroyed) return;
    setOpen(!open);
    safeOpts.onToggle?.(open);
  };
  const onSliderInput = (): void => {
    if (destroyed) return;
    const parsed = Number.parseFloat(sliderEl.value);
    const snapped = tuneFrequencyMhz(parsed);
    freqReadout.textContent = `${snapped.toFixed(1)} MHz`;
    safeOpts.onTune?.(snapped);
  };
  const onScanPrevClick = (): void => {
    if (!destroyed) safeOpts.onScan?.(-1);
  };
  const onScanNextClick = (): void => {
    if (!destroyed) safeOpts.onScan?.(1);
  };
  const onMonitorClick = (): void => {
    if (destroyed) return;
    monitorEnabled = !monitorEnabled;
    syncMonitorBtn();
    safeOpts.onMonitorToggle?.(monitorEnabled);
  };

  toggleBtn.addEventListener('click', onToggleClick);
  sliderEl.addEventListener('input', onSliderInput);
  scanPrevBtn.addEventListener('click', onScanPrevClick);
  scanNextBtn.addEventListener('click', onScanNextClick);
  monitorBtn.addEventListener('click', onMonitorClick);

  const update = (snapshot: OutpostRadioSnapshot): void => {
    if (destroyed) return;
    const freqText = `${snapshot.tunedMhz.toFixed(1)} MHz`;
    if (freqReadout.textContent !== freqText) freqReadout.textContent = freqText;
    const freqVal = snapshot.tunedMhz.toFixed(1);
    if (sliderEl.value !== freqVal) sliderEl.value = freqVal;

    const spanMhz = RADIO_MAX_FREQ_MHZ - RADIO_MIN_FREQ_MHZ;
    const tunedFrac = clamp((snapshot.tunedMhz - RADIO_MIN_FREQ_MHZ) / spanMhz, 0, 1);
    const cursorX = (6 + tunedFrac * 276).toFixed(1);
    cursorLine.setAttribute('x1', cursorX);
    cursorLine.setAttribute('x2', cursorX);

    const activeBin = Math.min(
      RADIO_SPECTRUM_BINS - 1,
      Math.max(0, Math.floor(tunedFrac * RADIO_SPECTRUM_BINS)),
    );
    for (let i = 0; i < bars.length; i++) {
      const bar = bars[i];
      if (!bar) continue;
      const amp = clamp(snapshot.spectrumBins[i] ?? 0.06, 0.05, 1);
      const h = Math.max(3, Math.round(amp * 52));
      const y = 58 - h;
      bar.setAttribute('y', String(y));
      bar.setAttribute('height', String(h));
      bar.setAttribute('fill', i === activeBin ? '#facc15' : amp >= 0.45 ? '#38bdf8' : '#334155');
    }

    const focusReading = snapshot.locked ?? snapshot.nearest;
    if (snapshot.locked) {
      valCallsign.textContent = `${snapshot.locked.station.callsign} · ${snapshot.locked.station.name}`;
      valKind.textContent = snapshot.locked.station.kindLabel;
      valBearing.textContent = `${snapshot.locked.bearingLabel} (${formatRangeDistance(snapshot.locked.distanceM)})`;
      valSignal.textContent = `${snapshot.locked.signalDb} dBm · LOCK`;
      bulletinEl.textContent = snapshot.locked.station.bulletin;
    } else if (focusReading) {
      valCallsign.textContent = `Nearest ${focusReading.station.callsign} (${focusReading.station.freqMhz.toFixed(1)})`;
      valKind.textContent = focusReading.station.kindLabel;
      valBearing.textContent = `${focusReading.bearingLabel} (${formatRangeDistance(focusReading.distanceM)})`;
      valSignal.textContent = 'Carrier search';
      bulletinEl.textContent = `Tune ${focusReading.station.freqMhz.toFixed(1)} MHz or Scan for ${focusReading.station.name}.`;
    } else {
      valCallsign.textContent = '--';
      valKind.textContent = '--';
      valBearing.textContent = '--';
      valSignal.textContent = '--';
      bulletinEl.textContent = 'Receiver awaiting valid ring geometry.';
    }

    if (snapshot.statusSummary !== lastStatusText) {
      lastStatusText = snapshot.statusSummary;
      statusEl.textContent = snapshot.statusSummary;
    }
  };

  const host = safeOpts.container ?? doc.body ?? doc.documentElement;
  host?.appendChild(root);

  return {
    root,
    svg,
    statusEl,
    toggleBtn,
    sliderEl,
    isOpen: () => open,
    setOpen,
    setMonitorState,
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
      sliderEl.removeEventListener('input', onSliderInput);
      scanPrevBtn.removeEventListener('click', onScanPrevClick);
      scanNextBtn.removeEventListener('click', onScanNextClick);
      monitorBtn.removeEventListener('click', onMonitorClick);
      root.removeEventListener('keydown', stopKeyLeak);
      try {
        root.remove?.();
      } catch {
        // Ignore stub DOM removal errors.
      }
      const prev = styleRefCounts.get(doc) ?? 1;
      const next = prev > 0 ? prev - 1 : 0;
      if (next === 0) {
        styleRefCounts.delete(doc);
        try {
          doc.getElementById?.(STYLE_ID)?.remove?.();
        } catch {
          // Ignore stub DOM removal errors.
        }
      } else {
        styleRefCounts.set(doc, next);
      }
    },
  };
}
