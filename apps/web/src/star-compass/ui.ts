// #5106-compliant Ringworld Celestial Astrolabe & Star-Compass HUD (issue #736).
// Zero `innerHTML`, zero `!important`, zero `.aw-ui[hidden]`, safe `createElementNS` SVG dial,
// `root` `keydown` `stopPropagation()` boundary (passing Escape & Alt+Shift+C),
// discrete `role="status"` `aria-live="polite"` slot, `:focus-visible`, `forced-colors`,
// `prefers-reduced-motion`, and `.aw-ui.aw-clean` Clean View hiding.

import { clamp, dcos, dsin } from '@arcward/detmath';
import type { StarCompassSnapshot } from './astrolabe.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-star-compass-style';
const DEG_TO_RAD = Math.PI / 180;

export interface StarCompassUi {
  readonly root: HTMLElement;
  update(snap: StarCompassSnapshot, visible: boolean): void;
  setVisible(visible: boolean): void;
  setStatus(text: string): void;
  destroy(): void;
}

export interface CreateStarCompassUiOptions {
  readonly doc: Document;
  readonly initialVisible: boolean;
  readonly onToggle: () => void;
  readonly onCopyFix: () => void;
}

function formatWait(waitS: number): string {
  if (!Number.isFinite(waitS) || waitS <= 0) return '0s';
  const total = Math.ceil(waitS);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return m > 0 ? `${m}m ${s}s` : `${s}s`;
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
    '.aw-star-compass {',
    '  position: fixed; right: 16px; top: 88px; z-index: 15;',
    '  display: flex; flex-direction: column; gap: 6px;',
    '  min-width: 262px; max-width: 306px; padding: 10px 12px;',
    '  border-radius: 10px; border: 1px solid rgba(148,163,184,0.32);',
    '  background: rgba(10,14,24,0.88); color: #e2e8f0;',
    '  backdrop-filter: blur(8px); font: 12px/1.36 system-ui, -apple-system, sans-serif;',
    '  pointer-events: auto; user-select: none;',
    '  transition: border-color 150ms ease, opacity 150ms ease;',
    '}',
    '.aw-star-compass.aw-star-compass-hosted {',
    '  position: static; flex: 0 0 auto; z-index: auto;',
    '}',
    '.aw-star-compass[hidden],',
    '.aw-clean .aw-star-compass,',
    'html.aw-clean .aw-star-compass,',
    '.aw-ui.aw-clean .aw-star-compass,',
    '.aw-ui.aw-clean .aw-star-compass.aw-star-compass-hosted,',
    'body:has(.aw-ui.aw-clean) .aw-star-compass,',
    'body:has(.aw-ui.aw-clean) .aw-star-compass.aw-star-compass-hosted {',
    '  display: none;',
    '}',
    '.aw-sc-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }',
    '.aw-sc-title {',
    '  font-weight: 600; font-size: 11px; text-transform: uppercase;',
    '  letter-spacing: 0.06em; color: #fde047;',
    '}',
    '.aw-sc-actions { display: inline-flex; gap: 4px; align-items: center; }',
    '.aw-sc-btn {',
    '  appearance: none; background: rgba(30,41,59,0.88); color: #cbd5e1;',
    '  border: 1px solid rgba(148,163,184,0.34); border-radius: 5px;',
    '  padding: 2px 7px; font: 11px/1.25 system-ui, -apple-system, sans-serif;',
    '  cursor: pointer; transition: border-color 140ms ease, color 140ms ease;',
    '}',
    '.aw-sc-btn:hover { border-color: #fde047; color: #f8fafc; }',
    '.aw-sc-btn:focus-visible { outline: 2px solid #fde047; outline-offset: 2px; }',
    '.aw-sc-body { display: flex; align-items: center; gap: 10px; }',
    '.aw-sc-svg { width: 96px; height: 96px; flex: 0 0 96px; display: block; }',
    '.aw-sc-stats { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; }',
    '.aw-sc-row { display: flex; justify-content: space-between; gap: 6px; font-size: 11px; color: #94a3b8; }',
    '.aw-sc-val {',
    '  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;',
    '  font-variant-numeric: tabular-nums; color: #f8fafc;',
    '}',
    '.aw-sc-status { min-height: 14px; font-size: 11px; color: #7dd3fc; }',
    '@media (prefers-reduced-motion: reduce) {',
    '  .aw-star-compass, .aw-sc-btn { transition: none; animation: none; }',
    '}',
    '@media (forced-colors: active) {',
    '  .aw-star-compass {',
    '    background: Canvas; color: CanvasText; border: 1px solid CanvasText; backdrop-filter: none;',
    '  }',
    '  .aw-sc-title, .aw-sc-row, .aw-sc-val, .aw-sc-status { color: CanvasText; }',
    '  .aw-sc-btn {',
    '    background: ButtonFace; color: ButtonText; border: 1px solid ButtonBorder;',
    '  }',
    '  .aw-sc-btn:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }',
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
 * Mounts the Astrolabe & Star-Compass HUD into `.aw-area.aw-bottom-right` (or `doc.body` fallback).
 */
export function createStarCompassUi(opts: CreateStarCompassUiOptions): StarCompassUi {
  const { doc, onToggle, onCopyFix } = opts;
  let destroyed = false;

  const styleEl = ensureStyle(doc);

  const root = doc.createElement('aside');
  root.className = 'aw-star-compass';
  root.setAttribute('data-panel', 'star-compass');
  root.setAttribute('aria-label', 'Ringworld Celestial Astrolabe and Star-Compass');
  root.hidden = !opts.initialVisible;

  // Isolate Space/Enter/WASD inside widget buttons while passing Escape & Alt+Shift+C cleanly.
  const onRootKeyDown = (e: KeyboardEvent): void => {
    const isEsc = e.code === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    const isToggle = e.code === 'KeyC' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
    if (!isEsc && !isToggle) {
      e.stopPropagation();
    }
  };
  root.addEventListener('keydown', onRootKeyDown);

  const head = doc.createElement('div');
  head.className = 'aw-sc-head';
  const title = doc.createElement('span');
  title.className = 'aw-sc-title';
  title.textContent = 'Star Compass';

  const actions = doc.createElement('div');
  actions.className = 'aw-sc-actions';
  const copyBtn = doc.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'aw-sc-btn';
  copyBtn.textContent = 'Copy Fix';
  copyBtn.setAttribute('aria-label', 'Copy astronomical Ring-Address fix');
  copyBtn.addEventListener('click', onCopyFix);

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-sc-btn';
  toggleBtn.textContent = 'Alt+Shift+C';
  toggleBtn.setAttribute('aria-label', 'Hide Star Compass (Alt+Shift+C)');
  toggleBtn.addEventListener('click', onToggle);

  actions.append(copyBtn, toggleBtn);
  head.append(title, actions);

  const body = doc.createElement('div');
  body.className = 'aw-sc-body';

  // Astrolabe & Shadow-Square Phase Dial SVG (96x96) via createElementNS (0 innerHTML).
  const svg = createSvgEl(doc, 'svg', {
    viewBox: '0 0 96 96',
    class: 'aw-sc-svg',
    role: 'img',
    'aria-label': 'Astrolabe compass and shadow-square phase dial',
  });
  const dialOuter = createSvgEl(doc, 'circle', {
    cx: '48',
    cy: '48',
    r: '40',
    fill: 'none',
    stroke: '#334155',
    'stroke-width': '2.5',
  });
  const dialInner = createSvgEl(doc, 'circle', {
    cx: '48',
    cy: '48',
    r: '24',
    fill: 'none',
    stroke: '#1e293b',
    'stroke-width': '1',
    'stroke-dasharray': '2 2',
  });
  const crossNS = createSvgEl(doc, 'line', {
    x1: '48',
    y1: '8',
    x2: '48',
    y2: '88',
    stroke: '#1e293b',
    'stroke-width': '1',
  });
  const crossEW = createSvgEl(doc, 'line', {
    x1: '8',
    y1: '48',
    x2: '88',
    y2: '48',
    stroke: '#1e293b',
    'stroke-width': '1',
  });
  const labelN = createSvgEl(doc, 'text', {
    x: '48',
    y: '6.5',
    'text-anchor': 'middle',
    fill: '#94a3b8',
    'font-size': '6',
  });
  labelN.textContent = '+U';
  const labelSpin = createSvgEl(doc, 'text', {
    x: '91',
    y: '50',
    'text-anchor': 'middle',
    fill: '#38bdf8',
    'font-size': '6',
  });
  labelSpin.textContent = '+S';

  const headingLine = createSvgEl(doc, 'line', {
    x1: '48',
    y1: '48',
    x2: '78',
    y2: '48',
    stroke: '#38bdf8',
    'stroke-width': '2',
    'stroke-linecap': 'round',
  });
  const phaseHand = createSvgEl(doc, 'line', {
    x1: '48',
    y1: '48',
    x2: '48',
    y2: '12',
    stroke: '#a855f7',
    'stroke-width': '1.5',
    'stroke-linecap': 'round',
  });
  const starDot = createSvgEl(doc, 'circle', {
    cx: '48',
    cy: '48',
    r: '4',
    fill: '#fde047',
    stroke: '#0f172a',
    'stroke-width': '1',
  });
  svg.append(
    dialOuter,
    dialInner,
    crossNS,
    crossEW,
    labelN,
    labelSpin,
    phaseHand,
    headingLine,
    starDot,
  );

  const stats = doc.createElement('div');
  stats.className = 'aw-sc-stats';
  const addRow = (label: string): HTMLElement => {
    const row = doc.createElement('div');
    row.className = 'aw-sc-row';
    const k = doc.createElement('span');
    k.textContent = label;
    const v = doc.createElement('span');
    v.className = 'aw-sc-val';
    v.textContent = '—';
    row.append(k, v);
    stats.append(row);
    return v;
  };

  const starValEl = addRow('Star Alt / Az');
  const headingValEl = addRow('Cardinal');
  const dialValEl = addRow('Phase Dial');
  const nextValEl = addRow('Next Event');

  body.append(svg, stats);

  // Discrete live status slot (never wraps interactive buttons).
  const statusEl = doc.createElement('div');
  statusEl.className = 'aw-sc-status';
  statusEl.setAttribute('data-role', 'star-compass-status');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');

  root.append(head, body, statusEl);

  let mountObserver: MutationObserver | null = null;
  const attachToArea = (): boolean => {
    const area = doc.querySelector?.('.aw-area.aw-bottom-right');
    if (!area) return false;
    root.classList.add('aw-star-compass-hosted');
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

  function update(snap: StarCompassSnapshot, visible: boolean): void {
    if (destroyed) return;
    root.hidden = !visible;

    // Project heading vector (bearing 0 = top/+U, 90 = right/+S).
    const hRad = snap.lookBearingDeg * DEG_TO_RAD;
    headingLine.setAttribute('x2', (48 + 30 * dsin(hRad)).toFixed(1));
    headingLine.setAttribute('y2', (48 - 30 * dcos(hRad)).toFixed(1));

    // Rotate shadow-square phase dial hand around center (0 deg = midnight at top, 180 = noon at bottom).
    const pRad = snap.phaseDialDeg * DEG_TO_RAD;
    phaseHand.setAttribute('x2', (48 + 37 * dsin(pRad)).toFixed(1));
    phaseHand.setAttribute('y2', (48 - 37 * dcos(pRad)).toFixed(1));

    // Plot star altitude & azimuth onto stereographic astrolabe disc (altitude 90 -> center, 0 -> rim).
    const zenithDist = clamp((90 - snap.starAltitudeDeg) / 90, 0, 1) * 32;
    const sRad = snap.starBearingDeg * DEG_TO_RAD;
    starDot.setAttribute('cx', (48 + zenithDist * dsin(sRad)).toFixed(1));
    starDot.setAttribute('cy', (48 - zenithDist * dcos(sRad)).toFixed(1));
    starDot.setAttribute('opacity', (0.35 + 0.65 * snap.sunVisible).toFixed(2));

    starValEl.textContent = `${snap.starAltitudeDeg.toFixed(1)}° · ${snap.starBearingDeg.toFixed(0)}°`;
    headingValEl.textContent = `${snap.cardinalLabel}`;
    dialValEl.textContent =
      snap.shadowSquareSpanDeg > 0
        ? `${snap.phaseDialDeg.toFixed(0)}° (□ ${snap.shadowSquareSpanDeg.toFixed(1)}°)`
        : `${snap.phaseDialDeg.toFixed(0)}° (${snap.fix.clock})`;
    nextValEl.textContent = `${snap.nextSpectacleLabel} · ${formatWait(snap.nextSpectacleWaitS)}`;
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
      copyBtn.removeEventListener('click', onCopyFix);
      toggleBtn.removeEventListener('click', onToggle);
      root.remove();
      styleEl?.remove();
    },
  };
}
