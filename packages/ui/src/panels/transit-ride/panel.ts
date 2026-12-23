// Dormant Wave M4-A Transit Network & Compressed Ride panel (`?flags=transit`, #1322).
// Strictly hidden (`el.hidden = true`), zero DOM nodes, zero `<style>` injection, and zero
// per-frame work until activated via `TRANSIT_RIDE_EVENT`. Zero `@arcward/worldgen`/`@arcward/sim` imports.
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText } from '../../dom.ts';
import type { Panel, PanelInstance } from '../../types.ts';
import { renderTransitRouteSvg } from './svg.ts';
import {
  formatTransitDistanceKm,
  formatTransitDurationS,
  normalizeTransitRideDetail,
  TRANSIT_RIDE_ACTION_EVENT,
  TRANSIT_RIDE_EVENT,
  TRANSIT_RIDE_READY_EVENT,
  type TransitRideActionDetail,
  type TransitRidePanelDetail,
  UI_TRANSIT_PHASE_LABELS,
  UI_TRANSIT_SEGMENT_STATE_LABELS,
  UI_TRANSIT_STATION_KIND_LABELS,
  type UiTransitActiveRide,
  type UiTransitRoutePreview,
  type UiTransitStation,
} from './types.ts';

type StationFilter = 'all' | 'unlocked' | 'hubs';

const STYLE_ID = 'aw-transit-ride-style';

export const TRANSIT_RIDE_CSS = `
.aw-panel.aw-p-transit-ride {
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
  backdrop-filter: none;
}
.aw-panel.aw-p-transit-ride[hidden],
html.aw-clean .aw-panel.aw-p-transit-ride,
body.aw-clean .aw-panel.aw-p-transit-ride,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-transit-ride,
.aw-ui.aw-clean .aw-panel.aw-p-transit-ride,
.aw-clean .aw-panel.aw-p-transit-ride {
  display: none;
}
.aw-ui button.aw-transit-open,
button.aw-transit-open {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  padding: 0.44em 0.78em;
  border-radius: 999px;
  border: 1px solid #93e5ff;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.84em;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 4px 14px rgb(0 0 0 / 0.45);
}
.aw-ui button.aw-transit-open[hidden],
button.aw-transit-open[hidden] {
  display: none;
}
.aw-ui button.aw-transit-open:hover:not(:disabled),
button.aw-transit-open:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #baefff;
}
.aw-transit-ride-card {
  min-width: 17.5em;
  max-width: min(22.5em, calc(100vw - 24px));
  max-width: min(22.5em, calc(100dvw - 24px));
  padding: 0.65em 0.82em;
  border-radius: var(--aw-radius, 0.8em);
  background: #101624;
  border: 1px solid #73bfe8;
  color: #f4f7fc;
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.55);
}
.aw-transit-ride-card[hidden] {
  display: none;
}
.aw-transit-ride-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
}
.aw-transit-ride-phase {
  font-size: 0.9em;
  font-weight: 700;
  color: #93e5ff;
}
.aw-transit-gbadge {
  padding: 0.14em 0.48em;
  border-radius: 999px;
  font-size: 0.74em;
  font-weight: 700;
  background: #1c2536;
  color: #dbe7f5;
  border: 1px solid #485b7a;
  white-space: nowrap;
}
.aw-transit-gbadge[data-weightless="true"] {
  background: #0d3b4c;
  color: #b8f3ff;
  border-color: #67e8f9;
}
.aw-transit-ride-route {
  margin-top: 0.25em;
  font-size: 0.8em;
  color: #dbe7f5;
}
.aw-transit-progress-track {
  margin-top: 0.35em;
  height: 0.46em;
  border-radius: 999px;
  background: #1c2538;
  border: 1px solid #3c4d6b;
  overflow: hidden;
}
.aw-transit-progress-fill {
  height: 100%;
  width: 0%;
  background: linear-gradient(90deg, #67e8f9, #ffc872);
  border-radius: 999px;
}
.aw-transit-ride-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.45em;
  margin-top: 0.34em;
  font-size: 0.76em;
  font-variant-numeric: tabular-nums;
  color: #cbd7ea;
}
.aw-transit-flicker-pill {
  padding: 0.12em 0.44em;
  border-radius: 0.35em;
  background: #192234;
  border: 1px solid #485b7a;
  color: #f4f7fc;
  font-weight: 600;
}
.aw-transit-ride-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.4em;
  margin-top: 0.42em;
}
.aw-ui button.aw-transit-abort,
button.aw-transit-abort,
.aw-ui button.aw-transit-close,
button.aw-transit-close,
.aw-ui button.aw-transit-tab,
button.aw-transit-tab {
  padding: 0.28em 0.62em;
  border-radius: 0.42em;
  border: 1px solid #596c8c;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  font-size: 0.78em;
  font-weight: 600;
  cursor: pointer;
}
.aw-ui button.aw-transit-abort:hover:not(:disabled),
button.aw-transit-abort:hover:not(:disabled),
.aw-ui button.aw-transit-close:hover:not(:disabled),
button.aw-transit-close:hover:not(:disabled),
.aw-ui button.aw-transit-tab:hover:not(:disabled),
button.aw-transit-tab:hover:not(:disabled) {
  background: #1f2a40;
  background-color: #1f2a40;
  border-color: #93e5ff;
}
.aw-ui button.aw-transit-tab[aria-pressed="true"],
button.aw-transit-tab[aria-pressed="true"] {
  background: #2c2416;
  background-color: #2c2416;
  color: #ffe3ab;
  border-color: #ffc872;
}
dialog.aw-transit-dialog {
  width: min(42rem, calc(100vw - 2rem));
  width: min(42rem, calc(100dvw - 2rem));
  max-height: calc(100dvh - 2.5rem);
  margin: auto;
  padding: 1rem 1.1rem;
  border-radius: 0.85em;
  border: 1px solid #67a5cc;
  background: #0e1420;
  color: #f4f7fc;
  box-shadow: 0 22px 48px rgb(0 0 0 / 0.7);
  overflow-y: auto;
  font-size: calc(0.84rem * clamp(0.75, var(--aw-scale, 1), 2));
}
/* #3053 / #3088 HUD-yield clearance so open dialog respects active top pills & bottom captions/toast. */
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-transit-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-transit-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-transit-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-transit-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-transit-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-transit-dialog {
  max-height: calc(100dvh - 328px);
}
dialog.aw-transit-dialog::backdrop {
  background: rgb(6 9 14 / 0.68);
}
.aw-transit-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.75rem;
}
.aw-transit-dialog-title {
  margin: 0;
  font-size: 1.08em;
  font-weight: 700;
  color: #f4f7fc;
}
.aw-transit-subtitle {
  margin: 0.25rem 0 0.65rem;
  font-size: 0.84em;
  color: #cbd7ea;
}
.aw-transit-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-bottom: 0.65rem;
}
.aw-transit-layout {
  display: grid;
  grid-template-columns: minmax(0, 1.3fr) minmax(0, 1fr);
  gap: 0.75rem;
}
@media (max-width: 640px) {
  .aw-transit-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
.aw-transit-station-list {
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
  max-height: 17.5rem;
  overflow-y: auto;
}
.aw-transit-station-row {
  display: block;
}
.aw-ui button.aw-transit-station-btn,
button.aw-transit-station-btn {
  width: 100%;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  padding: 0.48rem 0.6rem;
  border-radius: 0.48em;
  border: 1px solid #3c4d6b;
  background: #141a28;
  background-color: #141a28;
  color: #f4f7fc;
  text-align: left;
  cursor: pointer;
}
.aw-ui button.aw-transit-station-btn:hover:not(:disabled),
button.aw-transit-station-btn:hover:not(:disabled) {
  background: #1c273c;
  background-color: #1c273c;
  border-color: #93e5ff;
}
.aw-ui button.aw-transit-station-btn[aria-pressed="true"],
button.aw-transit-station-btn[aria-pressed="true"] {
  background: #182b3a;
  background-color: #182b3a;
  border-color: #67e8f9;
}
.aw-transit-station-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.4rem;
  font-weight: 700;
  font-size: 0.88em;
}
.aw-transit-station-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 0.4rem;
  font-size: 0.76em;
  color: #cbd7ea;
}
.aw-transit-preview {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding: 0.65rem 0.75rem;
  border-radius: 0.55em;
  background: #121826;
  border: 1px solid #3c4d6b;
}
.aw-transit-svg {
  display: block;
  width: 100%;
  height: 3.1rem;
  border-radius: 0.35em;
  background: #0a0f1a;
  border: 1px solid #2b3952;
}
.aw-transit-preview-stats {
  font-size: 0.82em;
  color: #dbe7f5;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
}
.aw-transit-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  margin-top: 0.2rem;
}
.aw-ui button.aw-transit-board,
button.aw-transit-board {
  padding: 0.42em 0.85em;
  border-radius: 0.45em;
  border: 1px solid #ffd28a;
  background: #f0b65a;
  background-color: #f0b65a;
  color: #0b111c;
  font-size: 0.84em;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-transit-board:hover:not(:disabled),
button.aw-transit-board:hover:not(:disabled) {
  background: #ffc872;
  background-color: #ffc872;
}
.aw-ui button.aw-transit-board:disabled,
button.aw-transit-board:disabled {
  background: #232c3d;
  background-color: #232c3d;
  color: #9ba8bf;
  border-color: #414e66;
  cursor: not-allowed;
}
.aw-ui button.aw-transit-repair,
button.aw-transit-repair {
  padding: 0.42em 0.78em;
  border-radius: 0.45em;
  border: 1px solid #ff9d9d;
  background: #3d1820;
  background-color: #3d1820;
  color: #ffe2e2;
  font-size: 0.82em;
  font-weight: 700;
  cursor: pointer;
}
.aw-ui button.aw-transit-repair:hover:not(:disabled),
button.aw-transit-repair:hover:not(:disabled) {
  background: #52202b;
  background-color: #52202b;
}
.aw-ui button.aw-transit-open:focus-visible,
.aw-ui button.aw-transit-abort:focus-visible,
.aw-ui button.aw-transit-close:focus-visible,
.aw-ui button.aw-transit-tab:focus-visible,
.aw-ui button.aw-transit-station-btn:focus-visible,
.aw-ui button.aw-transit-board:focus-visible,
.aw-ui button.aw-transit-repair:focus-visible,
button.aw-transit-open:focus-visible,
button.aw-transit-abort:focus-visible,
button.aw-transit-close:focus-visible,
button.aw-transit-tab:focus-visible,
button.aw-transit-station-btn:focus-visible,
button.aw-transit-board:focus-visible,
button.aw-transit-repair:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
${progressiveDialogCss('dialog.aw-transit-dialog', [
  {
    selector: '.aw-ui button.aw-transit-station-btn, button.aw-transit-station-btn',
    intrinsicHeightPx: 52,
  },
])}
@media (prefers-reduced-motion: reduce) {
  .aw-transit-progress-fill,
  .aw-transit-flicker-pill,
  dialog.aw-transit-dialog,
  dialog.aw-transit-dialog::backdrop {
    transition: none;
    animation: none;
    scale: none;
  }
}
@media (forced-colors: active) {
  .aw-transit-ride-card,
  .aw-transit-preview,
  .aw-transit-svg,
  dialog.aw-transit-dialog {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border: 2px solid ButtonText;
  }
  .aw-transit-dialog-title,
  .aw-transit-subtitle,
  .aw-transit-ride-phase,
  .aw-transit-ride-route,
  .aw-transit-ride-meta,
  .aw-transit-preview-stats {
    color: CanvasText;
  }
  .aw-ui button.aw-transit-open,
  button.aw-transit-open,
  .aw-ui button.aw-transit-open:hover:not(:disabled),
  button.aw-transit-open:hover:not(:disabled),
  .aw-ui button.aw-transit-abort,
  button.aw-transit-abort,
  .aw-ui button.aw-transit-abort:hover:not(:disabled),
  button.aw-transit-abort:hover:not(:disabled),
  .aw-ui button.aw-transit-close,
  button.aw-transit-close,
  .aw-ui button.aw-transit-close:hover:not(:disabled),
  button.aw-transit-close:hover:not(:disabled),
  .aw-ui button.aw-transit-tab,
  button.aw-transit-tab,
  .aw-ui button.aw-transit-tab:hover:not(:disabled),
  button.aw-transit-tab:hover:not(:disabled),
  .aw-ui button.aw-transit-station-btn,
  button.aw-transit-station-btn,
  .aw-ui button.aw-transit-station-btn:hover:not(:disabled),
  button.aw-transit-station-btn:hover:not(:disabled),
  .aw-ui button.aw-transit-board,
  button.aw-transit-board,
  .aw-ui button.aw-transit-board:hover:not(:disabled),
  button.aw-transit-board:hover:not(:disabled),
  .aw-ui button.aw-transit-repair,
  button.aw-transit-repair,
  .aw-ui button.aw-transit-repair:hover:not(:disabled),
  button.aw-transit-repair:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border: 2px solid ButtonText;
    box-shadow: none;
  }
  .aw-transit-station-meta {
    color: inherit;
  }
  .aw-ui button.aw-transit-tab[aria-pressed="true"],
  button.aw-transit-tab[aria-pressed="true"],
  .aw-ui button.aw-transit-tab[aria-pressed="true"]:hover:not(:disabled),
  button.aw-transit-tab[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-transit-station-btn[aria-pressed="true"],
  button.aw-transit-station-btn[aria-pressed="true"],
  .aw-ui button.aw-transit-station-btn[aria-pressed="true"]:hover:not(:disabled),
  button.aw-transit-station-btn[aria-pressed="true"]:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-transit-progress-track {
    forced-color-adjust: auto;
    background: Canvas;
    border: 1px solid ButtonText;
  }
  .aw-transit-progress-fill {
    background: Highlight;
    forced-color-adjust: none;
  }
  .aw-transit-gbadge, .aw-transit-gbadge[data-weightless="true"] {
    forced-color-adjust: auto; background: Canvas; color: CanvasText; border: 1px solid CanvasText;
  }
  .aw-transit-flicker-pill {
    forced-color-adjust: auto; background: ButtonFace; color: ButtonText; border: 1px solid ButtonText;
  }
  .aw-ui button.aw-transit-board:disabled,
  button.aw-transit-board:disabled,
  .aw-ui button.aw-transit-repair:disabled,
  button.aw-transit-repair:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-transit-open:focus-visible,
  .aw-ui button.aw-transit-abort:focus-visible,
  .aw-ui button.aw-transit-close:focus-visible,
  .aw-ui button.aw-transit-tab:focus-visible,
  .aw-ui button.aw-transit-station-btn:focus-visible,
  .aw-ui button.aw-transit-board:focus-visible,
  .aw-ui button.aw-transit-repair:focus-visible,
  button.aw-transit-open:focus-visible,
  button.aw-transit-abort:focus-visible,
  button.aw-transit-close:focus-visible,
  button.aw-transit-tab:focus-visible,
  button.aw-transit-station-btn:focus-visible,
  button.aw-transit-board:focus-visible,
  button.aw-transit-repair:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = TRANSIT_RIDE_CSS;

const styleRefs = new WeakMap<Document, { style: HTMLStyleElement; refs: number }>();

function acquireHeadStyle(doc: Document): boolean {
  if (!doc || typeof doc.createElement !== 'function') return false;
  const parent = doc.head ?? doc.documentElement;
  if (!parent) return false;
  const existing = styleRefs.get(doc);
  if (existing) {
    existing.refs += 1;
    if (!existing.style.isConnected) {
      parent.appendChild(existing.style);
    }
    return true;
  }
  const byId =
    typeof doc.getElementById === 'function'
      ? (doc.getElementById(STYLE_ID) as HTMLStyleElement | null)
      : null;
  if (byId) {
    styleRefs.set(doc, { style: byId, refs: 1 });
    return true;
  }
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  parent.appendChild(style);
  styleRefs.set(doc, { style, refs: 1 });
  return true;
}

function releaseHeadStyle(doc: Document): void {
  const existing = styleRefs.get(doc);
  if (!existing) return;
  existing.refs -= 1;
  if (existing.refs <= 0) {
    existing.style.remove();
    styleRefs.delete(doc);
  }
}

export interface TransitRidePanelHandle extends PanelInstance {
  readonly applySnapshot: (detail: TransitRidePanelDetail) => void;
}

export interface TransitRideMountOptions {
  readonly exitPointerLock?: () => void;
  readonly releaseGameInput?: () => void;
}

/**
 * Mount the dormant Wave M4-A Transit Network & Compressed Ride panel inside `host`.
 * Starts completely hidden with zero DOM children until activated via `TRANSIT_RIDE_EVENT`.
 */
export function mountTransitRidePanel(
  host: HTMLElement,
  opts?: TransitRideMountOptions,
): TransitRidePanelHandle {
  const doc = host.ownerDocument ?? document;
  host.hidden = true;
  host.replaceChildren();

  let built = false;
  let headStyleOwned = false;
  let destroyed = false;
  let filter: StationFilter = 'all';
  let selectedStationId: string | null = null;
  let stationKey = '';
  let previewKey = '';
  let lastDetail: TransitRidePanelDetail | null = null;
  let lastAnnouncedKey = '';
  let returnFocusEl: HTMLElement | null = null;

  let openBtn: HTMLButtonElement | null = null;
  let openSpan: HTMLSpanElement | null = null;
  let rideCard: HTMLElement | null = null;
  let ridePhaseEl: HTMLElement | null = null;
  let rideGEl: HTMLElement | null = null;
  let rideRouteEl: HTMLElement | null = null;
  let rideProgressTrack: HTMLElement | null = null;
  let rideProgressFill: HTMLElement | null = null;
  let rideEtaEl: HTMLElement | null = null;
  let rideFlickerEl: HTMLElement | null = null;
  let dialog: HTMLDialogElement | null = null;
  let subtitleEl: HTMLElement | null = null;
  let stationListEl: HTMLElement | null = null;
  let previewSvg: SVGSVGElement | null = null;
  let previewStatsEl: HTMLElement | null = null;
  let boardBtn: HTMLButtonElement | null = null;
  let repairBtn: HTMLButtonElement | null = null;
  let liveEl: HTMLElement | null = null;
  const tabBtns = new Map<StationFilter, HTMLButtonElement>();

  function emitAction(detail: TransitRideActionDetail): void {
    if (destroyed) return;
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(TRANSIT_RIDE_ACTION_EVENT, { detail }));
      }
    } catch {
      // Isolate throwing host action listeners so dialog/ride UI stays responsive.
    }
  }

  let closingDialog = false;
  function finishClosedDialog(): void {
    emitAction({ action: 'close-selector' });
    dialog?.removeAttribute('aria-modal');
    const target = returnFocusEl;
    returnFocusEl = null;
    if (!destroyed && target?.isConnected && typeof target.focus === 'function') {
      target.focus();
    }
  }

  function closeDialog(): void {
    if (!dialog) return;
    if (!dialog.open && !dialog.hasAttribute('open')) {
      dialog.removeAttribute('aria-modal');
      returnFocusEl = null;
      return;
    }
    closingDialog = true;
    try {
      if (dialog.open && typeof dialog.close === 'function') {
        try {
          dialog.close();
        } catch {
          dialog.removeAttribute('open');
        }
      } else {
        dialog.removeAttribute('open');
      }
    } finally {
      closingDialog = false;
    }
    finishClosedDialog();
  }

  function openDialog(): void {
    if (destroyed || !dialog) return;
    if (lastDetail) renderStationsAndPreview(lastDetail);
    if (!dialog.open) {
      const ae = doc.activeElement;
      returnFocusEl =
        ae && typeof (ae as HTMLElement).focus === 'function' ? (ae as HTMLElement) : openBtn;
      try {
        if (opts?.exitPointerLock) opts.exitPointerLock();
        else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
          doc.exitPointerLock();
        }
      } catch {
        // Ignore pointer-lock exit failures so dialog still opens cleanly.
      }
      try {
        opts?.releaseGameInput?.();
      } catch {
        // Ignore input-release failures so dialog still opens cleanly.
      }
      if (dialog.isConnected && typeof dialog.showModal === 'function') {
        try {
          dialog.showModal();
          // Only a real top-layer modal is announced as modal (#5137).
          dialog.setAttribute('aria-modal', 'true');
        } catch {
          dialog.removeAttribute('aria-modal');
          dialog.setAttribute('open', '');
        }
      } else {
        dialog.removeAttribute('aria-modal');
        dialog.setAttribute('open', '');
      }
      emitAction({ action: 'open-selector' });
    }
  }

  function announce(key: string, message: string): void {
    if (!liveEl || key === lastAnnouncedKey) return;
    lastAnnouncedKey = key;
    setText(liveEl, message);
  }

  function findSelectedStation(detail: TransitRidePanelDetail): UiTransitStation | null {
    const stations = detail.stations ?? [];
    if (stations.length === 0) return null;
    if (selectedStationId) {
      const hit = stations.find((s) => s.id === selectedStationId);
      if (hit) return hit;
    }
    if (detail.routePreview) {
      const target = stations.find((s) => s.id === detail.routePreview?.toId);
      if (target) return target;
    }
    return (
      stations.find((s) => s.id !== detail.currentStationId && s.unlocked) ??
      stations.find((s) => s.id !== detail.currentStationId) ??
      stations[0] ??
      null
    );
  }

  function buildDom(): void {
    if (built) return;
    built = true;
    headStyleOwned = acquireHeadStyle(doc);

    openSpan = h('span', undefined, 'Transit · 0/0') as HTMLSpanElement;
    openBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-transit-open',
        'aria-label': 'Open Transit Network station selector',
      },
      openSpan,
    ) as HTMLButtonElement;
    openBtn.addEventListener('click', () => {
      if (!destroyed) openDialog();
    });

    ridePhaseEl = h('span', { class: 'aw-transit-ride-phase' }, 'Tube Cruise');
    rideGEl = h('span', { class: 'aw-transit-gbadge', 'data-weightless': 'false' }, '1.00 g');
    const rideHead = h('div', { class: 'aw-transit-ride-head' }, ridePhaseEl, rideGEl);
    rideRouteEl = h('div', { class: 'aw-transit-ride-route' }, '');
    rideProgressFill = h('div', { class: 'aw-transit-progress-fill' });
    rideProgressTrack = h(
      'div',
      {
        class: 'aw-transit-progress-track',
        role: 'progressbar',
        'aria-label': 'Compressed transit ride progress',
        'aria-valuemin': '0',
        'aria-valuemax': '100',
        'aria-valuenow': '0',
      },
      rideProgressFill,
    );
    rideEtaEl = h('span', undefined, 'ETA 0 s');
    rideFlickerEl = h('span', { class: 'aw-transit-flicker-pill' }, 'Safe');
    const rideMeta = h('div', { class: 'aw-transit-ride-meta' }, rideEtaEl, rideFlickerEl);
    const abortBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-transit-abort',
        'aria-label': 'Abort transit ride',
      },
      'Abort Ride',
    ) as HTMLButtonElement;
    abortBtn.addEventListener('click', () => {
      if (!destroyed) emitAction({ action: 'abort-ride' });
    });
    const rideStationsBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-transit-tab',
        'aria-label': 'Open Transit Network station list',
      },
      'Stations',
    ) as HTMLButtonElement;
    rideStationsBtn.addEventListener('click', () => {
      if (!destroyed) openDialog();
    });
    rideCard = h(
      'div',
      { class: 'aw-transit-ride-card', hidden: true },
      rideHead,
      rideRouteEl,
      rideProgressTrack,
      rideMeta,
      h('div', { class: 'aw-transit-ride-actions' }, rideStationsBtn, abortBtn),
    );

    const closeBtn = h(
      'button',
      { type: 'button', class: 'aw-transit-close', 'aria-label': 'Close transit selector' },
      'Close',
    ) as HTMLButtonElement;
    closeBtn.addEventListener('click', () => {
      if (!destroyed) closeDialog();
    });

    const titleEl = h('h2', { class: 'aw-transit-dialog-title' }, 'Transit Network');
    subtitleEl = h('p', { class: 'aw-transit-subtitle' }, 'Under-floor tubes & rim terminals');

    const tabsEl = h('div', {
      class: 'aw-transit-tabs',
      role: 'group',
      'aria-label': 'Station filter',
    });
    const tabDefs: ReadonlyArray<readonly [StationFilter, string]> = [
      ['all', 'All Stations'],
      ['unlocked', 'Unlocked'],
      ['hubs', 'Rim & Hubs'],
    ];
    for (const [id, label] of tabDefs) {
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-transit-tab',
          'data-filter': id,
          'aria-pressed': id === filter ? 'true' : 'false',
        },
        label,
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (destroyed) return;
        filter = id;
        for (const [key, b] of tabBtns) {
          setAttr(b, 'aria-pressed', key === filter ? 'true' : 'false');
        }
        if (lastDetail) renderStationsAndPreview(lastDetail);
      });
      tabBtns.set(id, btn);
      tabsEl.appendChild(btn);
    }

    stationListEl = h('div', {
      class: 'aw-transit-station-list',
      role: 'region',
      'aria-label': 'Transit stations',
    });

    previewSvg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    previewSvg.setAttribute('class', 'aw-transit-svg');
    previewSvg.setAttribute('viewBox', '0 0 240 44');
    previewSvg.setAttribute('aria-hidden', 'true');

    previewStatsEl = h('div', { class: 'aw-transit-preview-stats' }, '');
    boardBtn = h(
      'button',
      { type: 'button', class: 'aw-transit-board' },
      'Board Transit',
    ) as HTMLButtonElement;
    boardBtn.addEventListener('click', () => {
      if (destroyed || !lastDetail) return;
      const target = findSelectedStation(lastDetail);
      if (!target?.unlocked || target.brokenHops > 0) return;
      emitAction({
        action: 'board-route',
        fromId: lastDetail.currentStationId ?? lastDetail.routePreview?.fromId ?? 'local',
        toId: target.id,
        direction: target.direction,
      });
    });

    repairBtn = h(
      'button',
      { type: 'button', class: 'aw-transit-repair', hidden: true },
      'Repair Broken Segment',
    ) as HTMLButtonElement;
    repairBtn.addEventListener('click', () => {
      if (destroyed || !lastDetail) return;
      const target = findSelectedStation(lastDetail);
      if (!target) return;
      emitAction({
        action: 'repair-segment',
        fromId: lastDetail.currentStationId ?? lastDetail.routePreview?.fromId ?? 'local',
        toId: target.id,
      });
    });

    const previewPane = h(
      'div',
      { class: 'aw-transit-preview' },
      previewSvg,
      previewStatsEl,
      h('div', { class: 'aw-transit-actions' }, boardBtn, repairBtn),
    );

    liveEl = h('div', { class: 'aw-sr-only', 'aria-live': 'polite' }, '');

    dialog = doc.createElement('dialog');
    dialog.className = 'aw-transit-dialog';
    dialog.setAttribute('closedby', 'any');
    dialog.setAttribute('aria-label', 'Transit Network');
    dialog.appendChild(h('div', { class: 'aw-transit-dialog-head' }, titleEl, closeBtn));
    dialog.appendChild(subtitleEl);
    dialog.appendChild(tabsEl);
    dialog.appendChild(h('div', { class: 'aw-transit-layout' }, stationListEl, previewPane));
    dialog.addEventListener('cancel', (ev) => {
      ev.preventDefault();
      if (!destroyed) closeDialog();
    });
    dialog.addEventListener?.('close', () => {
      if (!closingDialog && !destroyed) finishClosedDialog();
    });

    host.appendChild(openBtn);
    host.appendChild(rideCard);
    host.appendChild(dialog);
    host.appendChild(liveEl);
  }

  function renderActiveRide(ride: UiTransitActiveRide | null, reducedMotion: boolean): void {
    if (!rideCard || !openBtn) return;
    if (!ride) {
      rideCard.hidden = true;
      openBtn.hidden = false;
      return;
    }
    if (!ridePhaseEl || !rideRouteEl || !rideProgressTrack || !rideEtaEl || !rideFlickerEl) {
      return;
    }
    openBtn.hidden = true;
    rideCard.hidden = false;
    const rawPct = Math.round(ride.progress * 100);
    const pct = Number.isFinite(rawPct) && rawPct > 0 ? Math.min(100, rawPct) : 0;
    const dirArrow = ride.direction === 'spinward' ? 'Spinward →' : '← Anti-Spinward';
    setText(ridePhaseEl, UI_TRANSIT_PHASE_LABELS[ride.phase]);
    if (rideGEl) {
      setAttr(rideGEl, 'data-weightless', ride.rimWeightless ? 'true' : 'false');
      setText(
        rideGEl,
        ride.rimWeightless ? '0.00 g · Weightless' : `${ride.effectiveG.toFixed(2)} g`,
      );
    }
    setText(
      rideRouteEl,
      `${ride.fromName} → ${ride.toName} · ${dirArrow} · ${Math.round(ride.speedKms).toLocaleString('en-US')} km/s`,
    );
    if (rideProgressFill) {
      rideProgressFill.style.width = `${pct}%`;
    }
    setAttr(rideProgressTrack, 'aria-valuenow', String(pct));
    setText(rideEtaEl, `${pct}% · ETA ${formatTransitDurationS(ride.remainingS)}`);
    const flickerLabel =
      reducedMotion || ride.shadowFlickerHz <= 0
        ? `Reduced Fade · ${ride.shadowBandCount} bands`
        : `${ride.shadowFlickerHz.toFixed(1)} Hz · Safe (${ride.shadowBandCount} bands)`;
    setText(rideFlickerEl, flickerLabel);
    announce(
      `ride:${ride.phase}:${ride.rimWeightless}`,
      `${UI_TRANSIT_PHASE_LABELS[ride.phase]} ${ride.fromName} to ${ride.toName}${ride.rimWeightless ? ', Weightless' : ''}`,
    );
  }

  function renderStations(stations: readonly UiTransitStation[]): void {
    if (!stationListEl) return;
    const visible = stations.filter((s) => {
      if (filter === 'unlocked') return s.unlocked;
      if (filter === 'hubs') return s.kind === 'rim-terminal' || s.kind === 'surface-hub';
      return true;
    });

    // Keep focused buttons in place when only the route or ride telemetry changes.
    const key = JSON.stringify([
      filter,
      selectedStationId,
      visible.map((s) => [
        s.id,
        s.name,
        s.unlocked,
        s.kind,
        s.direction,
        formatTransitDistanceKm(s.distanceKm),
        s.segmentState,
      ]),
    ]);
    if (key === stationKey) return;
    stationKey = key;
    stationListEl.replaceChildren();
    for (const s of visible) {
      const isSelected = selectedStationId === s.id;
      const statusText = s.unlocked ? 'Unlocked' : 'Locked';
      const dirText = s.direction === 'spinward' ? 'Spinward' : 'Anti-Spinward';
      const btn = h(
        'button',
        {
          type: 'button',
          class: 'aw-transit-station-btn',
          'data-station-id': s.id,
          'aria-pressed': isSelected ? 'true' : 'false',
        },
        h(
          'div',
          { class: 'aw-transit-station-top' },
          h('span', undefined, s.name),
          h('span', undefined, statusText),
        ),
        h(
          'div',
          { class: 'aw-transit-station-meta' },
          h('span', undefined, UI_TRANSIT_STATION_KIND_LABELS[s.kind]),
          h('span', undefined, dirText),
          h('span', undefined, formatTransitDistanceKm(s.distanceKm)),
          h('span', undefined, UI_TRANSIT_SEGMENT_STATE_LABELS[s.segmentState]),
        ),
      ) as HTMLButtonElement;
      btn.addEventListener('click', () => {
        if (destroyed) return;
        selectedStationId = s.id;
        emitAction({ action: 'select-station', stationId: s.id });
        if (lastDetail) renderStationsAndPreview(lastDetail);
      });
      stationListEl.appendChild(h('div', { class: 'aw-transit-station-row' }, btn));
    }
  }

  function renderStationsAndPreview(detail: TransitRidePanelDetail): void {
    if (!previewSvg || !previewStatsEl || !boardBtn || !repairBtn) return;
    const stations = detail.stations ?? [];
    if (subtitleEl) {
      const unlocked = stations.filter((s) => s.unlocked).length;
      setText(
        subtitleEl,
        `${detail.currentStationName ?? 'Field Origin'} · ${unlocked}/${stations.length} stations unlocked`,
      );
    }
    const selected = findSelectedStation(detail);
    selectedStationId = selected?.id ?? null;
    renderStations(stations);
    const preview: UiTransitRoutePreview | null =
      detail.routePreview && (!selected || detail.routePreview.toId === selected.id)
        ? detail.routePreview
        : selected
          ? {
              fromId: detail.currentStationId ?? 'local',
              toId: selected.id,
              direction: selected.direction,
              distanceKm: selected.distanceKm,
              compressedRideS: selected.estimatedRideS || 8,
              brokenHops: selected.brokenHops,
              rimTerminal: selected.kind === 'rim-terminal',
              segmentStates: [selected.segmentState],
            }
          : null;

    if (!preview || !selected) {
      previewKey = '';
      previewSvg.replaceChildren();
      setText(previewStatsEl, 'Select a transit station to inspect the route.');
      boardBtn.disabled = true;
      repairBtn.hidden = true;
      return;
    }

    const brokenCount = Math.max(preview.brokenHops, selected.brokenHops);
    const sameStation = Boolean(detail.currentStationId && selected.id === detail.currentStationId);
    const key = JSON.stringify([
      selected.name,
      selected.kind,
      selected.unlocked,
      selected.segmentState,
      sameStation,
      brokenCount,
      preview.segmentStates,
      preview.direction,
      preview.rimTerminal,
      formatTransitDistanceKm(preview.distanceKm),
      formatTransitDurationS(preview.compressedRideS),
    ]);
    if (key === previewKey) return;
    previewKey = key;
    renderTransitRouteSvg(
      doc,
      previewSvg,
      preview.segmentStates,
      preview.direction,
      preview.rimTerminal,
    );

    const dirLabel = preview.direction === 'spinward' ? 'Spinward →' : '← Anti-Spinward';
    const rimNote = preview.rimTerminal ? ' · Rim Weightless Corridor' : '';
    previewStatsEl.replaceChildren(
      h('div', undefined, `${selected.name} (${UI_TRANSIT_STATION_KIND_LABELS[selected.kind]})`),
      h(
        'div',
        undefined,
        `${dirLabel} · ${formatTransitDistanceKm(preview.distanceKm)} · ${formatTransitDurationS(preview.compressedRideS)}${rimNote}`,
      ),
      h(
        'div',
        undefined,
        brokenCount > 0
          ? `${brokenCount} broken hop(s) — repair required before boarding`
          : selected.unlocked
            ? `Route ready (${UI_TRANSIT_SEGMENT_STATE_LABELS[selected.segmentState]})`
            : 'Undiscovered station — explore or dig to unlock',
      ),
    );

    boardBtn.disabled = !selected.unlocked || brokenCount > 0 || sameStation;
    repairBtn.hidden = !(selected.unlocked && brokenCount > 0);
  }

  function applySnapshot(rawDetail: TransitRidePanelDetail): void {
    if (destroyed) return;
    const detail = normalizeTransitRideDetail(rawDetail);
    if (!detail) return;
    lastDetail = detail;
    if (!detail.active) {
      closeDialog();
      host.hidden = true;
      return;
    }
    buildDom();
    host.hidden = false;

    const stations = detail.stations ?? [];
    const unlockedCount = stations.filter((s) => s.unlocked).length;
    if (openSpan) {
      setText(openSpan, `Transit · ${unlockedCount}/${stations.length}`);
    }
    renderActiveRide(detail.ride ?? null, Boolean(detail.reducedMotion));

    if (detail.openDialog === false) closeDialog();
    else if (detail.openDialog || dialog?.open) openDialog();

    if (detail.statusMessage) {
      announce(`msg:${detail.statusMessage}`, detail.statusMessage);
    }
  }

  function onTransitEvent(ev: Event): void {
    if (destroyed || !ev || typeof ev !== 'object') return;
    applySnapshot((ev as CustomEvent<TransitRidePanelDetail>).detail);
  }

  try {
    doc.addEventListener(TRANSIT_RIDE_EVENT, onTransitEvent);
  } catch {
    // Isolate minimal host documents without event listener support.
  }
  try {
    if (typeof CustomEvent === 'function') {
      doc.dispatchEvent(new CustomEvent(TRANSIT_RIDE_READY_EVENT));
    }
  } catch {
    // Isolate throwing replay listeners on mount.
  }

  return {
    applySnapshot,
    render() {
      // Strictly dormant: zero per-frame DOM updates (event-driven only).
    },
    destroy() {
      if (destroyed) return;
      const wasOpen = Boolean(dialog?.open || dialog?.hasAttribute('open'));
      destroyed = true;
      built = false;
      lastDetail = null;
      lastAnnouncedKey = '';
      selectedStationId = null;
      try {
        doc.removeEventListener(TRANSIT_RIDE_EVENT, onTransitEvent);
      } catch {
        // Ignore teardown errors on minimal host documents.
      }
      closeDialog();
      // Still tell the runtime the selector closed (emitAction is muted once destroyed).
      if (wasOpen) {
        try {
          if (typeof CustomEvent === 'function') {
            doc.dispatchEvent(
              new CustomEvent<TransitRideActionDetail>(TRANSIT_RIDE_ACTION_EVENT, {
                detail: { action: 'close-selector' },
              }),
            );
          }
        } catch {
          // Ignore throwing listeners during teardown.
        }
      }
      if (headStyleOwned) {
        headStyleOwned = false;
        releaseHeadStyle(doc);
      }
      host.replaceChildren();
      host.hidden = true;
      openBtn = null;
      openSpan = null;
      rideCard = null;
      ridePhaseEl = null;
      rideGEl = null;
      rideRouteEl = null;
      rideProgressTrack = null;
      rideProgressFill = null;
      rideEtaEl = null;
      rideFlickerEl = null;
      dialog = null;
      subtitleEl = null;
      stationListEl = null;
      previewSvg = null;
      previewStatsEl = null;
      boardBtn = null;
      repairBtn = null;
      liveEl = null;
      tabBtns.clear();
      returnFocusEl = null;
    },
  };
}

const panel: Panel = {
  id: 'transit-ride',
  area: 'bottom-left',
  order: 72,
  mount({ el, api }) {
    return mountTransitRidePanel(el, api);
  },
};

export default panel;
