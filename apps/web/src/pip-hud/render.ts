// Zero-innerHTML WCAG 2.2 AA DOM renderer & stylesheet for the Document Picture-in-Picture
// Telemetry / Compass / Ring Coordinates mini-HUD (Refs #4800).
import { formatAltitude, formatRimOffset, formatSpeed } from './telemetry.ts';
import type { PipHudTelemetrySnapshot } from './types.ts';

export const PIP_HUD_STYLE_ATTR = 'data-aw-pip-hud-style';
export const PIP_TRIGGER_STYLE_ATTR = 'data-aw-pip-trigger-style';

/** Scoped stylesheet injected into the opener document only when `createPipHudTrigger` mounts. */
export const PIP_TRIGGER_CSS = `
.aw-pip-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid rgba(148, 163, 184, 0.42);
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.86);
  color: #f8fafc;
  padding: 6px 12px;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  font-size: 12px;
  font-weight: 600;
  line-height: 1.2;
  cursor: pointer;
}
.aw-pip-trigger:hover {
  background: rgba(30, 41, 59, 0.96);
  border-color: rgba(186, 230, 253, 0.72);
}
.aw-pip-trigger[aria-pressed='true'] {
  background: rgba(14, 116, 144, 0.9);
  border-color: #7dd3fc;
  color: #f8fafc;
}
.aw-pip-trigger:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  .aw-pip-trigger {
    transition: none;
  }
}
@media (forced-colors: active) {
  .aw-pip-trigger,
  .aw-pip-trigger:hover {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    forced-color-adjust: auto;
  }
  .aw-pip-trigger[aria-pressed='true'] {
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
    forced-color-adjust: auto;
  }
  .aw-pip-trigger:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

/** Standalone stylesheet injected into the Document Picture-in-Picture window `<head>`. */
export const PIP_HUD_CSS = `
:root {
  color-scheme: dark;
}
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  min-height: 100dvh;
  background: #0a1018;
  color: #f1f5f9;
  font-family: ui-sans-serif, system-ui, -apple-system, sans-serif;
  box-sizing: border-box;
}
.aw-pip-root {
  box-sizing: border-box;
  width: 100%;
  max-width: 100dvw;
  min-height: 100dvh;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  background: linear-gradient(180deg, #0d1624 0%, #09101a 100%);
  color: #f1f5f9;
  font-variant-numeric: tabular-nums;
}
.aw-pip-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  border-bottom: 1px solid rgba(148, 163, 184, 0.28);
  padding-bottom: 8px;
}
.aw-pip-title-wrap {
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.aw-pip-ring {
  margin: 0;
  font-size: 14px;
  font-weight: 700;
  color: #f8fafc;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-pip-meta {
  font-size: 11px;
  color: #cbd5e1;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-pip-return {
  appearance: none;
  flex-shrink: 0;
  border: 1px solid rgba(148, 163, 184, 0.45);
  border-radius: 999px;
  background: rgba(15, 23, 42, 0.9);
  color: #f8fafc;
  padding: 5px 10px;
  font-size: 11px;
  font-weight: 600;
  cursor: pointer;
}
.aw-pip-return:hover {
  background: rgba(30, 41, 59, 0.98);
  border-color: rgba(186, 230, 253, 0.72);
}
.aw-pip-return:focus-visible {
  outline: 2px solid #38bdf8;
  outline-offset: 2px;
}
.aw-pip-return[hidden] {
  display: none;
}
.aw-pip-compass {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid rgba(56, 189, 248, 0.35);
  background: rgba(15, 23, 42, 0.78);
}
.aw-pip-heading {
  font-size: 20px;
  font-weight: 700;
  letter-spacing: 0.02em;
  color: #f8fafc;
}
.aw-pip-bearing {
  font-size: 12px;
  font-weight: 600;
  color: #bae6fd;
  text-align: right;
}
.aw-pip-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.aw-pip-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px;
  border-radius: 8px;
  background: rgba(15, 23, 42, 0.65);
  border: 1px solid rgba(148, 163, 184, 0.22);
  min-width: 0;
}
.aw-pip-label {
  font-size: 10px;
  text-transform: uppercase;
  letter-spacing: 0.06em;
  color: #a8b8cc;
}
.aw-pip-value {
  font-size: 13px;
  font-weight: 600;
  color: #f8fafc;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
@media (prefers-reduced-motion: reduce) {
  .aw-pip-root,
  .aw-pip-return {
    transition: none;
  }
}
@media (forced-colors: active) {
  html, body, .aw-pip-root, .aw-pip-compass, .aw-pip-cell {
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
    forced-color-adjust: auto;
  }
  .aw-pip-return,
  .aw-pip-return:hover {
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    forced-color-adjust: auto;
  }
  .aw-pip-return:focus-visible {
    outline: 2px solid Highlight;
  }
}
`;

export interface PipHudView {
  readonly root: HTMLElement;
  readonly returnButton: HTMLButtonElement;
  update(snapshot: PipHudTelemetrySnapshot): void;
  setInPip(inPip: boolean): void;
  destroy(): void;
}

function setTextIfChanged(el: HTMLElement, text: string): void {
  if (el.textContent !== text) {
    el.textContent = text;
  }
}

/** Injects the standalone PiP HUD stylesheet once into `pipDoc.head`. */
export function injectPipStyles(pipDoc: Document): HTMLStyleElement | null {
  try {
    const existing = pipDoc.head?.querySelector?.(`style[${PIP_HUD_STYLE_ATTR}]`) ?? null;
    if (existing) return existing as HTMLStyleElement;
    const style = pipDoc.createElement('style');
    style.setAttribute(PIP_HUD_STYLE_ATTR, '1');
    style.textContent = PIP_HUD_CSS;
    (pipDoc.head ?? pipDoc.documentElement)?.appendChild?.(style);
    return style;
  } catch {
    return null;
  }
}

/** Injects the scoped trigger button stylesheet once into the opener document `<head>`. */
export function injectPipTriggerStyles(doc: Document): HTMLStyleElement | null {
  try {
    const existing = doc.head?.querySelector?.(`style[${PIP_TRIGGER_STYLE_ATTR}]`) ?? null;
    if (existing) return existing as HTMLStyleElement;
    const style = doc.createElement('style');
    style.setAttribute(PIP_TRIGGER_STYLE_ATTR, '1');
    style.textContent = PIP_TRIGGER_CSS;
    (doc.head ?? doc.documentElement)?.appendChild?.(style);
    return style;
  } catch {
    return null;
  }
}

/**
 * Builds the zero-`innerHTML` PiP mini-HUD DOM tree using `doc.createElement` and updates only
 * changed text nodes in place on each telemetry refresh.
 */
export function createPipHudView(doc: Document, onReturnClick: () => void): PipHudView {
  const root = doc.createElement('section');
  root.className = 'aw-pip-root';
  root.setAttribute('role', 'region');
  root.setAttribute('aria-label', 'Arcward Telemetry Mini-HUD');

  const head = doc.createElement('header');
  head.className = 'aw-pip-head';

  const titleWrap = doc.createElement('div');
  titleWrap.className = 'aw-pip-title-wrap';

  const ringEl = doc.createElement('h1');
  ringEl.className = 'aw-pip-ring';
  ringEl.textContent = 'Arcward Ring';

  const metaEl = doc.createElement('div');
  metaEl.className = 'aw-pip-meta';
  metaEl.textContent = 'Open Ring';

  titleWrap.appendChild(ringEl);
  titleWrap.appendChild(metaEl);

  const returnBtn = doc.createElement('button');
  returnBtn.type = 'button';
  returnBtn.className = 'aw-pip-return';
  returnBtn.setAttribute('aria-label', 'Return HUD to main tab');
  returnBtn.textContent = 'Return';
  const handleReturn = (): void => {
    onReturnClick();
  };
  returnBtn.addEventListener('click', handleReturn);

  head.appendChild(titleWrap);
  head.appendChild(returnBtn);
  root.appendChild(head);

  const compass = doc.createElement('div');
  compass.className = 'aw-pip-compass';

  const headingEl = doc.createElement('div');
  headingEl.className = 'aw-pip-heading';
  headingEl.textContent = '000° N';

  const bearingEl = doc.createElement('div');
  bearingEl.className = 'aw-pip-bearing';
  bearingEl.textContent = 'Spinward';

  compass.appendChild(headingEl);
  compass.appendChild(bearingEl);
  root.appendChild(compass);

  const grid = doc.createElement('div');
  grid.className = 'aw-pip-grid';

  const makeCell = (label: string, initialValue: string): HTMLElement => {
    const cell = doc.createElement('div');
    cell.className = 'aw-pip-cell';
    const labelEl = doc.createElement('span');
    labelEl.className = 'aw-pip-label';
    labelEl.textContent = label;
    const valueEl = doc.createElement('span');
    valueEl.className = 'aw-pip-value';
    valueEl.textContent = initialValue;
    cell.appendChild(labelEl);
    cell.appendChild(valueEl);
    grid.appendChild(cell);
    return valueEl;
  };

  const sectorEl = makeCell('Sector', '--');
  const altitudeEl = makeCell('Altitude', '0 m');
  const speedEl = makeCell('Speed', '0.0 m/s');
  const timeEl = makeCell('Local Time', '--:-- LT');
  const coordsEl = makeCell('Arc / Rim', '0.0° · Axis');
  const modeEl = makeCell('Mode', 'Walk');

  root.appendChild(grid);

  let destroyed = false;

  return {
    root,
    returnButton: returnBtn,
    update(snapshot) {
      if (destroyed) return;
      const degPadded = String(snapshot.headingDeg).padStart(3, '0');
      setTextIfChanged(ringEl, snapshot.ringName);
      setTextIfChanged(metaEl, `${snapshot.habitatLabel} · ${snapshot.ringClass}`);
      setTextIfChanged(headingEl, `${degPadded}° ${snapshot.cardinal}`);
      setTextIfChanged(bearingEl, snapshot.ringDirection);
      setTextIfChanged(sectorEl, snapshot.sectorWord);
      setTextIfChanged(altitudeEl, formatAltitude(snapshot.altitudeM));
      setTextIfChanged(speedEl, formatSpeed(snapshot.speedMps));
      setTextIfChanged(timeEl, `${snapshot.localTimeLabel} (${snapshot.solarPhase})`);
      setTextIfChanged(
        coordsEl,
        `${snapshot.arcDeg.toFixed(1)}° · ${formatRimOffset(snapshot.rimOffsetKm)}`,
      );
      setTextIfChanged(modeEl, snapshot.modeLabel);
    },
    setInPip(inPip) {
      if (destroyed) return;
      returnBtn.hidden = !inPip;
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      try {
        returnBtn.removeEventListener('click', handleReturn);
      } catch {
        // Ignore teardown errors on closed PiP documents.
      }
      try {
        root.remove();
      } catch {
        // Ignore closed-document removal errors.
      }
    },
  };
}
