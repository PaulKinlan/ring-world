// Safe-DOM `#5106`-compliant Flight Thermal & Weather Radar HUD (`?flags=thermal-radar`, Refs #331, #736).
// Uses scoped `[hidden]` selectors only (`0` `.aw-ui[hidden]`, `0` `!important`, `0` `innerHTML`).
import { drawThermalRadarCanvas } from './canvas.ts';
import type { RadarOrientation, RadarRangeM, ThermalRadarSnapshot } from './model.ts';

const STYLE_ID = 'aw-thermal-radar-css';
const CANVAS_SIZE_PX = 168;

const THERMAL_RADAR_CSS = `
.aw-thermal-radar-hud {
  position: fixed;
  top: 90px;
  right: 16px;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 214px;
  max-width: calc(100dvw - 24px);
  padding: 8px 10px;
  border-radius: 14px;
  border: 1px solid rgb(164 206 238 / 0.26);
  background: rgb(8 13 21 / 0.86);
  backdrop-filter: blur(12px);
  color: #edf3fa;
  font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  font-size: 11.5px;
  line-height: 1.35;
  font-variant-numeric: tabular-nums;
  box-shadow: 0 8px 26px rgb(0 0 0 / 0.46);
}
.aw-thermal-radar-hud[hidden],
.aw-thermal-radar-body[hidden],
html.aw-clean .aw-thermal-radar-hud,
body:has(.aw-ui.aw-clean) .aw-thermal-radar-hud {
  display: none;
}
.aw-thermal-radar-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.aw-thermal-radar-title {
  font-weight: 600;
  color: #8ee6c2;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-thermal-radar-controls {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.aw-thermal-radar-btn {
  pointer-events: auto;
  cursor: pointer;
  min-width: 24px;
  min-height: 24px;
  padding: 2px 7px;
  border-radius: 999px;
  border: 1px solid rgb(255 255 255 / 0.28);
  background: rgb(255 255 255 / 0.10);
  color: #edf3fa;
  font: 500 10.5px/1.2 inherit;
  white-space: nowrap;
}
.aw-thermal-radar-btn[aria-pressed="true"] {
  border-color: rgb(126 231 135 / 0.72);
  background: rgb(126 231 135 / 0.20);
  color: #eefef3;
}
.aw-thermal-radar-btn:focus-visible {
  outline: 2px solid #7ee787;
  outline-offset: 2px;
}
.aw-thermal-radar-body {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 5px;
}
.aw-thermal-radar-canvas {
  display: block;
  width: 168px;
  height: 168px;
  border-radius: 999px;
}
.aw-thermal-radar-readout {
  width: 100%;
  color: #d3e1ef;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-thermal-radar-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
@media (prefers-reduced-motion: reduce) {
  .aw-thermal-radar-hud,
  .aw-thermal-radar-btn {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-thermal-radar-hud {
    background: Canvas;
    color: CanvasText;
    border-color: ButtonBorder;
    box-shadow: none;
  }
  .aw-thermal-radar-title,
  .aw-thermal-radar-readout {
    color: CanvasText;
  }
  .aw-thermal-radar-btn {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonBorder;
  }
  .aw-thermal-radar-btn[aria-pressed="true"] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-thermal-radar-btn:focus-visible {
    outline-color: Highlight;
  }
}
@media (max-width: 680px) {
  .aw-thermal-radar-hud {
    top: 86px;
    right: 10px;
    width: 184px;
    padding: 6px 8px;
  }
  .aw-thermal-radar-canvas {
    width: 140px;
    height: 140px;
  }
}
`;

export interface ThermalRadarUiHandle {
  readonly hud: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly toggleButton: HTMLButtonElement;
  readonly rangeButton: HTMLButtonElement;
  readonly orientButton: HTMLButtonElement;
  readonly liveRegion: HTMLElement;
  isVisible(): boolean;
  setVisible(on: boolean): void;
  toggle(): boolean;
  update(
    snapshot: ThermalRadarSnapshot,
    opts?: {
      readonly reducedMotion?: boolean;
      readonly forcedColors?: boolean;
      readonly sweepPhaseRad?: number;
    },
  ): void;
  destroy(): void;
}

function formatRangeLabel(rangeM: RadarRangeM): string {
  return `${Math.round(rangeM / 1000)} km`;
}

function formatOrientLabel(orient: RadarOrientation): string {
  return orient === 'heading-up' ? 'HDG' : '+S';
}

function formatThermalDist(distM: number): string {
  if (!Number.isFinite(distM) || distM < 0) return '0 m';
  if (distM < 1000) return `${Math.round(distM)} m`;
  return `${(distM / 1000).toFixed(1)} km`;
}

/**
 * Mounts the collapsible Canvas 2D Flight Thermal & Weather Radar HUD onto `doc.body`.
 */
export function createThermalRadarUi(
  doc: Document,
  callbacks: {
    readonly onToggle?: (visible: boolean) => void;
    readonly onCycleRange?: () => RadarRangeM;
    readonly onToggleOrientation?: () => RadarOrientation;
  } = {},
): ThermalRadarUiHandle {
  let styleEl = doc.getElementById(STYLE_ID);
  if (!styleEl) {
    styleEl = doc.createElement('style');
    styleEl.id = STYLE_ID;
    styleEl.textContent = THERMAL_RADAR_CSS;
    styleEl.dataset.refCount = '0';
    doc.head.append(styleEl);
  }
  const prevRefs = Number.parseInt(styleEl.dataset.refCount ?? '0', 10);
  styleEl.dataset.refCount = String((Number.isFinite(prevRefs) && prevRefs > 0 ? prevRefs : 0) + 1);

  let destroyed = false;
  let visible = true;
  let lastRangeLabel = '';
  let lastOrientLabel = '';
  let lastLocalLine = '';
  let lastBestLine = '';

  const hud = doc.createElement('section');
  hud.className = 'aw-thermal-radar-hud';
  hud.setAttribute('role', 'region');
  hud.setAttribute('aria-label', 'Flight thermal and weather radar');
  hud.dataset.thermalRadar = 'hud';

  const header = doc.createElement('div');
  header.className = 'aw-thermal-radar-header';

  const titleEl = doc.createElement('span');
  titleEl.className = 'aw-thermal-radar-title';
  titleEl.textContent = 'Thermal Scope';

  const controls = doc.createElement('div');
  controls.className = 'aw-thermal-radar-controls';

  const rangeButton = doc.createElement('button');
  rangeButton.type = 'button';
  rangeButton.className = 'aw-thermal-radar-btn';
  rangeButton.dataset.action = 'cycle-radar-range';
  rangeButton.setAttribute('aria-label', 'Cycle radar range ring');
  rangeButton.textContent = '8 km';

  const orientButton = doc.createElement('button');
  orientButton.type = 'button';
  orientButton.className = 'aw-thermal-radar-btn';
  orientButton.dataset.action = 'toggle-radar-orientation';
  orientButton.setAttribute('aria-pressed', 'true');
  orientButton.setAttribute('aria-label', 'Toggle heading-up or spinward-up radar orientation');
  orientButton.textContent = 'HDG';

  const toggleButton = doc.createElement('button');
  toggleButton.type = 'button';
  toggleButton.className = 'aw-thermal-radar-btn';
  toggleButton.dataset.action = 'toggle-thermal-radar';
  toggleButton.setAttribute('aria-pressed', 'true');
  toggleButton.setAttribute('aria-label', 'Toggle thermal radar scope (Shift+T)');
  toggleButton.textContent = '⇧T';

  controls.append(rangeButton, orientButton, toggleButton);
  header.append(titleEl, controls);

  const body = doc.createElement('div');
  body.className = 'aw-thermal-radar-body';

  const canvas = doc.createElement('canvas');
  canvas.className = 'aw-thermal-radar-canvas';
  canvas.width = CANVAS_SIZE_PX;
  canvas.height = CANVAS_SIZE_PX;
  canvas.setAttribute('aria-hidden', 'true');

  const localLine = doc.createElement('div');
  localLine.className = 'aw-thermal-radar-readout';
  localLine.dataset.thermalRadar = 'local';
  localLine.textContent = 'Lift +0.0 m/s · Clear';

  const bestLine = doc.createElement('div');
  bestLine.className = 'aw-thermal-radar-readout';
  bestLine.dataset.thermalRadar = 'best';
  bestLine.textContent = 'Scanning thermals…';

  body.append(canvas, localLine, bestLine);

  const liveRegion = doc.createElement('div');
  liveRegion.className = 'aw-thermal-radar-sr';
  liveRegion.setAttribute('aria-live', 'polite');

  hud.append(header, body, liveRegion);

  let canvasCtx: CanvasRenderingContext2D | null = null;
  try {
    canvasCtx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
  } catch {
    canvasCtx = null;
  }

  const syncVisibility = () => {
    const cleanMode =
      doc.documentElement?.classList?.contains('aw-clean') === true ||
      doc.querySelector?.('.aw-ui.aw-clean') !== null;
    hud.hidden = cleanMode;
    body.hidden = !visible;
    rangeButton.hidden = !visible;
    orientButton.hidden = !visible;
    toggleButton.setAttribute('aria-pressed', String(visible));
  };

  const setVisible = (on: boolean) => {
    const next = Boolean(on);
    if (visible === next) {
      syncVisibility();
      return;
    }
    visible = next;
    syncVisibility();
    liveRegion.textContent = visible ? 'Thermal radar shown.' : 'Thermal radar collapsed.';
    try {
      callbacks.onToggle?.(visible);
    } catch {
      // Isolate observer callbacks.
    }
  };

  const onToggleClick = () => {
    setVisible(!visible);
  };
  const onRangeClick = () => {
    try {
      const next = callbacks.onCycleRange?.();
      if (next !== undefined) {
        const label = formatRangeLabel(next);
        rangeButton.textContent = label;
        liveRegion.textContent = `Radar range ${label}.`;
      }
    } catch {
      // Isolate callback throws.
    }
  };
  const onOrientClick = () => {
    try {
      const next = callbacks.onToggleOrientation?.();
      if (next !== undefined) {
        const label = formatOrientLabel(next);
        orientButton.textContent = label;
        orientButton.setAttribute('aria-pressed', String(next === 'heading-up'));
        liveRegion.textContent =
          next === 'heading-up' ? 'Radar heading-up mode.' : 'Radar spinward-up mode.';
      }
    } catch {
      // Isolate callback throws.
    }
  };

  const onHudKeyDown = (e: KeyboardEvent) => {
    if (!e) return;
    const isEscape = e.code === 'Escape' || e.key === 'Escape';
    const isToggle = e.code === 'KeyT' && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;
    if (isEscape || isToggle) return;
    e.stopPropagation();
  };

  toggleButton.addEventListener('click', onToggleClick);
  rangeButton.addEventListener('click', onRangeClick);
  orientButton.addEventListener('click', onOrientClick);
  hud.addEventListener('keydown', onHudKeyDown);

  doc.body.append(hud);
  syncVisibility();

  return {
    hud,
    canvas,
    toggleButton,
    rangeButton,
    orientButton,
    liveRegion,
    isVisible: () => visible,
    setVisible,
    toggle: () => {
      setVisible(!visible);
      return visible;
    },
    update(snapshot, opts = {}) {
      if (destroyed) return;
      syncVisibility();

      const rLabel = formatRangeLabel(snapshot.rangeM);
      if (rLabel !== lastRangeLabel) {
        lastRangeLabel = rLabel;
        rangeButton.textContent = rLabel;
      }
      const oLabel = formatOrientLabel(snapshot.orientation);
      if (oLabel !== lastOrientLabel) {
        lastOrientLabel = oLabel;
        orientButton.textContent = oLabel;
        orientButton.setAttribute('aria-pressed', String(snapshot.orientation === 'heading-up'));
      }

      const lift = snapshot.localThermal.liftMps;
      const liftStr = `${lift >= 0 ? '+' : ''}${lift.toFixed(1)} m/s`;
      const wx = snapshot.localWeather;
      const wxTag =
        wx && wx.precipKind !== 'none'
          ? `${wx.precipKind} ${Math.round(wx.precipRate * 100)}%`
          : snapshot.terminator.active
            ? `${snapshot.terminator.phase} band`
            : 'Clear';
      const nextLocal = `Lift ${liftStr} · ${wxTag}`;
      if (nextLocal !== lastLocalLine) {
        lastLocalLine = nextLocal;
        localLine.textContent = nextLocal;
      }

      const best = snapshot.nearestThermal;
      const nextBest = best
        ? `Best: ${best.kind} +${best.liftMps.toFixed(1)} · ${String(Math.round(best.bearingDeg)).padStart(3, '0')}° · ${formatThermalDist(best.distanceM)}`
        : snapshot.weatherCells.length > 0
          ? `${snapshot.weatherCells.length} wx cells in ${rLabel}`
          : `No thermals in ${rLabel}`;
      if (nextBest !== lastBestLine) {
        lastBestLine = nextBest;
        bestLine.textContent = nextBest;
      }

      if (visible && !hud.hidden && canvasCtx) {
        drawThermalRadarCanvas(
          canvasCtx,
          snapshot,
          canvas.width || CANVAS_SIZE_PX,
          canvas.height || CANVAS_SIZE_PX,
          opts,
        );
      }
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      hud.removeEventListener('keydown', onHudKeyDown);
      toggleButton.removeEventListener('click', onToggleClick);
      rangeButton.removeEventListener('click', onRangeClick);
      orientButton.removeEventListener('click', onOrientClick);
      hud.remove();
      if (styleEl) {
        const cur = Number.parseInt(styleEl.dataset.refCount ?? '1', 10);
        const next = Math.max(0, (Number.isFinite(cur) ? cur : 1) - 1);
        if (next === 0) {
          styleEl.remove();
        } else {
          styleEl.dataset.refCount = String(next);
        }
      }
    },
  };
}
