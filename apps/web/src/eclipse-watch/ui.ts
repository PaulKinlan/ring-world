// #5106-compliant Shadow-Square Eclipse & Solar-Day HUD widget (issue #736).
// Zero `innerHTML`, zero `!important`, safe SVG DOM creation, `:focus-visible`,
// `prefers-reduced-motion`, `forced-colors`, `aria-live="polite"`, and Clean View support.

import { dcos, dsin } from '@arcward/detmath';
import type { EclipsePrediction } from './predictor.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-eclipse-watch-style';
const DEG_TO_RAD = Math.PI / 180;
const MAX_VISUAL_PLATES = 24;
const ORBIT_CENTER = 44;
const OUTER_RING_R = 35;
const PLATE_ORBIT_R = 19;

export interface EclipseWatchUi {
  readonly root: HTMLElement;
  update(prediction: EclipsePrediction, visible: boolean): void;
  setVisible(visible: boolean): void;
  destroy(): void;
}

export interface CreateEclipseWatchUiOptions {
  readonly doc: Document;
  readonly initialVisible: boolean;
  readonly onToggle: () => void;
}

/** Formats non-negative seconds into compact `T-mm:ss` or `T-hh:mm:ss` badge strings. */
export function formatCountdownS(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return 'T-00:00';
  const total = Math.ceil(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = m < 10 ? `0${m}` : `${m}`;
  const ss = s < 10 ? `0${s}` : `${s}`;
  return h > 0 ? `T-${h}:${mm}:${ss}` : `T-${mm}:${ss}`;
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
    '.aw-eclipse-watch {',
    '  position: fixed; right: 16px; top: 88px; z-index: 25;',
    '  display: flex; flex-direction: column; gap: 6px;',
    '  min-width: 248px; max-width: 296px; padding: 10px 12px;',
    '  border-radius: 10px; border: 1px solid rgba(148,163,184,0.3);',
    '  background: rgba(10,14,22,0.86); color: #e2e8f0;',
    '  backdrop-filter: blur(8px); font: 12px/1.38 system-ui, -apple-system, sans-serif;',
    '  pointer-events: auto; user-select: none;',
    '  transition: border-color 160ms ease, background-color 160ms ease;',
    '}',
    '.aw-eclipse-watch.aw-eclipse-watch-hosted {',
    '  position: static; flex: 0 0 auto; z-index: auto;',
    '}',
    '.aw-eclipse-watch[data-warning="1"] {',
    '  border-color: rgba(251,191,36,0.72);',
    '}',
    '.aw-eclipse-watch[hidden],',
    '.aw-clean .aw-eclipse-watch,',
    '.aw-ui.aw-clean .aw-eclipse-watch,',
    '.aw-ui.aw-clean .aw-eclipse-watch.aw-eclipse-watch-hosted,',
    'body:has(.aw-ui.aw-clean) .aw-eclipse-watch,',
    'body:has(.aw-ui.aw-clean) .aw-eclipse-watch.aw-eclipse-watch-hosted {',
    '  display: none;',
    '}',
    '.aw-eclipse-head {',
    '  display: flex; justify-content: space-between; align-items: center; gap: 8px;',
    '}',
    '.aw-eclipse-title {',
    '  font-weight: 600; font-size: 11px; text-transform: uppercase;',
    '  letter-spacing: 0.06em; color: #f59e0b;',
    '}',
    '.aw-eclipse-toggle {',
    '  background: rgba(30,41,59,0.88); color: #cbd5e1;',
    '  border: 1px solid rgba(148,163,184,0.34); border-radius: 5px;',
    '  padding: 2px 7px; font: 11px/1.25 ui-monospace, SFMono-Regular, Menlo, monospace;',
    '  cursor: pointer; transition: border-color 140ms ease, color 140ms ease;',
    '}',
    '.aw-eclipse-toggle:hover { border-color: #38bdf8; color: #f8fafc; }',
    '.aw-eclipse-toggle:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }',
    '.aw-eclipse-body { display: flex; align-items: center; gap: 10px; }',
    '.aw-eclipse-svg { width: 88px; height: 88px; flex: 0 0 88px; display: block; }',
    '.aw-eclipse-stats { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 3px; }',
    '.aw-eclipse-badge {',
    '  display: inline-flex; align-items: center; justify-content: space-between; gap: 6px;',
    '  padding: 3px 7px; border-radius: 6px; font-size: 11px; font-weight: 600;',
    '  background: rgba(30,41,59,0.92); border: 1px solid rgba(148,163,184,0.28);',
    '  color: #f8fafc;',
    '}',
    '.aw-eclipse-badge[data-phase="eclipse"], .aw-eclipse-badge[data-phase="terminator"] {',
    '  background: rgba(15,23,42,0.96); border-color: rgba(129,140,248,0.65); color: #c7d2fe;',
    '}',
    '.aw-eclipse-badge[data-phase="penumbra-ingress"], .aw-eclipse-badge[data-phase="penumbra-egress"] {',
    '  background: rgba(69,26,3,0.72); border-color: rgba(251,191,36,0.62); color: #fde68a;',
    '}',
    '.aw-eclipse-badge-timer {',
    '  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;',
    '  font-variant-numeric: tabular-nums;',
    '}',
    '.aw-eclipse-row { display: flex; justify-content: space-between; gap: 6px; font-size: 11px; color: #94a3b8; }',
    '.aw-eclipse-val { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-variant-numeric: tabular-nums; color: #f8fafc; }',
    '.aw-eclipse-alert {',
    '  min-height: 15px; font-size: 11px; font-weight: 500; color: #fcd34d;',
    '}',
    '@media (prefers-reduced-motion: reduce) {',
    '  .aw-eclipse-watch, .aw-eclipse-toggle, .aw-eclipse-orbit-rot {',
    '    transition: none; animation: none;',
    '  }',
    '}',
    '@media (forced-colors: active) {',
    '  .aw-eclipse-watch {',
    '    background: Canvas; color: CanvasText; border-color: CanvasText; backdrop-filter: none;',
    '  }',
    '  .aw-eclipse-title, .aw-eclipse-row, .aw-eclipse-val, .aw-eclipse-alert { color: CanvasText; }',
    '  .aw-eclipse-badge {',
    '    background: Canvas; color: CanvasText; border-color: Highlight;',
    '  }',
    '  .aw-eclipse-toggle {',
    '    background: ButtonFace; color: ButtonText; border-color: ButtonBorder;',
    '  }',
    '  .aw-eclipse-toggle:focus-visible { outline: 2px solid Highlight; }',
    '  .aw-eclipse-svg circle, .aw-eclipse-svg path, .aw-eclipse-svg line {',
    '    forced-color-adjust: auto;',
    '  }',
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

function describeArcPath(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number,
): string {
  const sRad = startDeg * DEG_TO_RAD;
  const eRad = endDeg * DEG_TO_RAD;
  const x1 = cx + r * dcos(sRad);
  const y1 = cy + r * dsin(sRad);
  const x2 = cx + r * dcos(eRad);
  const y2 = cy + r * dsin(eRad);
  const spanDeg = endDeg - startDeg;
  const largeArc = spanDeg > 180 ? 1 : 0;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${x2.toFixed(2)} ${y2.toFixed(2)}`;
}

/**
 * Mounts the Shadow-Square Eclipse & Solar-Day HUD pill cleanly into `.aw-area.aw-bottom-right`
 * (or `doc.body` fallback until `.aw-ui` appears) without `innerHTML` or `!important`.
 */
export function createEclipseWatchUi(opts: CreateEclipseWatchUiOptions): EclipseWatchUi {
  const { doc, onToggle } = opts;
  let currentVisible = opts.initialVisible;
  let destroyed = false;
  let lastPlateSignature = '';
  let lastAlertKey = '';

  const styleEl = ensureStyle(doc);

  const root = doc.createElement('aside');
  root.className = 'aw-eclipse-watch';
  root.setAttribute('data-panel', 'eclipse-watch');
  root.setAttribute('aria-label', 'Shadow-Square Eclipse and Solar-Day Predictor');
  root.hidden = !currentVisible;

  // Keep Space/Enter/WASD inside the widget from bubbling to game jump/movement while letting
  // Escape and Shift+I pass through cleanly.
  const onRootKeyDown = (e: KeyboardEvent): void => {
    const isEsc = e.code === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    const isToggle = e.code === 'KeyI' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!isEsc && !isToggle) {
      e.stopPropagation();
    }
  };
  root.addEventListener('keydown', onRootKeyDown);

  const head = doc.createElement('div');
  head.className = 'aw-eclipse-head';
  const title = doc.createElement('span');
  title.className = 'aw-eclipse-title';
  title.textContent = 'Eclipse Watch';

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-eclipse-toggle';
  toggleBtn.setAttribute('aria-label', 'Hide Eclipse Watch (Shift+I)');
  toggleBtn.textContent = 'Shift+I';
  toggleBtn.addEventListener('click', onToggle);
  head.append(title, toggleBtn);

  const body = doc.createElement('div');
  body.className = 'aw-eclipse-body';

  // Ring-Orbit SVG mini-diagram built purely via createElementNS (0 innerHTML).
  const svg = createSvgEl(doc, 'svg', {
    viewBox: '0 0 88 88',
    class: 'aw-eclipse-svg',
    role: 'img',
    'aria-label': 'Ring-orbit solar eclipse diagram',
  });

  const outerRing = createSvgEl(doc, 'circle', {
    cx: String(ORBIT_CENTER),
    cy: String(ORBIT_CENTER),
    r: String(OUTER_RING_R),
    fill: 'none',
    stroke: '#334155',
    'stroke-width': '3',
  });
  const plateOrbitGuide = createSvgEl(doc, 'circle', {
    cx: String(ORBIT_CENTER),
    cy: String(ORBIT_CENTER),
    r: String(PLATE_ORBIT_R),
    fill: 'none',
    stroke: '#475569',
    'stroke-width': '1',
    'stroke-dasharray': '2 3',
  });
  const platesGroup = createSvgEl(doc, 'g', {
    class: 'aw-eclipse-orbit-rot',
    'data-role': 'plate-ring',
  });
  const sightLine = createSvgEl(doc, 'line', {
    x1: String(ORBIT_CENTER),
    y1: String(ORBIT_CENTER),
    x2: String(ORBIT_CENTER),
    y2: String(ORBIT_CENTER - OUTER_RING_R),
    stroke: '#fbbf24',
    'stroke-width': '1.2',
    'stroke-opacity': '0.45',
  });
  const starDisc = createSvgEl(doc, 'circle', {
    cx: String(ORBIT_CENTER),
    cy: String(ORBIT_CENTER),
    r: '5.5',
    fill: '#fde047',
  });
  const playerMarker = createSvgEl(doc, 'circle', {
    cx: String(ORBIT_CENTER),
    cy: String(ORBIT_CENTER - OUTER_RING_R),
    r: '3.5',
    fill: '#38bdf8',
    stroke: '#0f172a',
    'stroke-width': '1',
  });
  const archMarker = createSvgEl(doc, 'circle', {
    cx: String(ORBIT_CENTER),
    cy: String(ORBIT_CENTER + OUTER_RING_R),
    r: '3',
    fill: '#f8fafc',
    stroke: '#0f172a',
    'stroke-width': '1',
  });
  svg.append(
    outerRing,
    plateOrbitGuide,
    platesGroup,
    sightLine,
    starDisc,
    playerMarker,
    archMarker,
  );

  const stats = doc.createElement('div');
  stats.className = 'aw-eclipse-stats';

  const badge = doc.createElement('div');
  badge.className = 'aw-eclipse-badge';
  badge.setAttribute('data-role', 'countdown-badge');
  badge.setAttribute('data-phase', 'sunlit');
  const phaseTextEl = doc.createElement('span');
  phaseTextEl.textContent = 'Sunlit';
  const badgeTimerEl = doc.createElement('span');
  badgeTimerEl.className = 'aw-eclipse-badge-timer';
  badgeTimerEl.textContent = 'T-00:00';
  badge.append(phaseTextEl, badgeTimerEl);
  stats.append(badge);

  const addStatRow = (label: string): HTMLElement => {
    const row = doc.createElement('div');
    row.className = 'aw-eclipse-row';
    const k = doc.createElement('span');
    k.textContent = label;
    const v = doc.createElement('span');
    v.className = 'aw-eclipse-val';
    v.textContent = '—';
    row.append(k, v);
    stats.append(row);
    return v;
  };

  const ingressValEl = addStatRow('Ingress / Egress');
  const noonValEl = addStatRow('Solar Noon');
  const spanArchValEl = addStatRow('Span / Arch');

  body.append(svg, stats);

  const alertEl = doc.createElement('div');
  alertEl.className = 'aw-eclipse-alert';
  alertEl.setAttribute('data-role', 'penumbra-alert');
  alertEl.setAttribute('aria-live', 'polite');

  root.append(head, body, alertEl);

  let mountObserver: MutationObserver | null = null;

  const attachToArea = (): boolean => {
    const area = doc.querySelector?.('.aw-area.aw-bottom-right');
    if (!area) return false;
    root.classList.add('aw-eclipse-watch-hosted');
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

  function rebuildPlatesSvg(pred: EclipsePrediction): void {
    const count =
      pred.scheme === 'squares' && pred.shadowSquareCount > 0
        ? Math.min(MAX_VISUAL_PLATES, Math.max(1, Math.round(pred.shadowSquareCount)))
        : 1;
    const spanDeg =
      pred.scheme === 'squares' && pred.shadowSquareSpanDeg > 0
        ? Math.max(4, Math.min(360 / count - 2, pred.shadowSquareSpanDeg))
        : pred.shadowDutyCycle > 0
          ? Math.max(16, Math.min(260, pred.shadowDutyCycle * 360))
          : 120;
    const sig = `${pred.scheme}:${count}:${spanDeg.toFixed(1)}`;
    if (sig === lastPlateSignature) return;
    lastPlateSignature = sig;

    while (platesGroup.firstChild) {
      platesGroup.removeChild(platesGroup.firstChild);
    }

    plateOrbitGuide.setAttribute('stroke-opacity', pred.scheme === 'squares' ? '0.8' : '0.35');

    const stepDeg = 360 / count;
    const halfArc = 0.5 * spanDeg;
    for (let i = 0; i < count; i++) {
      // Plate #0 centered at -90 deg (directly between star and player at zenith).
      const centerDeg = -90 + i * stepDeg;
      const arc = createSvgEl(doc, 'path', {
        d: describeArcPath(
          ORBIT_CENTER,
          ORBIT_CENTER,
          PLATE_ORBIT_R,
          centerDeg - halfArc,
          centerDeg + halfArc,
        ),
        fill: 'none',
        stroke: pred.scheme === 'squares' ? '#94a3b8' : '#64748b',
        'stroke-width': pred.scheme === 'squares' ? '3.5' : '2.5',
        'stroke-linecap': 'round',
      });
      platesGroup.append(arc);
    }
  }

  function update(pred: EclipsePrediction, visible: boolean): void {
    if (destroyed) return;
    currentVisible = visible;
    root.hidden = !visible;
    root.setAttribute('data-warning', pred.penumbraWarning ? '1' : '0');

    rebuildPlatesSvg(pred);

    // Rotate plate ring / terminator so f = 0 places plate #0 between star and zenith player.
    const signedSlot = pred.dayFraction >= 0.5 ? pred.dayFraction - 1 : pred.dayFraction;
    const visualCount =
      pred.scheme === 'squares' && pred.shadowSquareCount > 0
        ? Math.min(MAX_VISUAL_PLATES, Math.max(1, Math.round(pred.shadowSquareCount)))
        : 1;
    const rotDeg = signedSlot * (360 / visualCount);
    platesGroup.setAttribute(
      'transform',
      `rotate(${rotDeg.toFixed(2)} ${ORBIT_CENTER} ${ORBIT_CENTER})`,
    );

    // Tint star sightline and opposite arch dot by live sunVisible & archBrightness.
    sightLine.setAttribute('stroke-opacity', (0.12 + 0.78 * pred.sunVisible).toFixed(2));
    starDisc.setAttribute('opacity', (0.3 + 0.7 * pred.sunVisible).toFixed(2));
    const archTone = Math.round(55 + 195 * pred.archBrightness);
    archMarker.setAttribute(
      'fill',
      `rgb(${archTone}, ${archTone}, ${Math.min(255, archTone + 10)})`,
    );

    badge.setAttribute('data-phase', pred.phase);
    phaseTextEl.textContent = pred.phaseLabel;

    const inDarkWindow =
      pred.phase === 'penumbra-ingress' ||
      pred.phase === 'eclipse' ||
      pred.phase === 'penumbra-egress' ||
      pred.phase === 'terminator';
    badgeTimerEl.textContent = inDarkWindow
      ? `Out ${formatCountdownS(pred.nextEgressS)}`
      : formatCountdownS(pred.nextIngressS);

    ingressValEl.textContent = `${formatCountdownS(pred.nextIngressS)} / ${formatCountdownS(pred.nextEgressS)}`;
    noonValEl.textContent = pred.phase === 'noon' ? 'Overhead' : formatCountdownS(pred.nextNoonS);

    const archPct = Math.round(pred.archBrightness * 100);
    const spanText =
      pred.scheme === 'squares' ? `${pred.shadowSquareSpanDeg.toFixed(1)}°` : pred.scheme;
    spanArchValEl.textContent = `${spanText} · ${archPct}%`;

    // Update polite aria-live alert ONLY on meaningful state transitions.
    let alertKey = 'clear';
    let alertText = '';
    if (pred.phase === 'eclipse') {
      alertKey = 'eclipse';
      alertText = `Shadow-Square Eclipse totality · egress in ${formatCountdownS(pred.nextEgressS)}`;
    } else if (pred.phase === 'terminator') {
      alertKey = 'terminator';
      alertText = `Solar terminator active · daylight in ${formatCountdownS(pred.nextEgressS)}`;
    } else if (pred.phase === 'penumbra-ingress') {
      alertKey = 'ingress';
      alertText = `Penumbra ingress · full shadow approaching`;
    } else if (pred.penumbraWarning) {
      alertKey = 'warning';
      alertText = `Penumbra approaching in ${Math.ceil(pred.nextIngressS)}s`;
    }

    if (alertKey !== lastAlertKey) {
      lastAlertKey = alertKey;
      alertEl.textContent = alertText;
    }
  }

  return {
    root,
    update,
    setVisible(visible: boolean) {
      if (destroyed) return;
      currentVisible = visible;
      root.hidden = !visible;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      mountObserver?.disconnect();
      mountObserver = null;
      root.removeEventListener('keydown', onRootKeyDown);
      toggleBtn.removeEventListener('click', onToggle);
      root.remove();
      styleEl?.remove();
    },
  };
}
