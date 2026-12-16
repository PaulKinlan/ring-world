import {
  normZero,
  type RimBiomeBand,
  type RimProfileResult,
  type RimScannerPresetId,
} from './profiler.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-rim-scanner-style';
const styleRefCounts = new WeakMap<Document, number>();

export const RIM_SCANNER_CSS = `
.aw-rim-scanner {
  position: fixed;
  top: auto;
  right: auto;
  left: 50%;
  transform: translateX(-50%);
  bottom: 16px;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(392px, calc(100dvw - 32px));
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  overscroll-behavior: contain;
  box-sizing: border-box;
  border-radius: 12px;
  padding: 12px 14px;
  background: rgba(9, 15, 25, 0.92);
  color: #e2ecf8;
  border: 1px solid rgba(56, 189, 248, 0.32);
  box-shadow: 0 14px 36px rgba(0, 0, 0, 0.52);
  backdrop-filter: blur(10px);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
}
.aw-rim-scanner[data-open="true"],
.aw-rim-scanner:has([data-open="true"]),
.aw-rim-scanner:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-rim-scanner[hidden],
.aw-rim-scanner[data-open='false'] {
  display: none;
}
html.aw-clean .aw-rim-scanner,
body.aw-clean .aw-rim-scanner,
.aw-clean .aw-rim-scanner,
.aw-ui.aw-clean .aw-rim-scanner,
body:has(.aw-ui.aw-clean) .aw-rim-scanner {
  display: none;
}
.aw-rs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 8px;
}
.aw-rs-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #7dd3fc;
}
.aw-rs-crest {
  display: inline-flex;
  align-items: center;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  border: 1px solid rgba(56, 189, 248, 0.45);
  background: rgba(14, 116, 144, 0.3);
  color: #bae6fd;
}
.aw-rs-controls {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 6px;
}
.aw-rs-ranges {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 5px;
  margin-bottom: 8px;
}
.aw-rs-btn {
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
.aw-rs-btn[aria-pressed='true'] {
  border-color: #38bdf8;
  background: rgba(14, 116, 144, 0.48);
  color: #f0f9ff;
  font-weight: 700;
}
.aw-rs-btn:focus-visible {
  outline: 2px solid #7dd3fc;
  outline-offset: 2px;
}
.aw-rs-svg {
  display: block;
  width: 100%;
  height: 96px;
  background: rgba(6, 10, 19, 0.82);
  border: 1px solid rgba(148, 163, 184, 0.25);
  border-radius: 8px;
  margin-bottom: 8px;
}
.aw-rs-stats {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px 10px;
}
.aw-rs-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-rs-k {
  color: #94a3b8;
}
.aw-rs-v {
  color: #f8fafc;
  font-weight: 600;
}
.aw-rs-status {
  margin-top: 7px;
  font-size: 10px;
  color: #cbd5e1;
}
@media (max-width: 680px) {
  .aw-rim-scanner {
    left: 10px;
    right: 10px;
    bottom: 10px;
    transform: none;
    width: auto;
    max-width: calc(100dvw - 20px);
    max-height: calc(100dvh - 24px);
    padding: 10px 12px;
  }
  .aw-rs-btn {
    min-height: 36px;
    min-width: 36px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-rim-scanner,
  .aw-rim-scanner * {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-rim-scanner {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-rs-btn {
    border-color: ButtonText;
    color: ButtonText;
    background: ButtonFace;
  }
  .aw-rs-crest,
  .aw-rs-svg {
    border-color: ButtonText;
    color: CanvasText;
    background: Canvas;
  }
  .aw-rs-btn[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
    outline: 2px solid Highlight;
  }
  .aw-rs-btn:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface RimScannerUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onSelectPreset?: (presetId: RimScannerPresetId) => void;
  readonly onSelectRangeM?: (rangeM: number) => void;
  readonly onRequestClose?: () => void;
}

export interface RimScannerUiHandle {
  readonly root: HTMLElement;
  update(profile: RimProfileResult): void;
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

export function createRimScannerUi(opts: RimScannerUiOptions = {}): RimScannerUiHandle {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  let styleEl = doc.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!styleEl && doc.head) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = RIM_SCANNER_CSS;
    doc.head.appendChild(styleEl);
  }
  styleRefCounts.set(doc, (styleRefCounts.get(doc) ?? 0) + 1);
  let destroyed = false;

  const root = el(doc, 'aside', 'aw-rim-scanner');
  root.setAttribute('aria-label', 'Forward Topographic & Curvature Horizon Profiler');
  root.dataset.panel = 'rim-scanner';
  root.dataset.open = 'false';
  root.hidden = true;

  const head = el(doc, 'div', 'aw-rs-head');
  const title = el(doc, 'h2', 'aw-rs-title', 'Rim Scanner');
  const crestBadge = el(doc, 'span', 'aw-rs-crest', 'STEPPE');
  const closeBtn = el(doc, 'button', 'aw-rs-btn', '×');
  closeBtn.type = 'button';
  closeBtn.setAttribute('aria-label', 'Close Rim Scanner (Alt+Shift+I)');
  closeBtn.addEventListener('click', () => safeOpts.onRequestClose?.());
  head.append(title, crestBadge, closeBtn);
  root.appendChild(head);

  const presetsRow = el(doc, 'div', 'aw-rs-controls');
  const presetBtns = new Map<RimScannerPresetId, HTMLButtonElement>();
  const presetDefs: Array<[RimScannerPresetId, string]> = [
    ['live', 'Live'],
    ['great', 'Great'],
    ['small', 'Small'],
    ['bishop', 'Bishop'],
  ];
  for (const [id, label] of presetDefs) {
    const btn = el(doc, 'button', 'aw-rs-btn', label);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', id === 'live' ? 'true' : 'false');
    btn.addEventListener('click', () => safeOpts.onSelectPreset?.(id));
    presetsRow.appendChild(btn);
    presetBtns.set(id, btn);
  }
  root.appendChild(presetsRow);

  const rangesRow = el(doc, 'div', 'aw-rs-ranges');
  const rangeBtns = new Map<number, HTMLButtonElement>();
  for (const rM of [5_000, 15_000, 25_000]) {
    const btn = el(doc, 'button', 'aw-rs-btn', `${Math.round(rM / 1000)} km`);
    btn.type = 'button';
    btn.setAttribute('aria-pressed', rM === 25_000 ? 'true' : 'false');
    btn.addEventListener('click', () => safeOpts.onSelectRangeM?.(rM));
    rangesRow.appendChild(btn);
    rangeBtns.set(rM, btn);
  }
  root.appendChild(rangesRow);

  const svg = svgEl(doc, 'svg', {
    viewBox: '0 0 280 96',
    width: '280',
    height: '96',
    class: 'aw-rs-svg',
    'aria-hidden': 'true',
  });
  const W = 280;
  const H = 96;
  const seaLine = svgEl(doc, 'line', {
    x1: 0,
    y1: 72,
    x2: W,
    y2: 72,
    stroke: 'rgba(56,189,248,0.28)',
    'stroke-dasharray': '3 3',
    'stroke-width': 1,
  });
  const curveBaseline = svgEl(doc, 'path', {
    d: `M 0 72 L ${W} 72`,
    fill: 'none',
    stroke: '#fbbf24',
    'stroke-width': 1.25,
    'stroke-dasharray': '4 2',
  });
  const terrainArea = svgEl(doc, 'path', {
    d: `M 0 72 L ${W} 72 L ${W} ${H} L 0 ${H} Z`,
    fill: 'rgba(56,189,248,0.2)',
    stroke: '#38bdf8',
    'stroke-width': 2,
  });
  const crestDot = svgEl(doc, 'circle', {
    cx: W * 0.5,
    cy: 40,
    r: 3.5,
    fill: '#facc15',
  });
  svg.append(seaLine, terrainArea, curveBaseline, crestDot);
  root.appendChild(svg);

  const stats = el(doc, 'div', 'aw-rs-stats');
  function statRow(label: string) {
    const row = el(doc, 'div', 'aw-rs-row');
    const k = el(doc, 'span', 'aw-rs-k', label);
    const v = el(doc, 'span', 'aw-rs-v', '—');
    row.append(k, v);
    stats.appendChild(row);
    return v;
  }
  const riseVal = statRow('Floor Rise');
  const gradeVal = statRow('Max Grade');
  const crestVal = statRow('Horizon Crest');
  const headingVal = statRow('Heading');
  root.appendChild(stats);

  const statusLine = el(doc, 'div', 'aw-rs-status', 'Alt+Shift+I toggles Rim Scanner.');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');
  root.appendChild(statusLine);

  const onRootKeyDown = (e: KeyboardEvent) => {
    const isToggle = e.code === 'KeyI' && e.altKey && e.shiftKey && !e.ctrlKey && !e.metaKey;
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
  let lastCrestBiome: RimBiomeBand | null = null;
  let lastPresetId: RimScannerPresetId | null = null;

  function setVisible(next: boolean): void {
    visible = Boolean(next);
    root.hidden = !visible;
    root.dataset.open = visible ? 'true' : 'false';
  }

  function update(profile: RimProfileResult): void {
    for (const [id, btn] of presetBtns) {
      btn.setAttribute('aria-pressed', id === profile.presetId ? 'true' : 'false');
    }
    for (const [rM, btn] of rangeBtns) {
      btn.setAttribute('aria-pressed', Math.abs(rM - profile.rangeM) < 500 ? 'true' : 'false');
    }

    crestBadge.textContent = profile.horizonCrestBiome;
    riseVal.textContent =
      profile.endCurvatureRiseM >= 10
        ? `${profile.endCurvatureRiseM.toFixed(0)} m`
        : `${profile.endCurvatureRiseM.toFixed(2)} m`;
    gradeVal.textContent = `${profile.steepestGradePct.toFixed(1)}%`;
    crestVal.textContent = `${profile.horizonCrestAngleDeg.toFixed(2)}° @ ${(profile.horizonCrestDistM / 1000).toFixed(1)}k`;
    headingVal.textContent = `${normZero(profile.headingDeg).toFixed(0)}°`;

    // Build SVG terrain & ring-floor curvature paths safely
    const minY = Math.min(0, profile.minTerrainM);
    const maxY = Math.max(400, profile.maxApparentM, profile.endCurvatureRiseM);
    const spanY = Math.max(100, maxY - minY);
    const mapY = (elevM: number) => {
      const t = (elevM - minY) / spanY;
      return Math.max(6, Math.min(H - 6, H - 6 - t * (H - 14)));
    };
    const seaY = mapY(0);
    seaLine.setAttribute('y1', seaY.toFixed(1));
    seaLine.setAttribute('y2', seaY.toFixed(1));

    const pts = profile.samples;
    if (pts.length > 0) {
      const curveSegs: string[] = [];
      const areaSegs: string[] = [];
      const denom = Math.max(1, pts.length - 1);
      for (let i = 0; i < pts.length; i += 1) {
        const pt = pts[i];
        if (!pt) continue;
        const x = (i / denom) * W;
        const yc = mapY(pt.curvatureRiseM);
        const yt = mapY(pt.apparentHeightM);
        curveSegs.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${yc.toFixed(1)}`);
        areaSegs.push(`${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${yt.toFixed(1)}`);
      }
      curveBaseline.setAttribute('d', curveSegs.join(' '));
      areaSegs.push(`L ${W} ${H} L 0 ${H} Z`);
      terrainArea.setAttribute('d', areaSegs.join(' '));

      const crestT = profile.rangeM > 0 ? profile.horizonCrestDistM / profile.rangeM : 0.5;
      const crestPt = pts.find((p) => p.distM >= profile.horizonCrestDistM) ?? pts[pts.length - 1];
      crestDot.setAttribute('cx', (Math.max(0, Math.min(1, crestT)) * W).toFixed(1));
      crestDot.setAttribute('cy', mapY(crestPt ? crestPt.apparentHeightM : 0).toFixed(1));
    }

    if (profile.horizonCrestBiome !== lastCrestBiome || profile.presetId !== lastPresetId) {
      lastCrestBiome = profile.horizonCrestBiome;
      lastPresetId = profile.presetId;
      statusLine.textContent = `${profile.presetLabel}: ${(profile.rangeM / 1000).toFixed(0)} km horizon crest ${profile.horizonCrestBiome} (${profile.horizonCrestAngleDeg.toFixed(1)}°), floor rise ${profile.endCurvatureRiseM.toFixed(1)} m.`;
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
