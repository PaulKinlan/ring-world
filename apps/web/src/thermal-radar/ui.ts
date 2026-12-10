// Accessible #5106 2D polar/chord sweep HUD for Thermal Radar (`?flags=thermal-radar`, Refs #2330).
// Built strictly with `createElement` / `createElementNS('http://www.w3.org/2000/svg', ...)` and `textContent`.
// Zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, full forced-colors, reduced-motion & Clean View.
import { dcos, dsin, floorMod } from '@arcward/detmath';
import {
  cardinalForBearingDeg,
  formatBearingDeg,
  formatDistanceM,
  formatLiftMps,
  radarFilterLabel,
  radarSourceLabel,
  THERMAL_RADAR_HOTKEY_LABEL,
  type ThermalRadarBlip,
  type ThermalRadarSnapshot,
  type ThermalRadarSweepFilter,
  type ThermalRadarSweepMode,
} from './model.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';
const STYLE_ID = 'aw-thermal-radar-style';
const DEG_TO_RAD = Math.PI / 180;
const styleRefCounts = new WeakMap<Document, number>();

export const THERMAL_RADAR_CSS = `
.aw-thermal-radar {
  position: fixed;
  top: auto;
  right: auto;
  bottom: 72px;
  left: 16px;
  z-index: var(--aw-z-hud-pill, 15);
  width: min(332px, calc(100dvw - 32px));
  box-sizing: border-box;
  border-radius: 12px;
  padding: 10px 12px;
  background: rgba(9, 14, 24, 0.88);
  color: #edf2ff;
  border: 1px solid rgba(56, 189, 248, 0.34);
  box-shadow: 0 12px 32px rgba(0, 0, 0, 0.48);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  font: 12px/1.38 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-variant-numeric: tabular-nums;
  pointer-events: auto;
  user-select: none;
}
.aw-thermal-radar[data-open="true"],
.aw-thermal-radar:has([data-open="true"]),
.aw-thermal-radar:has([aria-expanded="true"]) {
  z-index: var(--aw-z-hud-popover, 50);
}
.aw-thermal-radar[data-open='false'] .aw-tr-body {
  display: none;
}
.aw-tr-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  flex-wrap: wrap;
}
.aw-tr-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #7dd3fc;
}
.aw-tr-actions {
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
}
.aw-tr-btn {
  appearance: none;
  border: 1px solid rgba(56, 189, 248, 0.42);
  background: rgba(56, 189, 248, 0.14);
  color: #e0f2fe;
  border-radius: 999px;
  padding: 2px 8px;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.aw-tr-btn:hover {
  background: rgba(56, 189, 248, 0.28);
}
.aw-tr-btn:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-tr-btn[aria-expanded='false'] {
  background: rgba(148, 163, 184, 0.14);
  border-color: rgba(148, 163, 184, 0.34);
  color: #cbd5e1;
}
.aw-tr-body {
  display: grid;
  grid-template-columns: 128px 1fr;
  gap: 10px;
  align-items: center;
  margin-top: 8px;
}
.aw-tr-svg {
  width: 128px;
  height: 128px;
  display: block;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.78);
  border: 1px solid rgba(148, 163, 184, 0.24);
}
.aw-tr-metrics {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.aw-tr-row {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
}
.aw-tr-label {
  color: #94a3b8;
}
.aw-tr-value {
  color: #f8fafc;
  font-weight: 600;
  text-align: right;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-tr-legend {
  margin-top: 2px;
  font-size: 10px;
  color: #cbd5e1;
  display: flex;
  justify-content: space-between;
  gap: 6px;
}
.aw-tr-status {
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid rgba(148, 163, 184, 0.18);
  font-size: 11px;
  color: #e2e8f0;
}
html.aw-clean .aw-thermal-radar,
body.aw-clean .aw-thermal-radar,
.aw-clean .aw-thermal-radar,
.aw-ui.aw-clean .aw-thermal-radar,
body:has(.aw-ui.aw-clean) .aw-thermal-radar {
  display: none;
}
@media (max-width: 600px) {
  .aw-thermal-radar {
    top: auto;
    bottom: 16px;
    left: 10px;
    right: 10px;
    width: auto;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-thermal-radar,
  .aw-tr-btn {
    transition: none;
    animation: none;
  }
}
@media (forced-colors: active) {
  .aw-thermal-radar {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-tr-svg {
    background: Canvas;
    border-color: CanvasText;
  }
  .aw-tr-title,
  .aw-tr-label,
  .aw-tr-value,
  .aw-tr-legend,
  .aw-tr-status {
    color: CanvasText;
  }
  .aw-tr-btn,
  .aw-tr-btn:hover,
  .aw-tr-btn[aria-expanded='false'] {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-tr-btn:focus-visible {
    outline-color: Highlight;
    border-color: Highlight;
  }
}
`;

export interface ThermalRadarUiOptions {
  readonly doc?: Document;
  readonly container?: Element | null;
  readonly initialRangeM?: number;
  readonly initialFilter?: ThermalRadarSweepFilter;
  readonly initialSweepMode?: ThermalRadarSweepMode;
  readonly onToggle?: (open: boolean) => void;
  readonly onCycleRange?: () => void;
  readonly onCycleFilter?: () => void;
  readonly onToggleSweepMode?: () => void;
}

export interface ThermalRadarUiHandle {
  readonly root: HTMLElement;
  readonly svg: SVGElement;
  readonly statusEl: HTMLElement;
  readonly rangeBtn: HTMLButtonElement;
  readonly filterBtn: HTMLButtonElement;
  readonly toggleBtn: HTMLButtonElement;
  isOpen(): boolean;
  setOpen(open: boolean): void;
  containsFocus(): boolean;
  update(snapshot: ThermalRadarSnapshot, sweepDeg?: number): void;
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
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function blipColor(kind: ThermalRadarBlip['kind'], inBand: boolean): string {
  switch (kind) {
    case 'spire':
      return inBand ? '#fbbf24' : 'rgba(251, 191, 36, 0.56)';
    case 'waterfall':
      return inBand ? '#38bdf8' : 'rgba(56, 189, 248, 0.56)';
    default:
      return inBand ? '#34d399' : 'rgba(52, 211, 153, 0.56)';
  }
}

export function createThermalRadarUi(opts: ThermalRadarUiOptions = {}): ThermalRadarUiHandle {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;

  const prevCount = styleRefCounts.get(doc) ?? 0;
  styleRefCounts.set(doc, prevCount + 1);
  if (prevCount === 0 && !doc.getElementById?.(STYLE_ID)) {
    const style = doc.createElement('style');
    style.id = STYLE_ID;
    style.textContent = THERMAL_RADAR_CSS;
    (doc.head ?? doc.documentElement)?.appendChild(style);
  }

  let destroyed = false;
  let open = true;
  let lastStatusText = '';

  const root = el(doc, 'aside', 'aw-thermal-radar');
  root.setAttribute('aria-label', 'Thermal uplift polar sweep radar');
  root.dataset.panel = 'thermal-radar';
  root.dataset.testid = 'thermal-radar-hud';
  root.dataset.open = 'true';

  const head = el(doc, 'div', 'aw-tr-head');
  const title = el(doc, 'h2', 'aw-tr-title', 'Thermal Radar');
  const actions = el(doc, 'div', 'aw-tr-actions');

  const rangeBtn = el(
    doc,
    'button',
    'aw-tr-btn aw-tr-range',
    formatDistanceM(safeOpts.initialRangeM ?? 3000),
  );
  rangeBtn.type = 'button';
  rangeBtn.setAttribute('aria-label', 'Cycle thermal radar sweep range');
  rangeBtn.setAttribute('title', 'Cycle radar range (1.5 / 3 / 6 km)');

  const filterBtn = el(
    doc,
    'button',
    'aw-tr-btn aw-tr-filter',
    radarFilterLabel(safeOpts.initialFilter ?? 'all'),
  );
  filterBtn.type = 'button';
  filterBtn.setAttribute('aria-label', 'Cycle uplift source filter');
  filterBtn.setAttribute('title', 'Filter thermal source type');

  const toggleBtn = el(
    doc,
    'button',
    'aw-tr-btn aw-tr-toggle',
    `Hide (${THERMAL_RADAR_HOTKEY_LABEL})`,
  );
  toggleBtn.type = 'button';
  toggleBtn.setAttribute('aria-expanded', 'true');
  toggleBtn.setAttribute('aria-keyshortcuts', THERMAL_RADAR_HOTKEY_LABEL);
  toggleBtn.setAttribute('title', `Toggle Thermal Radar (${THERMAL_RADAR_HOTKEY_LABEL})`);

  actions.appendChild(rangeBtn);
  actions.appendChild(filterBtn);
  actions.appendChild(toggleBtn);
  head.appendChild(title);
  head.appendChild(actions);
  root.appendChild(head);

  const body = el(doc, 'div', 'aw-tr-body');
  const svg = svgEl(doc, 'svg', {
    class: 'aw-tr-svg',
    viewBox: '0 0 160 160',
    role: 'img',
    'aria-label': '2D polar thermal uplift sweep radar',
  });
  body.appendChild(svg);

  const metrics = el(doc, 'div', 'aw-tr-metrics');
  const makeMetricRow = (labelText: string): HTMLSpanElement => {
    const row = el(doc, 'div', 'aw-tr-row');
    row.appendChild(el(doc, 'span', 'aw-tr-label', labelText));
    const val = el(doc, 'span', 'aw-tr-value', '--');
    row.appendChild(val);
    metrics.appendChild(row);
    return val;
  };

  const valLift = makeMetricRow('Lift');
  const valSource = makeMetricRow('Source');
  const valNearest = makeMetricRow('Nearest');
  const valCounts = makeMetricRow('Uplifts');
  const valEnv = makeMetricRow('Air / g');

  const legend = el(doc, 'div', 'aw-tr-legend');
  legend.appendChild(el(doc, 'span', undefined, '▲ Spire'));
  legend.appendChild(el(doc, 'span', undefined, '◆ Cascade'));
  legend.appendChild(el(doc, 'span', undefined, '● Mist'));
  metrics.appendChild(legend);

  body.appendChild(metrics);
  root.appendChild(body);

  const statusEl = el(doc, 'div', 'aw-tr-status', 'Scanning nearby uplifts...');
  statusEl.setAttribute('role', 'status');
  statusEl.setAttribute('aria-live', 'polite');
  root.appendChild(statusEl);

  const setOpen = (next: boolean): void => {
    if (destroyed) return;
    const clean = Boolean(next);
    open = clean;
    root.dataset.open = clean ? 'true' : 'false';
    toggleBtn.setAttribute('aria-expanded', clean ? 'true' : 'false');
    toggleBtn.textContent = clean
      ? `Hide (${THERMAL_RADAR_HOTKEY_LABEL})`
      : `Show (${THERMAL_RADAR_HOTKEY_LABEL})`;
    safeOpts.onToggle?.(clean);
  };

  const onToggleClick = (): void => setOpen(!open);
  const onRangeClick = (): void => safeOpts.onCycleRange?.();
  const onFilterClick = (): void => safeOpts.onCycleFilter?.();

  toggleBtn.addEventListener('click', onToggleClick);
  rangeBtn.addEventListener('click', onRangeClick);
  filterBtn.addEventListener('click', onFilterClick);

  const stopKeyLeak = (ev: KeyboardEvent): void => {
    const isEsc = ev.code === 'Escape' || ev.key === 'Escape';
    const isToggle = ev.altKey && ev.shiftKey && !ev.ctrlKey && !ev.metaKey && ev.code === 'Period';
    if (!isEsc && !isToggle) {
      ev.stopPropagation();
    }
  };
  root.addEventListener('keydown', stopKeyLeak);

  const clearSvg = (): void => {
    while (svg.firstChild) {
      svg.removeChild(svg.firstChild);
    }
  };

  const renderSvg = (snapshot: ThermalRadarSnapshot, sweepDeg: number): void => {
    clearSvg();
    const cx = 80;
    const cy = 80;
    const radarR = 64;

    // Range rings (1/3, 2/3, 3/3).
    for (const frac of [0.333, 0.667, 1.0]) {
      svg.appendChild(
        svgEl(doc, 'circle', {
          cx,
          cy,
          r: (radarR * frac).toFixed(1),
          fill: 'none',
          stroke: frac === 1 ? 'rgba(148, 163, 184, 0.42)' : 'rgba(148, 163, 184, 0.2)',
          'stroke-width': frac === 1 ? 1.2 : 0.9,
          'stroke-dasharray': frac === 1 ? 'none' : '2 3',
        }),
      );
    }

    // Chord / cross axes.
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: cx - radarR,
        y1: cy,
        x2: cx + radarR,
        y2: cy,
        stroke: 'rgba(148, 163, 184, 0.18)',
        'stroke-width': 0.9,
      }),
    );
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: cx,
        y1: cy - radarR,
        x2: cx,
        y2: cy + radarR,
        stroke: 'rgba(148, 163, 184, 0.18)',
        'stroke-width': 0.9,
      }),
    );

    // Subtle sweep beam line (freezes gracefully when sweepDeg is constant / reduced-motion).
    const sweepRad = floorMod(sweepDeg, 360) * DEG_TO_RAD;
    const sx = cx + radarR * dsin(sweepRad);
    const sy = cy - radarR * dcos(sweepRad);
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: cx,
        y1: cy,
        x2: sx.toFixed(1),
        y2: sy.toFixed(1),
        stroke: snapshot.vacuum ? 'rgba(148, 163, 184, 0.24)' : 'rgba(56, 189, 248, 0.36)',
        'stroke-width': 1.3,
      }),
    );

    // +S spinward compass indicator along outer bezel.
    const spinTickDeg = snapshot.sweepMode === 'heading-up' ? -snapshot.headingDeg : 0;
    const spinTickRad = floorMod(spinTickDeg, 360) * DEG_TO_RAD;
    const tx = cx + (radarR + 7) * dsin(spinTickRad);
    const ty = cy - (radarR + 7) * dcos(spinTickRad);
    svg.appendChild(
      svgEl(
        doc,
        'text',
        {
          x: tx.toFixed(1),
          y: (ty + 3).toFixed(1),
          'text-anchor': 'middle',
          'font-size': 8,
          'font-weight': 700,
          fill: '#7dd3fc',
        },
        '+S',
      ),
    );

    // Render blips back-to-front so nearest renders cleanly on top.
    for (let i = snapshot.blips.length - 1; i >= 0; i--) {
      const blip = snapshot.blips[i];
      if (!blip) continue;
      const bx = cx + blip.normX * radarR;
      const by = cy + blip.normY * radarR;
      const sz = 3.2 + blip.strength01 * 2.2;
      const fill = blipColor(blip.kind, blip.inAltitudeBand);
      const stroke = blip.inAltitudeBand ? '#0f172a' : '#e2e8f0';

      if (snapshot.nearest && snapshot.nearest.id === blip.id) {
        svg.appendChild(
          svgEl(doc, 'circle', {
            cx: bx.toFixed(1),
            cy: by.toFixed(1),
            r: (sz + 3.2).toFixed(1),
            fill: 'none',
            stroke: '#f8fafc',
            'stroke-width': 1.1,
            'stroke-dasharray': '2 2',
          }),
        );
      }

      if (blip.kind === 'spire') {
        const pts = `${bx.toFixed(1)},${(by - sz).toFixed(1)} ${(bx + sz * 0.9).toFixed(1)},${(by + sz * 0.78).toFixed(1)} ${(bx - sz * 0.9).toFixed(1)},${(by + sz * 0.78).toFixed(1)}`;
        svg.appendChild(
          svgEl(doc, 'polygon', {
            points: pts,
            fill,
            stroke,
            'stroke-width': 1,
            'data-blip-kind': 'spire',
          }),
        );
      } else if (blip.kind === 'cascade') {
        const pts = `${bx.toFixed(1)},${(by - sz).toFixed(1)} ${(bx + sz).toFixed(1)},${by.toFixed(1)} ${bx.toFixed(1)},${(by + sz).toFixed(1)} ${(bx - sz).toFixed(1)},${by.toFixed(1)}`;
        svg.appendChild(
          svgEl(doc, 'polygon', {
            points: pts,
            fill,
            stroke,
            'stroke-width': 1,
            'data-blip-kind': 'cascade',
          }),
        );
      } else {
        svg.appendChild(
          svgEl(doc, 'circle', {
            cx: bx.toFixed(1),
            cy: by.toFixed(1),
            r: sz.toFixed(1),
            fill,
            stroke,
            'stroke-width': 1,
            'data-blip-kind': 'waterfall',
          }),
        );
      }
    }

    // Viewer chevron at center pointing straight ahead.
    svg.appendChild(
      svgEl(doc, 'polygon', {
        points: `${cx},${cy - 5} ${cx + 3.6},${cy + 4} ${cx},${cy + 2} ${cx - 3.6},${cy + 4}`,
        fill: '#f8fafc',
        stroke: '#0f172a',
        'stroke-width': 0.9,
      }),
    );
  };

  const update = (snapshot: ThermalRadarSnapshot, sweepDeg = 0): void => {
    if (destroyed) return;
    rangeBtn.textContent = formatDistanceM(snapshot.rangeM);
    filterBtn.textContent = radarFilterLabel(snapshot.filterKind);

    valLift.textContent = snapshot.vacuum ? '0.0 m/s' : formatLiftMps(snapshot.liftMps);
    valSource.textContent = radarSourceLabel(
      snapshot.dominantSource,
      snapshot.vacuum,
      snapshot.inOptionBWindow,
    );
    valNearest.textContent = snapshot.nearest
      ? `${formatDistanceM(snapshot.nearest.horizontalDistM)} ${cardinalForBearingDeg(snapshot.nearest.bearingDeg)}`
      : 'None in range';
    valCounts.textContent = `S${snapshot.spireCount} · C${snapshot.cascadeCount} · W${snapshot.waterfallCount}`;
    valEnv.textContent = snapshot.vacuum
      ? `0.00 ρ · ${snapshot.effectiveG.toFixed(2)}g`
      : `${snapshot.airDensity.toFixed(2)} ρ · ${snapshot.effectiveG.toFixed(2)}g`;

    renderSvg(snapshot, sweepDeg);

    if (snapshot.statusLabel !== lastStatusText) {
      lastStatusText = snapshot.statusLabel;
      statusEl.textContent = snapshot.statusLabel;
    }
  };

  const host = safeOpts.container ?? doc.body ?? doc.documentElement;
  host?.appendChild(root);

  return {
    root,
    svg,
    statusEl,
    rangeBtn,
    filterBtn,
    toggleBtn,
    isOpen: () => open,
    setOpen,
    containsFocus: () => {
      try {
        const active = doc?.activeElement ?? null;
        return Boolean(active && root.contains?.(active as Node));
      } catch {
        return false;
      }
    },
    update,
    destroy() {
      if (destroyed) return;
      destroyed = true;
      toggleBtn.removeEventListener('click', onToggleClick);
      rangeBtn.removeEventListener('click', onRangeClick);
      filterBtn.removeEventListener('click', onFilterClick);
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

export function formatBlipTitle(blip: ThermalRadarBlip): string {
  return `${blip.kind} ${formatDistanceM(blip.horizontalDistM)} @ ${formatBearingDeg(blip.bearingDeg)} (${formatLiftMps(blip.effectivePeakLiftMps)})`;
}
