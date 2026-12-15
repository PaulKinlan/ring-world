// Lazy-loaded Live Ringworld Orbital & O'Neill Cross-Section Mini-Map widget (`?flags=ring-minimap`, #3377, v2 #3872, v3 Wave 700, v4 M3/M4/M5 tactical pins).
// `#5106`-clean: zero `innerHTML`, zero `.aw-ui[hidden]`, zero `!important`, `html.aw-clean` + `body:has(.aw-ui.aw-clean)`.
import type { RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { localizeShortcutLabel } from '../keyboard-guards.ts';
import {
  buildMinimapShareUrl,
  computeMinimapSnapshot,
  createMinimapDiagram,
  formatAltitudeGravityCaption,
  isRingMinimapCleanViewActive,
  MINIMAP_ZOOM_SCALES,
  type MinimapDiagramDom,
  type MinimapSnapshot,
  type MinimapZoomScale,
  RING_MINIMAP_EVENT,
  RING_MINIMAP_HOTKEY,
  shouldHandleRingMinimapEscape,
  shouldIgnoreRingMinimapHotkey,
} from './diagram.ts';
import {
  formatMinimapPinsSummary,
  MINIMAP_TACTICAL_EVENTS,
  type MinimapTacticalPin,
  parseMinimapTacticalEvent,
  pruneExpiredMinimapPins,
  upsertMinimapTacticalPin,
} from './pins.ts';

const STYLE_ID = 'aw-ring-minimap-style';
const CARD_ID = 'aw-ring-minimap-card';
const REFRESH_MS = 250;
const COPY_STATUS_RESET_MS = 3200;

const styleRefCounts = new WeakMap<Document, number>();

export const RING_MINIMAP_CSS = `
.aw-rm-root {
  position: fixed;
  top: 112px;
  right: 372px;
  z-index: 15; /* HUD ladder: resting launcher (#4734) */
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  box-sizing: border-box;
  font: 500 12px/1.35 system-ui, -apple-system, sans-serif;
  color: #edf6ff;
  pointer-events: auto;
}
.aw-rm-root:has(.aw-rm-card:not([hidden])) {
  z-index: 50; /* HUD ladder: open non-modal drawer (#4734) */
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-rm-root {
  top: 156px;
}
.aw-rm-trigger {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border-radius: 999px;
  border: 1px solid rgba(180, 224, 255, 0.4);
  background: rgba(10, 16, 24, 0.9);
  color: #edf6ff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  backdrop-filter: blur(8px);
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.32);
}
.aw-rm-trigger:hover,
.aw-rm-trigger:focus-visible {
  background: rgba(24, 38, 56, 0.96);
  outline: 2px solid #8cd2ff;
  outline-offset: 2px;
}
.aw-rm-card {
  box-sizing: border-box;
  width: 214px;
  max-width: calc(100dvw - 24px);
  max-height: max(180px, calc(100dvh - 280px));
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 10px;
  border-radius: 12px;
  border: 1px solid rgba(180, 224, 255, 0.34);
  background: rgba(10, 16, 24, 0.94);
  backdrop-filter: blur(12px);
  box-shadow: 0 12px 28px rgba(0, 0, 0, 0.46);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
}
@media (max-width: 980px) {
  .aw-rm-root {
    top: 60px;
    right: 12px;
  }
  :where(body:has(.aw-p-help:not([hidden]))) .aw-rm-root,
  :where(body:has(.aw-oneill-pill:not([hidden]))) .aw-rm-root,
  :where(body:has(.aw-first-light:not([hidden]))) .aw-rm-root {
    top: 108px;
  }
  :where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-rm-root {
    top: 152px;
  }
  :where(body:has(.aw-p-options:not([hidden]))) .aw-rm-root {
    top: 156px;
  }
  :where(body:has(.aw-p-tool-dock:not([hidden]))) .aw-rm-root {
    top: 204px;
  }
}
@media (max-width: 600px) {
  .aw-rm-root {
    left: 12px;
    right: 12px;
    max-width: calc(100dvw - 24px);
  }
  .aw-rm-card {
    width: 100%;
    max-width: calc(100dvw - 24px);
  }
}
:where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-rm-card {
  max-height: max(180px, calc(100dvh - 380px));
}
:where(body:has(.aw-toast.aw-show)) .aw-rm-card,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-rm-card {
  max-height: max(180px, calc(100dvh - 448px));
}
.aw-rm-card[hidden] {
  display: none;
}
.aw-rm-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  width: 100%;
  gap: 6px;
}
.aw-rm-title {
  margin: 0;
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.04em;
  text-transform: uppercase;
  color: #9fd0ff;
}
.aw-rm-mode-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 10px;
  font-weight: 700;
  background: #1c2a3a;
  color: #d8e6f5;
}
.aw-rm-svg {
  display: block;
  width: 148px;
  height: 148px;
}
.aw-rm-svg [hidden] {
  display: none;
}
.aw-rm-readout {
  width: 100%;
  font-size: 11px;
  font-weight: 600;
  text-align: center;
  color: #edf6ff;
}
.aw-rm-bar-wrap {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.aw-rm-bar-labels {
  display: flex;
  justify-content: space-between;
  font-size: 10px;
  color: #c4dcf2;
}
.aw-rm-bar-track {
  position: relative;
  width: 100%;
  height: 8px;
  border-radius: 999px;
  background: #1c2a3a;
  border: 1px solid rgba(180, 224, 255, 0.26);
}
.aw-rm-bar-marker {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 8px;
  height: 8px;
  border-radius: 999px;
  background: #7be0c3;
  border: 1px solid #071620;
  transform: translate(-50%, -50%);
}
.aw-rm-sub {
  width: 100%;
  font-size: 10px;
  text-align: center;
  color: #c4dcf2;
}
.aw-rm-strip-legend {
  width: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 2px;
  font-size: 10px;
  color: #d8e6f5;
}
.aw-rm-strip-legend[hidden] {
  display: none;
}
.aw-rm-strip-swatches {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 10px;
}
.aw-rm-swatch-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.aw-rm-swatch-land {
  display: inline-block;
  width: 10px;
  height: 4px;
  border-radius: 2px;
  background: #3fd490;
}
.aw-rm-swatch-window {
  display: inline-block;
  width: 10px;
  height: 4px;
  border-radius: 2px;
  background: #5ce1ff;
  border-bottom: 1px dashed #dffaff;
}
.aw-rm-next-window {
  font-size: 10px;
  color: #9fd0ff;
}
.aw-rm-caption {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding-top: 5px;
  border-top: 1px solid rgba(180, 224, 255, 0.2);
  font-size: 10px;
  color: #d8e6f5;
}
.aw-rm-gen {
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 10px;
  font-weight: 600;
  color: #9fd0ff;
  background: #162435;
  padding: 1px 5px;
  border-radius: 4px;
  max-width: 112px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-rm-alt {
  font-weight: 600;
  color: #edf6ff;
  white-space: nowrap;
}
.aw-rm-habitat-meta {
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 10px;
  color: #d8e6f5;
}
.aw-rm-habitat-class {
  font-weight: 700;
  color: #e6f4ff;
  white-space: nowrap;
}
.aw-rm-strip-status {
  color: #9fd0ff;
  font-weight: 600;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.aw-rm-zoom-bar {
  width: 100%;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}
.aw-rm-zoom-btn {
  appearance: none;
  padding: 3px 4px;
  border-radius: 6px;
  border: 1px solid rgba(180, 224, 255, 0.32);
  background: #162435;
  color: #e6f3ff;
  font: inherit;
  font-size: 10px;
  font-weight: 600;
  cursor: pointer;
}
.aw-rm-zoom-btn:hover,
.aw-rm-zoom-btn:focus-visible {
  background: #223750;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-rm-zoom-btn[aria-pressed="true"] {
  border-color: #7be0c3;
  background: #7be0c3;
  color: #071620;
  font-weight: 700;
}
.aw-rm-actions {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.aw-rm-copy-btn {
  appearance: none;
  width: 100%;
  padding: 4px 8px;
  border-radius: 7px;
  border: 1px solid #7dd3fc;
  background: #075985;
  color: #f8fafc;
  font: inherit;
  font-size: 10.5px;
  font-weight: 700;
  cursor: pointer;
}
.aw-rm-copy-btn:hover,
.aw-rm-copy-btn:focus-visible {
  background: #0369a1;
  outline: 2px solid #8cd2ff;
  outline-offset: 1px;
}
.aw-rm-copy-status {
  width: 100%;
  font-size: 10px;
  text-align: center;
  color: #bae6fd;
  min-height: 13px;
}
.aw-rm-copy-status:empty {
  display: none;
}
.aw-rm-pins-summary {
  width: 100%;
  font-size: 10px;
  font-weight: 600;
  text-align: center;
  color: #bae6fd;
  padding: 2px 4px;
  border-radius: 5px;
  background: rgba(22, 36, 53, 0.88);
}
.aw-rm-pins-summary[hidden],
.aw-rm-root[hidden] {
  display: none;
}
html.aw-clean .aw-rm-root,
body.aw-clean .aw-rm-root,
.aw-ui.aw-clean .aw-rm-root,
body:has(.aw-ui.aw-clean) .aw-rm-root,
.aw-clean .aw-rm-root {
  display: none;
}
@media (forced-colors: active) {
  .aw-rm-card,
  .aw-rm-mode-badge,
  .aw-rm-gen,
  .aw-rm-pins-summary {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 1px solid CanvasText;
  }
  .aw-rm-title,
  .aw-rm-readout,
  .aw-rm-sub,
  .aw-rm-habitat-class,
  .aw-rm-strip-status,
  .aw-rm-next-window,
  .aw-rm-alt,
  .aw-rm-copy-status {
    color: inherit;
  }
  .aw-rm-trigger,
  .aw-rm-trigger:hover,
  .aw-rm-zoom-btn,
  .aw-rm-zoom-btn:hover,
  .aw-rm-copy-btn,
  .aw-rm-copy-btn:hover {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 1px solid ButtonText;
  }
  .aw-rm-trigger:hover,
  .aw-rm-zoom-btn:hover,
  .aw-rm-copy-btn:hover {
    border-color: Highlight;
  }
  .aw-rm-trigger:disabled,
  .aw-rm-trigger:disabled:hover,
  .aw-rm-zoom-btn:disabled,
  .aw-rm-zoom-btn:disabled:hover,
  .aw-rm-copy-btn:disabled,
  .aw-rm-copy-btn:disabled:hover {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-rm-zoom-btn[aria-pressed="true"],
  .aw-rm-zoom-btn[aria-pressed="true"]:hover,
  .aw-rm-zoom-btn[aria-pressed="true"]:focus-visible {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border: 1px solid Highlight;
  }
  .aw-rm-trigger:focus-visible,
  .aw-rm-zoom-btn:focus-visible,
  .aw-rm-copy-btn:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-rm-trigger,
  .aw-rm-zoom-btn,
  .aw-rm-copy-btn,
  .aw-rm-bar-marker,
  .aw-rm-svg [data-marker="heading-cone"] {
    transition: none;
  }
}
`;

export interface RingMinimapController {
  readonly open: boolean;
  readonly zoom: MinimapZoomScale;
  readonly snapshot: MinimapSnapshot | null;
  setOpen(open: boolean): void;
  setZoom(zoom: MinimapZoomScale): void;
  copyPositionLink(): Promise<boolean>;
  tacticalPins(): readonly MinimapTacticalPin[];
  refresh(): MinimapSnapshot | null;
  stop(): void;
}

export interface AttachRingMinimapOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly startOpen?: boolean;
  readonly mountTrigger?: boolean;
  readonly initialZoom?: MinimapZoomScale;
  readonly refreshMs?: number;
  readonly copyText?: (text: string) => Promise<void> | void;
  readonly nowMs?: () => number;
}

function safeCall(fn: (() => void) | undefined): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate DOM, channel, or timer errors cleanly.
  }
}

function acquireStyle(doc: Document): () => void {
  if (!doc?.head || typeof doc.createElement !== 'function') return () => {};
  let owned = false;
  try {
    const prev = styleRefCounts.get(doc) ?? 0;
    styleRefCounts.set(doc, prev + 1);
    owned = true;
    const existing = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
    if (!existing) {
      const style = doc.createElement('style');
      style.id = STYLE_ID;
      style.textContent = RING_MINIMAP_CSS;
      doc.head.appendChild(style);
    }
  } catch {
    // Ignore style injection errors on minimal stubs.
  }
  return () => {
    if (!owned) return;
    owned = false;
    try {
      const next = Math.max(0, (styleRefCounts.get(doc) ?? 1) - 1);
      if (next === 0) {
        styleRefCounts.delete(doc);
        const el = typeof doc.getElementById === 'function' ? doc.getElementById(STYLE_ID) : null;
        el?.remove?.();
      } else {
        styleRefCounts.set(doc, next);
      }
    } catch {
      // Ignore cleanup failures.
    }
  };
}

function readPoseAndTime(app: App): { pos: RingPos; timeS: number; yawRad?: number } {
  try {
    const cur = app?.readCurrentView?.();
    const live = app?.readLiveView?.();
    const pos = live?.pos ?? cur?.pos ?? { ts0: 0, s: 0, u: 0, h: 2 };
    const timeS =
      cur && typeof cur.timeS === 'number' && Number.isFinite(cur.timeS) ? cur.timeS : 0;
    const rawYaw = live?.look?.[0] ?? cur?.look?.[0];
    const yawRad = typeof rawYaw === 'number' && Number.isFinite(rawYaw) ? rawYaw : undefined;
    return { pos, timeS, yawRad };
  } catch {
    return { pos: { ts0: 0, s: 0, u: 0, h: 2 }, timeS: 0 };
  }
}

interface MinimapDom {
  readonly root: HTMLElement;
  readonly trigger: HTMLButtonElement;
  readonly card: HTMLElement;
  readonly titleEl: HTMLElement;
  readonly badgeEl: HTMLElement;
  readonly habitatClassEl: HTMLElement;
  readonly stripStatusEl: HTMLElement;
  readonly zoomButtons: ReadonlyMap<MinimapZoomScale, HTMLButtonElement>;
  readonly diagram: MinimapDiagramDom;
  readonly readoutEl: HTMLElement;
  readonly stripLegendEl: HTMLElement;
  readonly nextWindowEl: HTMLElement;
  readonly barLeftLabel: HTMLElement;
  readonly barRightLabel: HTMLElement;
  readonly barMarker: HTMLElement;
  readonly subEl: HTMLElement;
  readonly genEl: HTMLElement;
  readonly altEl: HTMLElement;
  readonly pinsSummaryEl: HTMLElement;
  readonly copyStatusEl: HTMLElement;
  readonly remove: () => void;
}

function mountMinimapDom(
  doc: Document,
  onToggle: () => void,
  onSelectZoom: (zoom: MinimapZoomScale) => void,
  onCopyPosition: () => void,
  mountTrigger: boolean,
): MinimapDom | null {
  if (!doc?.body || typeof doc.createElement !== 'function') return null;
  try {
    const releaseStyle = acquireStyle(doc);
    const root = doc.createElement('div');
    root.className = 'aw-rm-root';
    root.dataset.panel = 'ring-minimap';

    const trigger = doc.createElement('button');
    trigger.type = 'button';
    trigger.className = 'aw-rm-trigger';
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', CARD_ID);
    trigger.setAttribute('aria-keyshortcuts', RING_MINIMAP_HOTKEY);
    trigger.textContent = `Ring Map · ${localizeShortcutLabel(RING_MINIMAP_HOTKEY, doc.defaultView?.navigator)}`;
    trigger.addEventListener('click', onToggle);

    const card = doc.createElement('div');
    card.id = CARD_ID;
    card.className = 'aw-rm-card';
    card.setAttribute('role', 'region');
    card.setAttribute('aria-label', "Ringworld Orbital & O'Neill Cross-Section Mini-Map");

    const header = doc.createElement('div');
    header.className = 'aw-rm-header';
    const titleEl = doc.createElement('h3');
    titleEl.className = 'aw-rm-title';
    titleEl.textContent = 'Orbital Map';
    const badgeEl = doc.createElement('span');
    badgeEl.className = 'aw-rm-mode-badge';
    badgeEl.textContent = 'RING';
    header.appendChild(titleEl);
    header.appendChild(badgeEl);
    card.appendChild(header);

    const habitatMeta = doc.createElement('div');
    habitatMeta.className = 'aw-rm-habitat-meta';
    habitatMeta.dataset.minimapMeta = 'habitat';
    const habitatClassEl = doc.createElement('span');
    habitatClassEl.className = 'aw-rm-habitat-class';
    habitatClassEl.dataset.minimapCaption = 'habitat-class';
    habitatClassEl.textContent = 'Open Ring';
    const stripStatusEl = doc.createElement('span');
    stripStatusEl.className = 'aw-rm-strip-status';
    stripStatusEl.dataset.minimapCaption = 'strip-status';
    stripStatusEl.textContent = 'Classic Ringworld';
    habitatMeta.appendChild(habitatClassEl);
    habitatMeta.appendChild(stripStatusEl);
    card.appendChild(habitatMeta);

    const removers: Array<() => void> = [];
    const zoomBar = doc.createElement('div');
    zoomBar.className = 'aw-rm-zoom-bar';
    zoomBar.dataset.minimapZoomBar = 'true';
    zoomBar.setAttribute('role', 'group');
    zoomBar.setAttribute('aria-label', 'Mini-map scale zoom');
    const zoomButtons = new Map<MinimapZoomScale, HTMLButtonElement>();
    for (const z of MINIMAP_ZOOM_SCALES) {
      const btn = doc.createElement('button') as HTMLButtonElement;
      btn.type = 'button';
      btn.className = 'aw-rm-zoom-btn';
      btn.dataset.minimapZoom = z.id;
      btn.setAttribute('aria-pressed', z.id === 'full' ? 'true' : 'false');
      btn.textContent = z.label;
      const onZoomClick = () => onSelectZoom(z.id);
      btn.addEventListener('click', onZoomClick);
      removers.push(() => btn.removeEventListener('click', onZoomClick));
      zoomButtons.set(z.id, btn);
      zoomBar.appendChild(btn);
    }
    card.appendChild(zoomBar);

    const diagram = createMinimapDiagram(doc);
    card.appendChild(diagram.svg);

    const readoutEl = doc.createElement('div');
    readoutEl.className = 'aw-rm-readout';
    readoutEl.textContent = 'Az 0.0° · Day';
    card.appendChild(readoutEl);

    const stripLegendEl = doc.createElement('div');
    stripLegendEl.className = 'aw-rm-strip-legend';
    stripLegendEl.dataset.minimapLegend = 'option-b';
    stripLegendEl.hidden = true;
    const stripSwatches = doc.createElement('div');
    stripSwatches.className = 'aw-rm-strip-swatches';
    const landItem = doc.createElement('span');
    landItem.className = 'aw-rm-swatch-item';
    const landChip = doc.createElement('span');
    landChip.className = 'aw-rm-swatch-land';
    landChip.setAttribute('aria-hidden', 'true');
    const landTxt = doc.createElement('span');
    landTxt.textContent = 'Land';
    landItem.appendChild(landChip);
    landItem.appendChild(landTxt);
    const windowItem = doc.createElement('span');
    windowItem.className = 'aw-rm-swatch-item';
    const windowChip = doc.createElement('span');
    windowChip.className = 'aw-rm-swatch-window';
    windowChip.setAttribute('aria-hidden', 'true');
    const windowTxt = doc.createElement('span');
    windowTxt.textContent = '60° Glass';
    windowItem.appendChild(windowChip);
    windowItem.appendChild(windowTxt);
    stripSwatches.appendChild(landItem);
    stripSwatches.appendChild(windowItem);
    const nextWindowEl = doc.createElement('div');
    nextWindowEl.className = 'aw-rm-next-window';
    nextWindowEl.dataset.minimapCaption = 'next-window';
    stripLegendEl.appendChild(stripSwatches);
    stripLegendEl.appendChild(nextWindowEl);
    card.appendChild(stripLegendEl);

    const barWrap = doc.createElement('div');
    barWrap.className = 'aw-rm-bar-wrap';
    const barLabels = doc.createElement('div');
    barLabels.className = 'aw-rm-bar-labels';
    const barLeftLabel = doc.createElement('span');
    barLeftLabel.textContent = '-W/2 Rim';
    const barRightLabel = doc.createElement('span');
    barRightLabel.textContent = '+W/2 Rim';
    barLabels.appendChild(barLeftLabel);
    barLabels.appendChild(barRightLabel);

    const barTrack = doc.createElement('div');
    barTrack.className = 'aw-rm-bar-track';
    const barMarker = doc.createElement('div');
    barMarker.className = 'aw-rm-bar-marker';
    barMarker.dataset.marker = 'across-dot';
    barTrack.appendChild(barMarker);

    barWrap.appendChild(barLabels);
    barWrap.appendChild(barTrack);
    card.appendChild(barWrap);

    const subEl = doc.createElement('div');
    subEl.className = 'aw-rm-sub';
    subEl.textContent = 'Rim 0 m · 0 m AGL';
    card.appendChild(subEl);

    const captionEl = doc.createElement('div');
    captionEl.className = 'aw-rm-caption';
    captionEl.dataset.minimapFooter = 'caption';
    const genEl = doc.createElement('span');
    genEl.className = 'aw-rm-gen';
    genEl.dataset.minimapCaption = 'generator';
    genEl.textContent = 'ring-v1';
    const altEl = doc.createElement('span');
    altEl.className = 'aw-rm-alt';
    altEl.dataset.minimapCaption = 'altitude';
    altEl.textContent = '0 m AGL';
    captionEl.appendChild(genEl);
    captionEl.appendChild(altEl);
    card.appendChild(captionEl);

    const pinsSummaryEl = doc.createElement('div');
    pinsSummaryEl.className = 'aw-rm-pins-summary';
    pinsSummaryEl.dataset.minimapPinsSummary = 'true';
    pinsSummaryEl.setAttribute('role', 'status');
    pinsSummaryEl.setAttribute('aria-live', 'polite');
    pinsSummaryEl.hidden = true;
    card.appendChild(pinsSummaryEl);

    const actionsEl = doc.createElement('div');
    actionsEl.className = 'aw-rm-actions';
    const copyBtn = doc.createElement('button') as HTMLButtonElement;
    copyBtn.type = 'button';
    copyBtn.className = 'aw-rm-copy-btn';
    copyBtn.dataset.action = 'copy-position-link';
    copyBtn.setAttribute('aria-label', 'Copy shareable position link');
    copyBtn.textContent = 'Copy Position Link';
    const onCopyClick = () => onCopyPosition();
    copyBtn.addEventListener('click', onCopyClick);
    removers.push(() => copyBtn.removeEventListener('click', onCopyClick));

    const copyStatusEl = doc.createElement('div');
    copyStatusEl.className = 'aw-rm-copy-status';
    copyStatusEl.dataset.minimapCopyStatus = 'true';
    copyStatusEl.setAttribute('role', 'status');
    copyStatusEl.setAttribute('aria-live', 'polite');

    actionsEl.appendChild(copyBtn);
    actionsEl.appendChild(copyStatusEl);
    card.appendChild(actionsEl);

    const onKeyStop = (ev: Event) => {
      const ke = ev as KeyboardEvent;
      const isPlainCleanViewToggle =
        ke.code === 'KeyH' && !ke.altKey && !ke.shiftKey && !ke.ctrlKey && !ke.metaKey;
      if (
        ke.code === 'Escape' ||
        isPlainCleanViewToggle ||
        (ke.altKey && ke.shiftKey && !ke.ctrlKey && !ke.metaKey && ke.code === 'Digit5')
      ) {
        return;
      }
      ev.stopPropagation();
    };
    root.addEventListener('keydown', onKeyStop);

    if (mountTrigger) {
      root.appendChild(trigger);
    }
    root.appendChild(card);
    doc.body.appendChild(root);

    return {
      root,
      trigger,
      card,
      titleEl,
      badgeEl,
      habitatClassEl,
      stripStatusEl,
      zoomButtons,
      diagram,
      readoutEl,
      stripLegendEl,
      nextWindowEl,
      barLeftLabel,
      barRightLabel,
      barMarker,
      subEl,
      genEl,
      altEl,
      pinsSummaryEl,
      copyStatusEl,
      remove() {
        safeCall(() => trigger.removeEventListener('click', onToggle));
        safeCall(() => root.removeEventListener('keydown', onKeyStop));
        for (const fn of removers) safeCall(fn);
        zoomButtons.clear();
        safeCall(() => root.remove());
        safeCall(releaseStyle);
      },
    };
  } catch {
    return null;
  }
}

/** Attaches the live SVG Ringworld Orbital & O'Neill Cross-Section Mini-Map cleanly to `app`. */
export function attachRingMinimap(
  app: App,
  opts: AttachRingMinimapOptions = {},
): RingMinimapController {
  const safeOpts: AttachRingMinimapOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const mountTrigger = safeOpts.mountTrigger !== false;
  const refreshMs =
    typeof safeOpts.refreshMs === 'number' &&
    Number.isFinite(safeOpts.refreshMs) &&
    safeOpts.refreshMs >= 50
      ? Math.min(60_000, Math.floor(safeOpts.refreshMs))
      : REFRESH_MS;

  let stopped = false;
  // Collapsed to the trigger pill by default (#4739): since `ring-minimap` became default-on
  // (#4637), an open Orbital Map card would cover the canvas on bare `/` and in bench shots.
  let open = safeOpts.startOpen ?? false;
  let zoom: MinimapZoomScale =
    safeOpts.initialZoom && MINIMAP_ZOOM_SCALES.some((z) => z.id === safeOpts.initialZoom)
      ? safeOpts.initialZoom
      : 'full';
  let activeSpec: RingSpec | undefined = app?.spec;
  let lastSnapshot: MinimapSnapshot | null = null;
  let pins: MinimapTacticalPin[] = [];
  const seenTacticalEvents = new WeakSet<Event>();
  const getNowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();
  let dom: MinimapDom | null = null;
  let copyResetTimer: ReturnType<typeof setTimeout> | null = null;

  const emitState = (): void => {
    if (!doc || typeof doc.dispatchEvent !== 'function') return;
    try {
      const detail = { active: !stopped, open, snapshot: lastSnapshot };
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(RING_MINIMAP_EVENT, { detail }));
      } else {
        doc.dispatchEvent({ type: RING_MINIMAP_EVENT, detail } as unknown as Event);
      }
    } catch {
      // Isolate event listener errors.
    }
  };

  const applySnapshotToDom = (snap: MinimapSnapshot): void => {
    if (!dom) return;
    dom.titleEl.textContent = snap.isCylinder ? 'Cylinder Section' : 'Orbital Map';
    dom.badgeEl.textContent = snap.isCylinder
      ? snap.bandPairs > 0
        ? `${snap.bandPairs}+${snap.bandPairs} BAND`
        : 'CYLINDER'
      : 'RING';
    dom.habitatClassEl.textContent = snap.habitatClass;
    dom.stripStatusEl.textContent =
      snap.isCylinder && snap.bandPairs > 0
        ? `${snap.stripStatusLabel}${snap.nearestSeamLabel ? ` · ${snap.nearestSeamLabel}` : ''}`
        : snap.generatorLabel;
    dom.stripStatusEl.setAttribute('title', snap.generatorLabel);
    for (const [id, btn] of dom.zoomButtons.entries()) {
      btn.setAttribute('aria-pressed', id === zoom ? 'true' : 'false');
    }
    dom.diagram.update(snap, zoom, pins);
    const pinsSummary = formatMinimapPinsSummary(pins);
    dom.pinsSummaryEl.textContent = pinsSummary;
    dom.pinsSummaryEl.hidden = pinsSummary.length === 0;
    dom.readoutEl.textContent = snap.isCylinder
      ? `${snap.stripLabel} · ${snap.effectiveGravityG.toFixed(2)}g`
      : `${snap.stripLabel} · ${snap.lightingZone === 'day' ? 'Sunlit' : snap.lightingZone === 'terminator' ? 'Terminator' : 'Shadow'}`;
    const showOptionBLegend = snap.isCylinder && snap.bandPairs > 0;
    dom.stripLegendEl.hidden = !showOptionBLegend;
    dom.nextWindowEl.textContent = snap.nextWindowLabel ?? '';
    dom.barLeftLabel.textContent = snap.isCylinder ? '-W/2 Cap' : '-W/2 Rim';
    dom.barRightLabel.textContent = snap.isCylinder ? '+W/2 Cap' : '+W/2 Rim';
    if (dom.barMarker.style) {
      dom.barMarker.style.left = `${(snap.acrossNorm * 100).toFixed(1)}%`;
    }
    dom.subEl.textContent = `${snap.acrossLabel} · ${snap.altitudeLabel} AGL`;
    dom.genEl.textContent = snap.generatorId;
    dom.genEl.setAttribute('title', `${snap.generatorLabel} (${snap.generatorId})`);
    dom.altEl.textContent = formatAltitudeGravityCaption(
      snap.altitudeM,
      snap.isCylinder,
      snap.effectiveGravityG,
    );
  };

  const refresh = (): MinimapSnapshot | null => {
    if (stopped) return null;
    const spec = activeSpec ?? app?.spec;
    if (!spec) return null;
    pins = pruneExpiredMinimapPins(pins, getNowMs());
    const { pos, timeS, yawRad } = readPoseAndTime(app);
    const snap = computeMinimapSnapshot(spec, pos, timeS, yawRad, app.flags);
    lastSnapshot = snap;
    if (open) {
      applySnapshotToDom(snap);
    }
    return snap;
  };

  const syncOpen = (): void => {
    if (dom) {
      dom.card.hidden = !open;
      if (!mountTrigger) dom.root.hidden = !open;
      dom.trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
    }
    if (open && lastSnapshot) {
      applySnapshotToDom(lastSnapshot);
    }
    emitState();
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    open = Boolean(next);
    if (open) refresh();
    syncOpen();
  };

  const setZoom = (next: MinimapZoomScale): void => {
    if (stopped) return;
    if (!MINIMAP_ZOOM_SCALES.some((z) => z.id === next)) return;
    zoom = next;
    if (open && lastSnapshot) {
      applySnapshotToDom(lastSnapshot);
    }
    safeCall(() => obs.event('ring-minimap.zoom', { zoom }));
  };

  const setCopyStatus = (msg: string): void => {
    if (stopped || !dom) return;
    dom.copyStatusEl.textContent = msg;
    if (copyResetTimer !== null) {
      safeCall(() => clearTimeout(copyResetTimer ?? undefined));
      copyResetTimer = null;
    }
    if (msg && typeof setTimeout === 'function') {
      copyResetTimer = setTimeout(() => {
        copyResetTimer = null;
        if (!stopped && dom) dom.copyStatusEl.textContent = '';
      }, COPY_STATUS_RESET_MS);
      (copyResetTimer as unknown as { unref?: () => void }).unref?.();
    }
  };

  const copyPositionLink = async (): Promise<boolean> => {
    if (stopped) return false;
    const spec = activeSpec ?? app?.spec;
    if (!spec) return false;
    const { pos, yawRad } = readPoseAndTime(app);
    const url = buildMinimapShareUrl({
      ringKey: typeof app?.address?.ring === 'string' ? app.address.ring : undefined,
      pathname: typeof win?.location?.pathname === 'string' ? win.location.pathname : undefined,
      search: typeof win?.location?.search === 'string' ? win.location.search : undefined,
      origin: typeof win?.location?.origin === 'string' ? win.location.origin : undefined,
      spec,
      pos,
      yawRad,
    });

    let ok = false;
    try {
      if (typeof safeOpts.copyText === 'function') {
        await safeOpts.copyText(url);
        ok = true;
      } else if (typeof win?.navigator?.clipboard?.writeText === 'function') {
        await win.navigator.clipboard.writeText(url);
        ok = true;
      } else if (doc?.body && typeof doc.createElement === 'function') {
        const ta = doc.createElement('textarea');
        ta.value = url;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        doc.body.appendChild(ta);
        try {
          ta.select?.();
          ok = typeof doc.execCommand === 'function' ? Boolean(doc.execCommand('copy')) : false;
        } finally {
          ta.remove?.();
        }
      }
    } catch {
      ok = false;
    }

    if (stopped) return false;
    setCopyStatus(ok ? 'Position link copied.' : 'Copy blocked — copy URL from address bar.');
    safeCall(() => obs.event('ring-minimap.copy_position', { ok }));
    return ok;
  };

  if (doc) {
    dom = mountMinimapDom(
      doc,
      () => setOpen(!open),
      (nextZoom) => setZoom(nextZoom),
      () => {
        void copyPositionLink();
      },
      mountTrigger,
    );
  }

  const onTacticalSignal = (ev: Event): void => {
    if (stopped || !ev) return;
    if (seenTacticalEvents.has(ev)) return;
    seenTacticalEvents.add(ev);
    const spec = activeSpec ?? app?.spec;
    if (!spec) return;
    const now = getNowMs();
    const { pos } = readPoseAndTime(app);
    const detail = (ev as CustomEvent<unknown>).detail;
    const parsed = parseMinimapTacticalEvent(ev.type, detail, spec, pos, now);
    if (!parsed) return;
    pins = upsertMinimapTacticalPin(pins, parsed, now);
    if (open && lastSnapshot) {
      applySnapshotToDom(lastSnapshot);
    }
  };
  for (const eventName of MINIMAP_TACTICAL_EVENTS) {
    doc?.addEventListener?.(eventName, onTacticalSignal as EventListener);
    win?.addEventListener?.(eventName, onTacticalSignal as EventListener);
  }

  const offRingChange =
    typeof app?.onRingChange === 'function'
      ? app.onRingChange((update) => {
          if (stopped || !update?.spec) return;
          activeSpec = update.spec;
          pins = [];
          const snap = refresh();
          if (snap && !open) {
            applySnapshotToDom(snap);
          }
          emitState();
        })
      : undefined;

  const isDocHidden = (): boolean => {
    if (!doc) return false;
    try {
      return doc.hidden === true || doc.visibilityState === 'hidden';
    } catch {
      return false;
    }
  };

  const timer =
    typeof setInterval === 'function'
      ? setInterval(() => {
          if (!stopped && open && !isDocHidden()) {
            refresh();
          }
        }, refreshMs)
      : null;
  if (timer !== null) {
    (timer as unknown as { unref?: () => void }).unref?.();
  }

  const onKeyDown = (ev: KeyboardEvent): void => {
    if (stopped || !doc) return;
    if (open && shouldHandleRingMinimapEscape(ev, doc)) {
      ev.preventDefault();
      setOpen(false);
      if (!isRingMinimapCleanViewActive(doc)) {
        safeCall(() => dom?.trigger.focus?.());
      }
      return;
    }
    if (shouldIgnoreRingMinimapHotkey(ev, doc)) return;
    ev.preventDefault();
    setOpen(!open);
  };
  // Register in capture phase so Escape collapses the minimap before capture.ts consumes it,
  // while yielding to open modals, IME/editable targets, modifiers/repeats, and Clean View.
  win?.addEventListener('keydown', onKeyDown as EventListener, true);
  const onOpenMinimap = (ev: Event): void => {
    if (stopped) return;
    ev.preventDefault?.();
    setOpen(!open);
  };
  doc?.addEventListener?.('arcward:open-ring-minimap', onOpenMinimap);

  refresh();
  syncOpen();
  safeCall(() => obs.event('ring-minimap.attach', { mode: lastSnapshot?.mode ?? 'orbital' }));

  return {
    get open() {
      return open;
    },
    get zoom() {
      return zoom;
    },
    get snapshot() {
      return lastSnapshot;
    },
    setOpen,
    setZoom,
    copyPositionLink,
    tacticalPins() {
      pins = pruneExpiredMinimapPins(pins, getNowMs());
      return pins.map((p) => ({ ...p, pos: { ...p.pos } }));
    },
    refresh,
    stop() {
      if (stopped) return;
      stopped = true;
      open = false;
      pins = [];
      if (copyResetTimer !== null) {
        safeCall(() => clearTimeout(copyResetTimer ?? undefined));
        copyResetTimer = null;
      }
      if (timer !== null) safeCall(() => clearInterval(timer));
      safeCall(offRingChange);
      for (const eventName of MINIMAP_TACTICAL_EVENTS) {
        safeCall(() => doc?.removeEventListener?.(eventName, onTacticalSignal as EventListener));
        safeCall(() => win?.removeEventListener?.(eventName, onTacticalSignal as EventListener));
      }
      safeCall(() => win?.removeEventListener('keydown', onKeyDown as EventListener, true));
      safeCall(() => doc?.removeEventListener?.('arcward:open-ring-minimap', onOpenMinimap));
      safeCall(() => dom?.remove());
      dom = null;
      emitState();
    },
  };
}
