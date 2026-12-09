// #5106-compliant Ringworld Outpost Radio & Transponder Receiver HUD (issue #736).
// Zero `innerHTML`, zero `!important`, zero `.aw-ui[hidden]`, safe `createElementNS` SVG
// spectrum meter, `root` `keydown` `stopPropagation()` boundary (passing Escape & Alt+Shift+O),
// discrete `role="status"` `aria-live="polite"` slot, `:focus-visible`, `forced-colors`,
// `prefers-reduced-motion`, and `.aw-ui.aw-clean` Clean View hiding.

import { clamp } from '@arcward/detmath';
import type { RadioScanSnapshot } from './scanner.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-outpost-radio-style';

export interface OutpostRadioUi {
  readonly root: HTMLElement;
  update(snap: RadioScanSnapshot, visible: boolean): void;
  setVisible(visible: boolean): void;
  setStatus(text: string): void;
  destroy(): void;
}

export interface CreateOutpostRadioUiOptions {
  readonly doc: Document;
  readonly initialVisible: boolean;
  readonly onStepFreq: (deltaMhz: number) => void;
  readonly onScanNext: () => void;
  readonly onLogSignal: () => void;
  readonly onToggleVisible: () => void;
}

function formatDist(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}

function ensureStyle(doc: Document): HTMLStyleElement | null {
  if (!doc.head) return null;
  const existing = doc.getElementById(STYLE_ID);
  if (
    existing &&
    (typeof HTMLStyleElement === 'undefined' || existing instanceof HTMLStyleElement)
  ) {
    return existing as HTMLStyleElement;
  }

  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = [
    '.aw-outpost-radio {',
    '  position: fixed; right: 16px; top: 88px; z-index: 15;',
    '  display: flex; flex-direction: column; gap: 6px;',
    '  min-width: 266px; max-width: 312px; padding: 10px 12px;',
    '  border-radius: 10px; border: 1px solid rgba(148,163,184,0.32);',
    '  background: rgba(10,14,22,0.88); color: #e2e8f0;',
    '  backdrop-filter: blur(8px); font: 12px/1.36 system-ui, -apple-system, sans-serif;',
    '  pointer-events: auto; user-select: none;',
    '  transition: border-color 150ms ease, opacity 150ms ease;',
    '}',
    '.aw-outpost-radio.aw-outpost-radio-hosted {',
    '  position: static; flex: 0 0 auto; z-index: auto;',
    '}',
    '.aw-outpost-radio[hidden],',
    '.aw-clean .aw-outpost-radio,',
    'html.aw-clean .aw-outpost-radio,',
    '.aw-ui.aw-clean .aw-outpost-radio,',
    '.aw-ui.aw-clean .aw-outpost-radio.aw-outpost-radio-hosted,',
    'body:has(.aw-ui.aw-clean) .aw-outpost-radio,',
    'body:has(.aw-ui.aw-clean) .aw-outpost-radio.aw-outpost-radio-hosted {',
    '  display: none;',
    '}',
    '.aw-or-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }',
    '.aw-or-title {',
    '  font-weight: 600; font-size: 11px; text-transform: uppercase;',
    '  letter-spacing: 0.06em; color: #34d399;',
    '}',
    '.aw-or-freq {',
    '  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;',
    '  font-variant-numeric: tabular-nums; font-size: 12px; font-weight: 600; color: #f8fafc;',
    '}',
    '.aw-or-body { display: flex; align-items: center; gap: 10px; }',
    '.aw-or-svg { width: 84px; height: 48px; flex: 0 0 84px; display: block; }',
    '.aw-or-stats { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }',
    '.aw-or-row { display: flex; justify-content: space-between; gap: 6px; font-size: 11px; color: #94a3b8; }',
    '.aw-or-val {',
    '  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;',
    '  font-variant-numeric: tabular-nums; color: #f8fafc;',
    '}',
    '.aw-or-controls { display: flex; gap: 4px; flex-wrap: wrap; }',
    '.aw-or-btn {',
    '  appearance: none; background: rgba(30,41,59,0.88); color: #cbd5e1;',
    '  border: 1px solid rgba(148,163,184,0.34); border-radius: 5px;',
    '  padding: 2px 7px; font: 11px/1.25 system-ui, -apple-system, sans-serif;',
    '  cursor: pointer; transition: border-color 140ms ease, color 140ms ease;',
    '}',
    '.aw-or-btn:hover { border-color: #34d399; color: #f8fafc; }',
    '.aw-or-btn:focus-visible { outline: 2px solid #34d399; outline-offset: 2px; }',
    '.aw-or-status { min-height: 15px; font-size: 11px; color: #a7f3d0; }',
    '@media (prefers-reduced-motion: reduce) {',
    '  .aw-outpost-radio, .aw-or-btn { transition: none; animation: none; }',
    '}',
    '@media (forced-colors: active) {',
    '  .aw-outpost-radio {',
    '    background: Canvas; color: CanvasText; border: 1px solid CanvasText; backdrop-filter: none;',
    '  }',
    '  .aw-or-title, .aw-or-freq, .aw-or-row, .aw-or-val, .aw-or-status { color: CanvasText; }',
    '  .aw-or-btn {',
    '    background: ButtonFace; color: ButtonText; border: 1px solid ButtonBorder;',
    '  }',
    '  .aw-or-btn:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }',
    '}',
  ].join('\n');
  doc.head.append(style);
  return style;
}

function createSvgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

/**
 * Mounts the Outpost Radio & Transponder Receiver HUD into `.aw-area.aw-bottom-right` (or `doc.body`).
 */
export function createOutpostRadioUi(opts: CreateOutpostRadioUiOptions): OutpostRadioUi {
  const { doc, onStepFreq, onScanNext, onLogSignal, onToggleVisible } = opts;
  let destroyed = false;

  const styleEl = ensureStyle(doc);

  const root = doc.createElement('aside');
  root.className = 'aw-outpost-radio';
  root.setAttribute('data-panel', 'outpost-radio');
  root.setAttribute('aria-label', 'Ringworld Outpost Radio Receiver');
  root.hidden = !opts.initialVisible;

  // Isolate Space/Enter/WASD inside widget buttons while passing Escape & Alt+Shift+O cleanly.
  const onRootKeyDown = (e: KeyboardEvent): void => {
    const isEsc = e.code === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    const isToggle = e.code === 'KeyO' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
    if (!isEsc && !isToggle) {
      e.stopPropagation();
    }
  };
  root.addEventListener('keydown', onRootKeyDown);

  const head = doc.createElement('div');
  head.className = 'aw-or-head';
  const title = doc.createElement('span');
  title.className = 'aw-or-title';
  title.textContent = 'Outpost Radio';
  const freqEl = doc.createElement('span');
  freqEl.className = 'aw-or-freq';
  freqEl.textContent = '121.5 MHz';
  const hideBtn = doc.createElement('button');
  hideBtn.type = 'button';
  hideBtn.className = 'aw-or-btn';
  hideBtn.textContent = 'Alt+Shift+O';
  hideBtn.setAttribute('aria-label', 'Hide Outpost Radio (Alt+Shift+O)');
  hideBtn.addEventListener('click', onToggleVisible);
  head.append(title, freqEl, hideBtn);

  const body = doc.createElement('div');
  body.className = 'aw-or-body';

  // 8-bar Signal-Spectrum Bar Meter SVG via createElementNS (0 innerHTML).
  const svg = createSvgEl(doc, 'svg', {
    viewBox: '0 0 84 48',
    class: 'aw-or-svg',
    role: 'img',
    'aria-label': 'Transponder signal spectrum meter',
  });
  const bg = createSvgEl(doc, 'rect', {
    x: '0',
    y: '0',
    width: '84',
    height: '48',
    rx: '4',
    fill: 'rgba(15,23,42,0.85)',
    stroke: '#334155',
    'stroke-width': '1',
  });
  const tunerNeedle = createSvgEl(doc, 'line', {
    x1: '20',
    y1: '4',
    x2: '20',
    y2: '44',
    stroke: '#fde047',
    'stroke-width': '1.2',
  });
  svg.append(bg, tunerNeedle);

  const barRects: SVGRectElement[] = [];
  for (let i = 0; i < 8; i++) {
    const r = createSvgEl(doc, 'rect', {
      x: String(6 + i * 9.5),
      y: '34',
      width: '6.5',
      height: '8',
      rx: '1.5',
      fill: '#34d399',
    });
    barRects.push(r);
    svg.append(r);
  }

  const stats = doc.createElement('div');
  stats.className = 'aw-or-stats';
  const addRow = (label: string): HTMLElement => {
    const row = doc.createElement('div');
    row.className = 'aw-or-row';
    const k = doc.createElement('span');
    k.textContent = label;
    const v = doc.createElement('span');
    v.className = 'aw-or-val';
    v.textContent = '—';
    row.append(k, v);
    stats.append(row);
    return v;
  };
  const callsignValEl = addRow('Lock');
  const distAzValEl = addRow('Range / Az');
  const signalValEl = addRow('Signal');

  body.append(svg, stats);

  const controls = doc.createElement('div');
  controls.className = 'aw-or-controls';
  const downBtn = doc.createElement('button');
  downBtn.type = 'button';
  downBtn.className = 'aw-or-btn';
  downBtn.textContent = '-0.5';
  downBtn.setAttribute('aria-label', 'Tune down 0.5 MHz');
  const onDownClick = () => onStepFreq(-0.5);
  downBtn.addEventListener('click', onDownClick);

  const upBtn = doc.createElement('button');
  upBtn.type = 'button';
  upBtn.className = 'aw-or-btn';
  upBtn.textContent = '+0.5';
  upBtn.setAttribute('aria-label', 'Tune up 0.5 MHz');
  const onUpClick = () => onStepFreq(0.5);
  upBtn.addEventListener('click', onUpClick);

  const scanBtn = doc.createElement('button');
  scanBtn.type = 'button';
  scanBtn.className = 'aw-or-btn';
  scanBtn.textContent = 'Scan';
  scanBtn.setAttribute('aria-label', 'Lock onto strongest nearby transponder');
  scanBtn.addEventListener('click', onScanNext);

  const logBtn = doc.createElement('button');
  logBtn.type = 'button';
  logBtn.className = 'aw-or-btn';
  logBtn.textContent = 'Log';
  logBtn.setAttribute('aria-label', 'Log active transponder signal');
  logBtn.addEventListener('click', onLogSignal);

  controls.append(downBtn, upBtn, scanBtn, logBtn);

  // Discrete live status slot (never wraps buttons).
  const statusEl = doc.createElement('div');
  statusEl.className = 'aw-or-status';
  statusEl.setAttribute('data-role', 'outpost-radio-status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  root.append(head, body, controls, statusEl);

  let mountObserver: MutationObserver | null = null;
  const attachToArea = (): boolean => {
    const area = doc.querySelector?.('.aw-area.aw-bottom-right');
    if (!area) return false;
    root.classList.add('aw-outpost-radio-hosted');
    const notice = area.querySelector?.('[data-panel="telemetry-notice"]') ?? null;
    if (notice && typeof area.insertBefore === 'function') {
      area.insertBefore(root, notice);
    } else {
      area.append(root);
    }
    return true;
  };

  if (doc.body && !attachToArea()) {
    doc.body.append(root);
    if (typeof MutationObserver !== 'undefined') {
      const obs = new MutationObserver(() => {
        if (destroyed) {
          obs.disconnect();
          mountObserver = null;
          return;
        }
        if (attachToArea()) {
          obs.disconnect();
          mountObserver = null;
        }
      });
      obs.observe(doc.body, { childList: true, subtree: true });
      mountObserver = obs;
    }
  }

  function update(snap: RadioScanSnapshot, visible: boolean): void {
    if (destroyed) return;
    root.hidden = !visible;
    freqEl.textContent = `${snap.tunedFreqMhz.toFixed(1)} MHz`;

    const needleNorm = clamp((snap.tunedFreqMhz - 118.0) / 18.0, 0, 1);
    const nx = (6 + needleNorm * 72).toFixed(1);
    tunerNeedle.setAttribute('x1', nx);
    tunerNeedle.setAttribute('x2', nx);

    for (let i = 0; i < barRects.length; i++) {
      const rect = barRects[i];
      if (!rect) continue;
      const lvl = clamp(snap.spectrumBins[i] ?? 0.08, 0.08, 1);
      const h = 4 + lvl * 34;
      rect.setAttribute('y', (44 - h).toFixed(1));
      rect.setAttribute('height', h.toFixed(1));
    }

    const st = snap.activeStation;
    if (st) {
      callsignValEl.textContent = `${st.callsign}${st.logged ? ' ✓' : ''}`;
      distAzValEl.textContent = `${formatDist(st.distanceM)} · ${st.bearingDeg.toFixed(0)}°`;
      signalValEl.textContent = `${st.signalDbm.toFixed(0)} dBm (${st.signalBars}/5)`;
      statusEl.textContent = `${st.statusPacket} · Logged ${snap.loggedCount}`;
    } else {
      callsignValEl.textContent = 'Scanning...';
      distAzValEl.textContent = '—';
      signalValEl.textContent = '—';
      statusEl.textContent = `Band ${snap.tunedFreqMhz.toFixed(1)} MHz · Logged ${snap.loggedCount}`;
    }
  }

  return {
    root,
    update,
    setVisible(visible: boolean) {
      if (destroyed) return;
      root.hidden = !visible;
    },
    setStatus(text: string) {
      if (destroyed) return;
      statusEl.textContent = text;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      mountObserver?.disconnect();
      mountObserver = null;
      root.removeEventListener('keydown', onRootKeyDown);
      hideBtn.removeEventListener('click', onToggleVisible);
      downBtn.removeEventListener('click', onDownClick);
      upBtn.removeEventListener('click', onUpClick);
      scanBtn.removeEventListener('click', onScanNext);
      logBtn.removeEventListener('click', onLogSignal);
      root.remove();
      styleEl?.remove();
    },
  };
}
