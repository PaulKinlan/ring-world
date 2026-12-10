// Accessible #5106 Biome Scanner Field Instrument + safe `createElementNS` SVG climate gauge (#2330).
// Zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, full forced-colors & Clean View support.
import type { BiomeScannerSnapshot, BiomeSpeciesSummary } from './model.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-biome-scanner-style';
const styleRefCounts = new WeakMap<Document, number>();

export const BIOME_SCANNER_CSS = `
.aw-biome-scanner {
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
  background: rgba(9, 17, 22, 0.88);
  color: #ecfdf5;
  border: 1px solid rgba(52, 211, 153, 0.36);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font: 12px/1.38 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
  user-select: none;
}
.aw-biome-scanner[data-open="true"],
.aw-biome-scanner:has([data-open="true"]),
.aw-biome-scanner:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-biome-scanner[data-open='false'] .aw-bs-body {
  display: none;
}
.aw-bs-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.aw-bs-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #6ee7b7;
}
.aw-bs-toggle {
  appearance: none;
  border: 1px solid rgba(52, 211, 153, 0.42);
  background: rgba(16, 185, 129, 0.16);
  color: #d1fae5;
  border-radius: 999px;
  padding: 3px 9px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-bs-toggle:hover {
  background: rgba(16, 185, 129, 0.3);
}
.aw-bs-toggle:focus-visible {
  outline: 2px solid #34d399;
  outline-offset: 2px;
}
.aw-bs-toggle[aria-expanded='false'] {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.32);
  color: #cbd5e1;
}
.aw-bs-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-top: 8px;
}
.aw-bs-svg {
  width: 100%;
  height: 54px;
  display: block;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.22);
}
.aw-bs-metrics {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.aw-bs-row {
  display: flex;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
}
.aw-bs-label {
  color: #94a3b8;
  flex-shrink: 0;
}
.aw-bs-value {
  color: #f8fafc;
  font-weight: 600;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-bs-section {
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.aw-bs-subhead {
  font-size: 10px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: #6ee7b7;
}
.aw-bs-list {
  margin: 0;
  padding: 0;
  list-style: none;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-bs-item {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-bs-sp-name {
  color: #e2e8f0;
  font-weight: 600;
}
.aw-bs-sp-detail {
  color: #94a3b8;
  text-align: right;
}
.aw-bs-status {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 11px;
  color: #cbd5e1;
}
html.aw-clean .aw-biome-scanner,
body.aw-clean .aw-biome-scanner,
.aw-clean .aw-biome-scanner,
.aw-ui.aw-clean .aw-biome-scanner,
body:has(.aw-ui.aw-clean) .aw-biome-scanner {
  display: none;
}
@media (max-width: 600px) {
  .aw-biome-scanner {
    top: auto;
    bottom: 16px;
    left: 10px;
    right: 10px;
    width: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-biome-scanner,
  .aw-bs-toggle {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-biome-scanner {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-bs-svg {
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-bs-title,
  .aw-bs-label,
  .aw-bs-value,
  .aw-bs-subhead,
  .aw-bs-sp-name,
  .aw-bs-sp-detail,
  .aw-bs-status {
    color: CanvasText;
  }
  .aw-bs-toggle,
  .aw-bs-toggle:hover,
  .aw-bs-toggle[aria-expanded='false'] {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-bs-toggle:focus-visible {
    outline-color: Highlight;
    border-color: Highlight;
  }
}
`;

export interface BiomeScannerUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly onToggle?: (open: boolean) => void;
}

export interface BiomeScannerUiHandle {
  readonly root: HTMLElement;
  readonly svg: SVGElement;
  readonly statusEl: HTMLElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  update(snapshot: BiomeScannerSnapshot): void;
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

function svgEl(
  doc: Document,
  tag: string,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElement {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text !== undefined) node.textContent = text;
  return node;
}

function ensureStyle(doc: Document): void {
  const count = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, count + 1);
  if (doc.getElementById?.(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = BIOME_SCANNER_CSS;
  const target = doc.head ?? doc.documentElement ?? doc.body;
  target?.appendChild(style);
}

function renderSpeciesList(
  doc: Document,
  listEl: HTMLUListElement,
  items: readonly BiomeSpeciesSummary[],
  emptyText: string,
): void {
  while (listEl.firstChild) {
    listEl.removeChild(listEl.firstChild);
  }
  if (items.length === 0) {
    const li = el(doc, 'li', 'aw-bs-item');
    li.appendChild(el(doc, 'span', 'aw-bs-sp-detail', emptyText));
    listEl.appendChild(li);
    return;
  }
  for (const item of items) {
    const li = el(doc, 'li', 'aw-bs-item');
    li.appendChild(el(doc, 'span', 'aw-bs-sp-name', item.name));
    li.appendChild(el(doc, 'span', 'aw-bs-sp-detail', item.detail));
    listEl.appendChild(li);
  }
}

export function createBiomeScannerUi(
  options: BiomeScannerUiOptions = {},
): BiomeScannerUiHandle | null {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!doc || typeof doc.createElement !== 'function') return null;

  ensureStyle(doc);

  let open = true;
  let destroyed = false;
  let lastStatusText = '';
  let lastRenderKey = '';

  const root = el(doc, 'aside', 'aw-biome-scanner');
  root.setAttribute('aria-label', 'Biome Scanner Field Instrument');
  root.dataset.open = 'true';

  const stopKeyLeak = (ev: Event): void => {
    const kEv = ev as KeyboardEvent;
    if (kEv.code === 'Escape' || (kEv.code === 'KeyJ' && kEv.shiftKey)) return;
    ev.stopPropagation?.();
  };
  root.addEventListener('keydown', stopKeyLeak);

  const bodyId = 'aw-biome-scanner-body';
  const head = el(doc, 'div', 'aw-bs-head');
  const title = el(doc, 'h2', 'aw-bs-title', 'Biome Scanner');
  const toggleBtn = el(doc, 'button', 'aw-bs-toggle', 'Hide (Shift+J)');
  toggleBtn.type = 'button';
  toggleBtn.setAttribute('aria-expanded', 'true');
  toggleBtn.setAttribute('aria-controls', bodyId);
  head.appendChild(title);
  head.appendChild(toggleBtn);
  root.appendChild(head);

  const body = el(doc, 'div', 'aw-bs-body');
  body.id = bodyId;
  root.appendChild(body);

  const svg = svgEl(doc, 'svg', {
    class: 'aw-bs-svg',
    viewBox: '0 0 280 54',
    role: 'img',
    'aria-label': 'Local temperature, moisture, and slope profile gauge',
  });
  body.appendChild(svg);

  const metrics = el(doc, 'div', 'aw-bs-metrics');
  const addRow = (labelText: string): HTMLElement => {
    const row = el(doc, 'div', 'aw-bs-row');
    row.appendChild(el(doc, 'span', 'aw-bs-label', labelText));
    const val = el(doc, 'span', 'aw-bs-value', '--');
    row.appendChild(val);
    metrics.appendChild(row);
    return val;
  };
  const valBiome = addRow('Biome');
  const valTerrain = addRow('Terrain');
  const valProvince = addRow('Province');
  const valElevSlope = addRow('Elev / Slope');
  const valClimate = addRow('Climate');
  const valMaterial = addRow('Surface');
  body.appendChild(metrics);

  const floraSec = el(doc, 'div', 'aw-bs-section');
  floraSec.appendChild(el(doc, 'div', 'aw-bs-subhead', 'Native Flora'));
  const floraList = el(doc, 'ul', 'aw-bs-list');
  floraSec.appendChild(floraList);
  body.appendChild(floraSec);

  const faunaSec = el(doc, 'div', 'aw-bs-section');
  faunaSec.appendChild(el(doc, 'div', 'aw-bs-subhead', 'Local Fauna'));
  const faunaList = el(doc, 'ul', 'aw-bs-list');
  faunaSec.appendChild(faunaList);
  body.appendChild(faunaSec);

  const statusEl = el(doc, 'div', 'aw-bs-status', 'Biome scanner armed (Shift+J).');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  root.appendChild(statusEl);

  const setOpen = (next: boolean): void => {
    if (destroyed) return;
    open = Boolean(next);
    root.dataset.open = open ? 'true' : 'false';
    toggleBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
    toggleBtn.textContent = open ? 'Hide (Shift+J)' : 'Scan (Shift+J)';
  };

  const onToggleClick = (): void => {
    setOpen(!open);
    safeOpts.onToggle?.(open);
  };
  toggleBtn.addEventListener('click', onToggleClick);

  const renderGaugeSvg = (snapshot: BiomeScannerSnapshot): void => {
    while (svg.firstChild) {
      svg.removeChild(svg.firstChild);
    }
    svg.setAttribute(
      'aria-label',
      `${snapshot.biomeName}: ${snapshot.tempC.toFixed(1)} °C, ${snapshot.wetnessPct}% moisture, ${snapshot.slopePct}% slope`,
    );
    const drawBar = (y: number, label: string, frac: number, fill: string, textVal: string) => {
      svg.appendChild(
        svgEl(
          doc,
          'text',
          { x: 6, y: y + 9, fill: '#94a3b8', 'font-size': 9, 'font-family': 'monospace' },
          label,
        ),
      );
      svg.appendChild(
        svgEl(doc, 'rect', {
          x: 52,
          y: y + 1,
          width: 156,
          height: 8,
          rx: 3,
          fill: 'rgba(148, 163, 184, 0.2)',
        }),
      );
      const barW = Math.max(2, Math.min(156, Math.round(frac * 156)));
      svg.appendChild(
        svgEl(doc, 'rect', {
          x: 52,
          y: y + 1,
          width: barW,
          height: 8,
          rx: 3,
          fill,
        }),
      );
      svg.appendChild(
        svgEl(
          doc,
          'text',
          {
            x: 274,
            y: y + 9,
            fill: '#e2e8f0',
            'font-size': 9,
            'font-family': 'monospace',
            'text-anchor': 'end',
          },
          textVal,
        ),
      );
    };

    const tempFrac = Math.max(0, Math.min(1, (snapshot.tempC + 25) / 70));
    const slopeFrac = Math.max(0, Math.min(1, snapshot.slopeRatio / 1.5));
    drawBar(6, 'TEMP', tempFrac, '#fbbf24', `${snapshot.tempC.toFixed(1)}°C`);
    drawBar(22, 'MOIST', snapshot.wetness, '#34d399', `${snapshot.wetnessPct}%`);
    drawBar(38, 'SLOPE', slopeFrac, '#38bdf8', `${snapshot.slopePct}%`);
  };

  const update = (snapshot: BiomeScannerSnapshot): void => {
    if (destroyed) return;
    valBiome.textContent = snapshot.biomeName;
    valTerrain.textContent = snapshot.terrainClass;
    valProvince.textContent = snapshot.provinceName;
    valElevSlope.textContent = `${snapshot.elevationM.toFixed(1)} m · ${snapshot.slopePct}%`;
    valClimate.textContent = `${snapshot.tempC.toFixed(1)}°C · ${snapshot.wetnessPct}% · ${snapshot.rainMm} mm`;
    valMaterial.textContent = snapshot.materialName;

    const speciesKey = `${snapshot.biomeName}|${snapshot.provinceId}|${snapshot.barrenReason ?? ''}|${snapshot.nativeFlora.map((f) => f.id).join(',')}|${snapshot.nativeFauna.map((f) => f.id).join(',')}`;
    if (speciesKey !== lastRenderKey) {
      lastRenderKey = speciesKey;
      renderSpeciesList(
        doc,
        floraList,
        snapshot.nativeFlora,
        snapshot.barrenReason ?? 'No resident flora recorded',
      );
      renderSpeciesList(
        doc,
        faunaList,
        snapshot.nativeFauna,
        snapshot.barrenReason ?? 'No resident fauna recorded',
      );
    }

    renderGaugeSvg(snapshot);

    const nextText = `${snapshot.biomeName} · ${snapshot.terrainClass} · ${snapshot.elevationM.toFixed(0)} m · ${snapshot.tempC.toFixed(0)}°C`;
    if (nextText !== lastStatusText) {
      lastStatusText = nextText;
      statusEl.textContent = nextText;
    }
  };

  const host = safeOpts.container ?? doc.body ?? doc.documentElement;
  host?.appendChild(root);

  return {
    root,
    svg,
    statusEl,
    isOpen: () => open,
    setOpen,
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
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
