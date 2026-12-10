// Accessible #5106 Flythrough Tours HUD + safe `createElementNS` SVG loop diagram (#2330).
// Zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, full forced-colors & Clean View support.
import {
  CURATED_TOUR_ROUTES,
  formatTourDistanceM,
  routePointPolar,
  TOUR_SPEEDS,
  type TourPlaybackState,
  type TourRouteId,
  type TourSpeed,
} from './model.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-flythrough-tours-style';
const styleRefCounts = new WeakMap<Document, number>();

export const FLYTHROUGH_TOURS_CSS = `
.aw-flythrough-tours {
  position: fixed;
  top: 64px;
  left: 16px;
  right: auto;
  bottom: auto;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(328px, calc(100dvw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(9, 14, 24, 0.86);
  color: #edf2ff;
  border: 1px solid rgba(52, 211, 153, 0.34);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font: 12px/1.38 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
  user-select: none;
}
.aw-flythrough-tours[data-open="true"],
.aw-flythrough-tours:has([data-open="true"]),
.aw-flythrough-tours:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-flythrough-tours[data-open='false'] .aw-ft-body,
.aw-flythrough-tours[data-open='false'] .aw-ft-status {
  display: none;
}
.aw-ft-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-ft-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #6ee7b7;
}
.aw-ft-btn {
  appearance: none;
  border: 1px solid rgba(52, 211, 153, 0.42);
  background: rgba(52, 211, 153, 0.14);
  color: #d1fae5;
  border-radius: 999px;
  padding: 3px 9px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-ft-btn:hover {
  background: rgba(52, 211, 153, 0.28);
}
.aw-ft-btn:focus-visible {
  outline: 2px solid #34d399;
  outline-offset: 2px;
}
.aw-ft-btn[aria-expanded='false'] {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.32);
  color: #cbd5e1;
}
.aw-ft-btn[aria-pressed='true'] {
  background: rgba(52, 211, 153, 0.32);
  border-color: rgba(110, 231, 183, 0.72);
  color: #ecfdf5;
}
.aw-ft-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
.aw-ft-routes,
.aw-ft-controls {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
}
.aw-ft-main {
  display: grid;
  grid-template-columns: 76px 1fr;
  gap: 10px;
  align-items: center;
}
.aw-ft-svg {
  width: 76px;
  height: 76px;
  display: block;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-ft-info {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}
.aw-ft-stop-name {
  font-size: 12px;
  font-weight: 700;
  color: #f8fafc;
}
.aw-ft-stop-caption {
  font-size: 11px;
  color: #94a3b8;
}
.aw-ft-meta {
  font-size: 11px;
  color: #cbd5e1;
}
.aw-ft-status {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 11px;
  color: #e2e8f0;
}
html.aw-clean .aw-flythrough-tours,
body.aw-clean .aw-flythrough-tours,
.aw-clean .aw-flythrough-tours,
.aw-ui.aw-clean .aw-flythrough-tours,
body:has(.aw-ui.aw-clean) .aw-flythrough-tours {
  display: none;
}
@media (prefers-reduced-motion: reduce) {
  .aw-flythrough-tours,
  .aw-ft-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-flythrough-tours {
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }
  .aw-ft-title,
  .aw-ft-stop-name,
  .aw-ft-meta,
  .aw-ft-status {
    color: CanvasText;
  }
  .aw-ft-stop-caption {
    color: GrayText;
  }
  .aw-ft-btn,
  .aw-ft-btn:hover,
  .aw-ft-btn[aria-expanded='false'],
  .aw-ft-btn[aria-pressed='true'] {
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-ft-btn:focus-visible {
    outline: 2px solid Highlight;
  }
  .aw-ft-svg {
    background: Canvas;
    border: 1px solid CanvasText;
  }
}
`;

export interface FlythroughToursUiOptions {
  readonly doc?: Document;
  readonly initialOpen?: boolean;
  readonly onToggleOpen?: (open: boolean) => void;
  readonly onSelectRoute?: (routeId: TourRouteId) => void;
  readonly onTogglePlay?: () => void;
  readonly onSkipStop?: () => void;
  readonly onSelectSpeed?: (speed: TourSpeed) => void;
}

export interface FlythroughToursUiHandle {
  readonly root: HTMLElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  update(state: TourPlaybackState, statusNote?: string): void;
  destroy(): void;
}

function retainStyle(doc: Document): void {
  const prev = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prev + 1);
  if (typeof doc.getElementById === 'function' && doc.getElementById(STYLE_ID)) return;
  const target = doc.head ?? doc.documentElement ?? doc.body;
  if (!target || typeof doc.createElement !== 'function') return;
  const styleEl = doc.createElement('style');
  styleEl.id = STYLE_ID;
  styleEl.textContent = FLYTHROUGH_TOURS_CSS;
  target.appendChild(styleEl);
}

function releaseStyle(doc: Document): void {
  const prev = styleRefCounts.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next > 0) {
    styleRefCounts.set(doc, next);
    return;
  }
  styleRefCounts.delete(doc);
  if (typeof doc.getElementById === 'function') {
    const existing = doc.getElementById(STYLE_ID);
    existing?.remove?.();
  }
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
): SVGElementTagNameMap[K] {
  const el =
    typeof doc.createElementNS === 'function'
      ? (doc.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[K])
      : (doc.createElement(tag) as unknown as SVGElementTagNameMap[K]);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, v);
  }
  return el;
}

export function createFlythroughToursUi(
  options: FlythroughToursUiOptions = {},
): FlythroughToursUiHandle {
  const doc = options.doc ?? document;
  retainStyle(doc);

  let open = options.initialOpen ?? true;
  let destroyed = false;

  const root = doc.createElement('section');
  root.className = 'aw-flythrough-tours';
  root.setAttribute('aria-label', 'Flythrough Tours Sightseeing Controller');
  root.setAttribute('data-open', open ? 'true' : 'false');

  const head = doc.createElement('div');
  head.className = 'aw-ft-head';

  const title = doc.createElement('h2');
  title.className = 'aw-ft-title';
  title.textContent = 'Flythrough Tours';

  const toggleBtn = doc.createElement('button');
  toggleBtn.type = 'button';
  toggleBtn.className = 'aw-ft-btn aw-ft-toggle';
  const syncOpenUi = (): void => {
    root.setAttribute('data-open', open ? 'true' : 'false');
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggleBtn.setAttribute(
      'aria-label',
      open ? 'Collapse Flythrough Tours' : 'Expand Flythrough Tours',
    );
    toggleBtn.textContent = open ? 'Shift+Z' : 'Tours · Shift+Z';
  };
  syncOpenUi();

  const onToggleClick = (): void => {
    if (destroyed) return;
    open = !open;
    syncOpenUi();
    options.onToggleOpen?.(open);
  };
  toggleBtn.addEventListener('click', onToggleClick);
  head.append(title, toggleBtn);

  const body = doc.createElement('div');
  body.className = 'aw-ft-body';

  const routesRow = doc.createElement('div');
  routesRow.className = 'aw-ft-routes';
  const routeButtons = new Map<TourRouteId, { btn: HTMLButtonElement; handler: () => void }>();
  for (const route of CURATED_TOUR_ROUTES) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-ft-btn aw-ft-route';
    btn.textContent = route.shortLabel;
    btn.setAttribute('aria-pressed', 'false');
    btn.setAttribute('aria-label', `Select ${route.title}`);
    const handler = (): void => {
      if (destroyed) return;
      options.onSelectRoute?.(route.id);
    };
    btn.addEventListener('click', handler);
    routeButtons.set(route.id, { btn, handler });
    routesRow.append(btn);
  }

  const mainRow = doc.createElement('div');
  mainRow.className = 'aw-ft-main';

  const CX = 38;
  const CY = 38;
  const LOOP_R = 26;
  const svg = svgEl(doc, 'svg', {
    class: 'aw-ft-svg',
    viewBox: '0 0 76 76',
    role: 'img',
    'aria-label': 'Sightseeing loop waypoint progress',
  });
  const trackCircle = svgEl(doc, 'circle', {
    cx: String(CX),
    cy: String(CY),
    r: String(LOOP_R),
    fill: 'none',
    stroke: '#334155',
    'stroke-width': '2',
  });
  svg.append(trackCircle);

  const stopDots: SVGCircleElement[] = [];
  for (let i = 0; i < 4; i++) {
    const pt = routePointPolar(CX, CY, LOOP_R, (i * Math.PI) / 2);
    const dot = svgEl(doc, 'circle', {
      cx: pt.x.toFixed(1),
      cy: pt.y.toFixed(1),
      r: '3.2',
      fill: '#64748b',
    });
    stopDots.push(dot);
    svg.append(dot);
  }
  const craftDot = svgEl(doc, 'circle', {
    cx: String(CX),
    cy: String(CY - LOOP_R),
    r: '4.5',
    fill: '#34d399',
    stroke: '#ecfdf5',
    'stroke-width': '1.2',
  });
  svg.append(craftDot);

  const infoCol = doc.createElement('div');
  infoCol.className = 'aw-ft-info';
  const stopNameEl = doc.createElement('div');
  stopNameEl.className = 'aw-ft-stop-name';
  stopNameEl.textContent = 'Ready';
  const stopCaptionEl = doc.createElement('div');
  stopCaptionEl.className = 'aw-ft-stop-caption';
  stopCaptionEl.textContent = 'Select a tour loop or press Play.';
  const metaEl = doc.createElement('div');
  metaEl.className = 'aw-ft-meta';
  metaEl.textContent = '--';
  infoCol.append(stopNameEl, stopCaptionEl, metaEl);
  mainRow.append(svg, infoCol);

  const controlsRow = doc.createElement('div');
  controlsRow.className = 'aw-ft-controls';

  const playBtn = doc.createElement('button');
  playBtn.type = 'button';
  playBtn.className = 'aw-ft-btn aw-ft-play';
  playBtn.setAttribute('aria-pressed', 'false');
  playBtn.textContent = 'Play';
  const onPlayClick = (): void => {
    if (destroyed) return;
    options.onTogglePlay?.();
  };
  playBtn.addEventListener('click', onPlayClick);

  const skipBtn = doc.createElement('button');
  skipBtn.type = 'button';
  skipBtn.className = 'aw-ft-btn aw-ft-skip';
  skipBtn.textContent = 'Skip';
  const onSkipClick = (): void => {
    if (destroyed) return;
    options.onSkipStop?.();
  };
  skipBtn.addEventListener('click', onSkipClick);

  controlsRow.append(playBtn, skipBtn);

  const speedButtons = new Map<TourSpeed, { btn: HTMLButtonElement; handler: () => void }>();
  for (const speed of TOUR_SPEEDS) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-ft-btn aw-ft-speed';
    btn.textContent = `${speed}x`;
    btn.setAttribute('aria-pressed', speed === 1 ? 'true' : 'false');
    btn.setAttribute('aria-label', `Set tour speed ${speed}x`);
    const handler = (): void => {
      if (destroyed) return;
      options.onSelectSpeed?.(speed);
    };
    btn.addEventListener('click', handler);
    speedButtons.set(speed, { btn, handler });
    controlsRow.append(btn);
  }

  body.append(routesRow, mainRow, controlsRow);

  const statusEl = doc.createElement('div');
  statusEl.className = 'aw-ft-status';
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  statusEl.textContent = 'Paused · Ready for sightseeing flight.';

  root.append(head, body, statusEl);
  const host = doc.body ?? doc.documentElement;
  host?.appendChild?.(root);

  return {
    root,
    isOpen: () => open,
    setOpen(next) {
      if (destroyed) return;
      const clean = Boolean(next);
      if (open === clean) return;
      open = clean;
      syncOpenUi();
    },
    update(state, statusNote) {
      if (destroyed) return;
      for (const [id, entry] of routeButtons) {
        entry.btn.setAttribute('aria-pressed', id === state.route.id ? 'true' : 'false');
      }
      for (const [spd, entry] of speedButtons) {
        entry.btn.setAttribute('aria-pressed', spd === state.speed ? 'true' : 'false');
      }
      playBtn.setAttribute('aria-pressed', state.playing ? 'true' : 'false');
      playBtn.textContent = state.playing ? 'Pause' : 'Play';

      const stopCount = Math.max(1, state.route.stops.length);
      const frac = (state.legIndex + state.legProgress) / stopCount;
      const craftPt = routePointPolar(CX, CY, LOOP_R, frac * Math.PI * 2);
      craftDot.setAttribute('cx', craftPt.x.toFixed(1));
      craftDot.setAttribute('cy', craftPt.y.toFixed(1));
      craftDot.setAttribute('fill', state.playing ? '#34d399' : '#94a3b8');

      for (let i = 0; i < stopDots.length; i++) {
        const dot = stopDots[i];
        if (!dot) continue;
        dot.setAttribute('fill', i === state.legIndex ? '#6ee7b7' : '#64748b');
      }

      stopNameEl.textContent = `${state.activeStop.name} (${state.legIndex + 1}/${stopCount})`;
      stopCaptionEl.textContent = state.activeStop.caption;
      metaEl.textContent = `${state.route.title} · ${formatTourDistanceM(state.route.totalDistanceM)} · ${state.speed}x`;

      if (statusNote) {
        statusEl.textContent = statusNote;
      } else if (state.playing) {
        statusEl.textContent = `Flying -> ${state.nextStop.name} (${Math.round(state.legProgress * 100)}%)`;
      } else if (state.pauseReason === 'manual-input') {
        statusEl.textContent = 'Yielded to manual flight controls.';
      } else if (state.pauseReason === 'shared-world') {
        statusEl.textContent = '/w/ shared world: route preview only.';
      } else {
        statusEl.textContent = `Paused at ${state.activeStop.name}.`;
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
      playBtn.removeEventListener('click', onPlayClick);
      skipBtn.removeEventListener('click', onSkipClick);
      for (const entry of routeButtons.values()) {
        entry.btn.removeEventListener('click', entry.handler);
      }
      for (const entry of speedButtons.values()) {
        entry.btn.removeEventListener('click', entry.handler);
      }
      root.remove?.();
      releaseStyle(doc);
    },
  };
}
