// #5106-compliant Arch Astronomy Lens HUD widget (issue #736).
// Zero `innerHTML`, zero `!important`, safe `createElementNS` SVG Ring-Cross-Section diagram,
// drawer `keydown` `stopPropagation()` boundary (allowing Escape & Shift+X), `:focus-visible`,
// `prefers-reduced-motion`, `forced-colors`, and `.aw-ui.aw-clean` Clean View hiding.

import { clamp, dcos, dsin } from '@arcward/detmath';
import type { ArchAstronomySnapshot, SpeedProfileId } from './physics.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-arch-lens-style';

export interface ArchLensUi {
  readonly root: HTMLElement;
  update(
    snap: ArchAstronomySnapshot,
    visible: boolean,
    collapsed: boolean,
    profile: SpeedProfileId,
  ): void;
  setVisible(visible: boolean, collapsed: boolean): void;
  destroy(): void;
}

export interface CreateArchLensUiOptions {
  readonly doc: Document;
  readonly initialVisible: boolean;
  readonly initialCollapsed: boolean;
  readonly initialProfile: SpeedProfileId;
  readonly onToggleVisible: () => void;
  readonly onToggleCollapsed: () => void;
  readonly onSelectProfile: (id: SpeedProfileId) => void;
}

/** Formats metres concisely across m, km, and million km (M km). */
export function formatArchDistance(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '—';
  if (meters >= 1e9) return `${(meters / 1e9).toFixed(2)} M km`;
  if (meters >= 1e6) return `${(meters / 1e6).toFixed(0)}k km`;
  if (meters >= 1000) return `${(meters / 1000).toFixed(1)} km`;
  return `${meters.toFixed(1)} m`;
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
    '.aw-arch-lens {',
    '  position: fixed; left: 16px; bottom: 72px; z-index: 25;',
    '  display: flex; flex-direction: column; gap: 6px;',
    '  min-width: 268px; max-width: 316px; padding: 10px 12px;',
    '  border-radius: 10px; border: 1px solid rgba(148,163,184,0.3);',
    '  background: rgba(10,14,22,0.88); color: #e2e8f0;',
    '  backdrop-filter: blur(8px); font: 12px/1.38 system-ui, -apple-system, sans-serif;',
    '  pointer-events: auto; user-select: none;',
    '  transition: border-color 150ms ease, opacity 150ms ease;',
    '}',
    '.aw-arch-lens.aw-arch-lens-hosted {',
    '  position: static; flex: 0 0 auto; z-index: auto;',
    '}',
    '.aw-arch-lens[hidden],',
    '.aw-clean .aw-arch-lens,',
    'html.aw-clean .aw-arch-lens,',
    '.aw-ui.aw-clean .aw-arch-lens,',
    '.aw-ui.aw-clean .aw-arch-lens.aw-arch-lens-hosted,',
    'body:has(.aw-ui.aw-clean) .aw-arch-lens,',
    'body:has(.aw-ui.aw-clean) .aw-arch-lens.aw-arch-lens-hosted {',
    '  display: none;',
    '}',
    '.aw-arch-head {',
    '  display: flex; align-items: center; justify-content: space-between; gap: 6px;',
    '}',
    '.aw-arch-title {',
    '  font-weight: 600; font-size: 11px; text-transform: uppercase;',
    '  letter-spacing: 0.06em; color: #38bdf8;',
    '}',
    '.aw-arch-actions { display: inline-flex; gap: 4px; align-items: center; }',
    '.aw-arch-btn {',
    '  appearance: none; background: rgba(30,41,59,0.88); color: #cbd5e1;',
    '  border: 1px solid rgba(148,163,184,0.34); border-radius: 5px;',
    '  padding: 2px 7px; font: 11px/1.25 system-ui, -apple-system, sans-serif;',
    '  cursor: pointer; transition: border-color 140ms ease, background-color 140ms ease;',
    '}',
    '.aw-arch-btn[aria-pressed="true"] {',
    '  background: rgba(56,189,248,0.22); border-color: #38bdf8; color: #f8fafc; font-weight: 600;',
    '}',
    '.aw-arch-btn:hover { border-color: #38bdf8; color: #f8fafc; }',
    '.aw-arch-btn:focus-visible { outline: 2px solid #38bdf8; outline-offset: 2px; }',
    '.aw-arch-body { display: flex; flex-direction: column; gap: 6px; }',
    '.aw-arch-body[hidden] { display: none; }',
    '.aw-arch-diagram-row { display: flex; align-items: center; gap: 10px; }',
    '.aw-arch-svg { width: 112px; height: 72px; flex: 0 0 112px; display: block; }',
    '.aw-arch-kpis { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 2px; }',
    '.aw-arch-row { display: flex; justify-content: space-between; gap: 6px; font-size: 11px; color: #94a3b8; }',
    '.aw-arch-val {',
    '  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;',
    '  font-variant-numeric: tabular-nums; color: #f8fafc;',
    '}',
    '.aw-arch-profiles { display: flex; gap: 4px; }',
    '.aw-arch-profiles .aw-arch-btn { flex: 1; text-align: center; }',
    '@media (prefers-reduced-motion: reduce) {',
    '  .aw-arch-lens, .aw-arch-btn { transition: none; animation: none; }',
    '}',
    '@media (forced-colors: active) {',
    '  .aw-arch-lens {',
    '    background: Canvas; color: CanvasText; border: 1px solid CanvasText; backdrop-filter: none;',
    '  }',
    '  .aw-arch-title, .aw-arch-row, .aw-arch-val { color: CanvasText; }',
    '  .aw-arch-btn {',
    '    background: ButtonFace; color: ButtonText; border: 1px solid ButtonBorder;',
    '  }',
    '  .aw-arch-btn[aria-pressed="true"] {',
    '    background: Highlight; color: HighlightText; border-color: Highlight;',
    '  }',
    '  .aw-arch-btn:focus-visible { outline: 2px solid Highlight; outline-offset: 2px; }',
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
 * Mounts the Arch Astronomy Lens HUD with a Ring-Cross-Section SVG diagram and `keydown` boundary.
 */
export function createArchLensUi(opts: CreateArchLensUiOptions): ArchLensUi {
  const { doc, onToggleVisible, onToggleCollapsed, onSelectProfile } = opts;
  let destroyed = false;

  const styleEl = ensureStyle(doc);

  const root = doc.createElement('aside');
  root.className = 'aw-arch-lens';
  root.setAttribute('data-panel', 'arch-lens');
  root.setAttribute('aria-label', 'Ringworld Arch Astronomy Lens');
  root.hidden = !opts.initialVisible;

  // Isolate non-escape/non-Shift+X keydowns inside interactive buttons from leaking to window/game input.
  const onDrawerKeyDown = (e: KeyboardEvent): void => {
    const isEsc = e.code === 'Escape' && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    const isToggle = e.code === 'KeyX' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (!isEsc && !isToggle) {
      e.stopPropagation();
    }
  };
  root.addEventListener('keydown', onDrawerKeyDown);

  const head = doc.createElement('div');
  head.className = 'aw-arch-head';
  const title = doc.createElement('span');
  title.className = 'aw-arch-title';
  title.textContent = 'Arch Lens';

  const actions = doc.createElement('div');
  actions.className = 'aw-arch-actions';
  const collapseBtn = doc.createElement('button');
  collapseBtn.type = 'button';
  collapseBtn.className = 'aw-arch-btn';
  collapseBtn.setAttribute('aria-expanded', opts.initialCollapsed ? 'false' : 'true');
  collapseBtn.textContent = opts.initialCollapsed ? 'Expand' : 'Compact';
  collapseBtn.addEventListener('click', onToggleCollapsed);

  const hideBtn = doc.createElement('button');
  hideBtn.type = 'button';
  hideBtn.className = 'aw-arch-btn';
  hideBtn.setAttribute('aria-label', 'Hide Arch Astronomy Lens (Shift+X)');
  hideBtn.textContent = 'Shift+X';
  hideBtn.addEventListener('click', onToggleVisible);
  actions.append(collapseBtn, hideBtn);
  head.append(title, actions);

  const body = doc.createElement('div');
  body.className = 'aw-arch-body';
  body.hidden = opts.initialCollapsed;

  // Ring-Cross-Section SVG mini-diagram (112x72): Ring section U-wall to U-wall + overhead zenith arch + star.
  const diagramRow = doc.createElement('div');
  diagramRow.className = 'aw-arch-diagram-row';

  const svg = createSvgEl(doc, 'svg', {
    viewBox: '0 0 112 72',
    class: 'aw-arch-svg',
    role: 'img',
    'aria-label': 'Ringworld cross-section and overhead arch geometry diagram',
  });
  const atmoBand = createSvgEl(doc, 'path', {
    d: 'M 14 54 Q 56 60 98 54 L 98 62 Q 56 68 14 62 Z',
    fill: 'rgba(56,189,248,0.22)',
  });
  const floorArc = createSvgEl(doc, 'path', {
    d: 'M 14 62 Q 56 68 98 62',
    fill: 'none',
    stroke: '#64748b',
    'stroke-width': '2.5',
    'stroke-linecap': 'round',
  });
  const westWall = createSvgEl(doc, 'line', {
    x1: '14',
    y1: '40',
    x2: '14',
    y2: '62',
    stroke: '#94a3b8',
    'stroke-width': '2.5',
    'stroke-linecap': 'round',
  });
  const eastWall = createSvgEl(doc, 'line', {
    x1: '98',
    y1: '40',
    x2: '98',
    y2: '62',
    stroke: '#94a3b8',
    'stroke-width': '2.5',
    'stroke-linecap': 'round',
  });
  const archSpan = createSvgEl(doc, 'line', {
    x1: '44',
    y1: '10',
    x2: '68',
    y2: '10',
    stroke: '#e2e8f0',
    'stroke-width': '3',
    'stroke-linecap': 'round',
  });
  const starDot = createSvgEl(doc, 'circle', {
    cx: '56',
    cy: '28',
    r: '3.5',
    fill: '#fde047',
  });
  const sightRay = createSvgEl(doc, 'line', {
    x1: '56',
    y1: '62',
    x2: '56',
    y2: '12',
    stroke: '#38bdf8',
    'stroke-width': '1.2',
    'stroke-dasharray': '2 2',
  });
  const playerDot = createSvgEl(doc, 'circle', {
    cx: '56',
    cy: '62',
    r: '3.5',
    fill: '#38bdf8',
    stroke: '#0f172a',
    'stroke-width': '1',
  });
  svg.append(atmoBand, floorArc, westWall, eastWall, archSpan, sightRay, starDot, playerDot);

  const kpis = doc.createElement('div');
  kpis.className = 'aw-arch-kpis';
  const addRow = (container: HTMLElement, label: string): HTMLElement => {
    const row = doc.createElement('div');
    row.className = 'aw-arch-row';
    const k = doc.createElement('span');
    k.textContent = label;
    const v = doc.createElement('span');
    v.className = 'aw-arch-val';
    v.textContent = '—';
    row.append(k, v);
    container.append(row);
    return v;
  };

  const zenithValEl = addRow(kpis, 'Zenith Arch');
  const spinValEl = addRow(kpis, 'Spin / Local g');
  const horizonValEl = addRow(kpis, 'Haze / 100km Rise');

  diagramRow.append(svg, kpis);
  body.append(diagramRow);

  const profilesRow = doc.createElement('div');
  profilesRow.className = 'aw-arch-profiles';
  profilesRow.setAttribute('role', 'group');
  profilesRow.setAttribute('aria-label', 'Coriolis speed profile');
  const profileButtons = new Map<SpeedProfileId, HTMLButtonElement>();
  const profileOrder: readonly { id: SpeedProfileId; label: string }[] = [
    { id: 'walk', label: 'Walk 5' },
    { id: 'flycycle', label: 'Fly 90' },
    { id: 'ship', label: 'Ship 600' },
  ];
  for (const p of profileOrder) {
    const btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'aw-arch-btn';
    btn.setAttribute('aria-pressed', p.id === opts.initialProfile ? 'true' : 'false');
    btn.textContent = p.label;
    btn.addEventListener('click', () => onSelectProfile(p.id));
    profileButtons.set(p.id, btn);
    profilesRow.append(btn);
  }
  body.append(profilesRow);

  const coriolisValEl = addRow(body, 'Coriolis (Spin / Anti / 2Ωv)');
  const atmoValEl = addRow(body, 'Scale H / Air / Rim');

  root.append(head, body);

  let mountObserver: MutationObserver | null = null;
  const attachToArea = (): boolean => {
    const area = doc.querySelector?.('.aw-area.aw-bottom-right');
    if (!area) return false;
    root.classList.add('aw-arch-lens-hosted');
    const notice = area.querySelector?.('[data-panel="telemetry-notice"]') ?? null;
    if (notice && typeof area.insertBefore === 'function') {
      area.insertBefore(root, notice);
    } else {
      area.appendChild(root);
    }
    return true;
  };

  if (doc.body && !attachToArea()) {
    doc.body.appendChild(root);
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

  function update(
    snap: ArchAstronomySnapshot,
    visible: boolean,
    collapsed: boolean,
    profile: SpeedProfileId,
  ): void {
    if (destroyed) return;
    root.hidden = !visible;
    body.hidden = collapsed;
    collapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    collapseBtn.textContent = collapsed ? 'Expand' : 'Compact';

    for (const [id, btn] of profileButtons) {
      btn.setAttribute('aria-pressed', id === profile ? 'true' : 'false');
    }

    // Update SVG cross-section: player lateral dot, zenith arch thickness, sight angle, and atmo band.
    const px = 56 + clamp(snap.lateralNorm, -1, 1) * 39;
    const py = 62 - clamp(snap.safeHM / Math.max(1, snap.rimWallHeightM), 0, 1) * 20;
    playerDot.setAttribute('cx', px.toFixed(1));
    playerDot.setAttribute('cy', py.toFixed(1));

    const visualArchHalfPx = clamp(snap.archZenithWidthDeg * 1.4, 2, 24);
    archSpan.setAttribute('x1', (56 - visualArchHalfPx).toFixed(1));
    archSpan.setAttribute('x2', (56 + visualArchHalfPx).toFixed(1));

    const elevRad = clamp(snap.archAtLook.elevationDeg * (Math.PI / 180), 0.05, 0.5 * Math.PI);
    const rayX = clamp(px + 34 * dcos(elevRad), 16, 96);
    const rayY = clamp(py - 46 * dsin(elevRad), 10, 56);
    sightRay.setAttribute('x1', px.toFixed(1));
    sightRay.setAttribute('y1', py.toFixed(1));
    sightRay.setAttribute('x2', rayX.toFixed(1));
    sightRay.setAttribute('y2', rayY.toFixed(1));

    const airRatio = clamp(snap.localAirDensity, 0.08, 1);
    atmoBand.setAttribute('fill-opacity', (0.25 + 0.55 * airRatio).toFixed(2));

    zenithValEl.textContent = `${snap.archZenithWidthDeg.toFixed(2)}° · ${formatArchDistance(snap.archZenithDistM)}`;
    const spinKmS = snap.spinSpeedMps / 1000;
    spinValEl.textContent = `${spinKmS.toFixed(1)} km/s · ${snap.localEffectiveG.toFixed(3)} g`;
    horizonValEl.textContent = `${formatArchDistance(snap.opticalHazeHorizonM)} · ${snap.riseAt100KmM.toFixed(1)}m`;

    const sample = snap.coriolis.find((c) => c.id === profile) ?? snap.coriolis[0];
    if (sample) {
      const spinPct = (sample.deltaGSpinward * 100).toFixed(3);
      const antiPct = (sample.deltaGAntiSpinward * 100).toFixed(3);
      const corPct = (sample.coriolisG * 100).toFixed(3);
      coriolisValEl.textContent = `+${spinPct}% / ${antiPct}% / ${corPct}% g`;
    }

    const hKm = (snap.scaleHeightM / 1000).toFixed(1);
    const rimKm = (snap.rimWallHeightM / 1000).toFixed(0);
    const airPct = Math.round(snap.localAirDensity * 100);
    atmoValEl.textContent = `H ${hKm}km · ${airPct}% · ${rimKm}km`;
  }

  return {
    root,
    update,
    setVisible(visible: boolean, collapsed: boolean) {
      if (destroyed) return;
      root.hidden = !visible;
      body.hidden = collapsed;
      collapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      collapseBtn.textContent = collapsed ? 'Expand' : 'Compact';
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      mountObserver?.disconnect();
      mountObserver = null;
      root.removeEventListener('keydown', onDrawerKeyDown);
      collapseBtn.removeEventListener('click', onToggleCollapsed);
      hideBtn.removeEventListener('click', onToggleVisible);
      root.remove();
      styleEl?.remove();
    },
  };
}
