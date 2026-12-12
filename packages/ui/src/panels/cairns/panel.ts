// Signal cairns & beacons panel (`?flags=signal-cairns`, task `sim-signal-cairns`, #171):
// Completely dormant (hidden, zero DOM nodes, zero rAF) unless activated via
// `SIGNAL_CAIRNS_EVENT`. When active, renders:
//   1. Up to 12 projected screen markers (reusing `projectRingPosInto`) with patina opacity
//      and `prefers-reduced-motion` support.
//   2. A keyboard-accessible `<dialog>` composer modal for placing Trail Cairns or Signal
//      Beacons using the closed 4-part Tier 1 phrase wheel (zero free text).
//   3. A compact inspector card for any selected cairn with Track as Waypoint, Copy
//      Permalink, and Remove controls.
import { emptyViewState, type ViewState } from '@arcward/core';
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText, uid } from '../../dom.ts';
import { formatLength } from '../../format.ts';
import type { Panel } from '../../types.ts';
import { type ProjectedMarker, projectRingPosInto } from '../waypoints/project.ts';
import {
  DEFAULT_SIGNAL_CAIRNS_COUNTS,
  DEFAULT_UI_CAIRN_PHRASE,
  directionLabel,
  distanceLabel,
  formatPatinaPercent,
  formatPatinaState,
  formatUiCairnPhrase,
  glyphLabel,
  isValidUiCairnPhrase,
  MAX_VISIBLE_CAIRN_MARKERS,
  markerOpacityForPatina,
  normalizeSignalCairnsPanelDetail,
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
  SIGNAL_CAIRNS_READY_EVENT,
  type SignalCairnsActionDetail,
  type SignalCairnsCounts,
  type SignalCairnsPanelDetail,
  subjectLabel,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
  type UiCairnDirection,
  type UiCairnDistance,
  type UiCairnGlyph,
  type UiCairnItem,
  type UiCairnKind,
  type UiCairnPhrase,
  type UiCairnSubject,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const CAIRNS_CSS = `
.aw-panel.aw-p-cairns {
  width: auto;
  max-width: min(24em, calc(100dvw - 24px));
  padding: 0.48em 0.64em;
  display: flex;
  flex-direction: column;
  gap: 0.45em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
}
.aw-cairn-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  flex-wrap: wrap;
}
.aw-cairn-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: max(28px, 2.1em);
  font-weight: 600;
}
.aw-cairn-badge {
  font-size: 0.88em;
  color: var(--aw-accent);
  font-variant-numeric: tabular-nums;
}
.aw-cairn-arrival {
  font-size: 0.84em;
  color: var(--aw-text);
  padding: 0.34em 0.56em;
  border-radius: var(--aw-control-radius);
  background: rgb(10 13 20 / 0.92);
  border: 1px solid var(--aw-accent);
}
.aw-cairn-arrival[hidden] { display: none; }
.aw-cairn-markers-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: 2;
}
.aw-cairn-markers-layer[hidden],
.aw-panel.aw-p-cairns[hidden],
.aw-ui.aw-clean .aw-cairn-markers-layer,
html.aw-clean .aw-cairn-markers-layer,
body.aw-clean .aw-cairn-markers-layer,
body:has(.aw-ui.aw-clean) .aw-cairn-markers-layer,
.aw-clean .aw-cairn-markers-layer,
html.aw-clean .aw-panel.aw-p-cairns,
body.aw-clean .aw-panel.aw-p-cairns,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-cairns,
.aw-ui.aw-clean .aw-panel.aw-p-cairns,
.aw-clean .aw-panel.aw-p-cairns { display: none; }
.aw-ui button.aw-cairn-marker,
.aw-cairn-marker {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.36em;
  max-width: 19em;
  min-height: 28px;
  padding: 0.24em 0.58em;
  border-radius: 999px;
  background: rgb(10 13 20 / 0.92);
  border: 1px solid rgb(162 214 255 / 0.68);
  color: var(--aw-text);
  font-size: 0.84em;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 2px 10px rgb(0 0 0 / 0.52);
  will-change: transform;
}
.aw-ui button.aw-cairn-marker:hover:not(:disabled),
.aw-cairn-marker:hover:not(:disabled) {
  background: rgb(16 22 34 / 0.96);
  border-color: var(--aw-accent);
}
.aw-ui button.aw-cairn-marker[hidden],
.aw-cairn-marker[hidden] { display: none; }
.aw-ui button.aw-cairn-marker[data-kind="beacon"],
.aw-cairn-marker[data-kind="beacon"] {
  border-color: var(--aw-accent);
  box-shadow: 0 0 12px rgb(255 200 114 / 0.32), 0 2px 10px rgb(0 0 0 / 0.52);
}
.aw-ui button.aw-cairn-marker:focus-visible,
.aw-cairn-marker:focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
}
.aw-cairn-icon,
.aw-cairn-arrow {
  flex: 0 0 auto;
  width: 0.92em;
  height: 0.92em;
  color: var(--aw-accent);
}
.aw-cairn-marker[data-kind="trail"] .aw-cairn-icon {
  color: #9dd4ff;
}
.aw-cairn-icon[hidden],
.aw-cairn-arrow[hidden] { display: none; }
.aw-cairn-marker-label {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--aw-text);
}
.aw-cairn-marker-dist {
  flex: 0 0 auto;
  font-size: 0.92em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
}
.aw-cairn-inspector {
  display: flex;
  flex-direction: column;
  gap: 0.5em;
  padding: 0.62em 0.74em;
  border-radius: var(--aw-radius);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  border: 1px solid var(--aw-control-line);
  color: var(--aw-text);
  max-width: min(23em, calc(100dvw - 24px));
}
.aw-cairn-inspector[hidden] { display: none; }
.aw-cairn-inspector-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-cairn-inspector-kind {
  font-size: 0.76em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-accent);
}
.aw-cairn-inspector-phrase {
  margin: 0;
  font-size: 0.96em;
  font-weight: 650;
  color: var(--aw-text);
}
.aw-cairn-inspector-meta {
  margin: 0;
  font-size: 0.84em;
  color: var(--aw-dim);
}
.aw-cairn-inspector-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.36em;
}
.aw-cairn-inspector-actions button {
  min-height: 30px;
  font-size: 0.84em;
}
.aw-cairn-dialog {
  width: min(28em, calc(100dvw - 24px));
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  padding: 1em 1.12em;
  border-radius: var(--aw-radius);
  border: 1px solid var(--aw-control-line);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  color: var(--aw-text);
  box-shadow: 0 18px 48px rgb(0 0 0 / 0.68);
}
/* #3053 / #3088 HUD-yield clearance so open dialog respects active top pills & bottom captions/toast. */
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-cairn-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-cairn-dialog::backdrop {
  background: rgb(5 8 14 / 0.62);
}
.aw-cairn-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  margin-bottom: 0.7em;
}
.aw-cairn-dialog-title {
  margin: 0;
  font-size: 1.04em;
  font-weight: 700;
  color: var(--aw-text);
}
.aw-cairn-form {
  display: flex;
  flex-direction: column;
  gap: 0.72em;
}
.aw-cairn-kind-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.45em;
  border: 0;
  margin: 0;
  padding: 0;
}
.aw-ui button.aw-cairn-kind-btn,
.aw-cairn-kind-btn {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.14em;
  padding: 0.5em 0.66em;
  min-height: 44px;
  text-align: left;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: var(--aw-control-bg);
  color: var(--aw-text);
  cursor: pointer;
}
.aw-ui button.aw-cairn-kind-btn[aria-pressed="true"],
.aw-cairn-kind-btn[aria-pressed="true"] {
  border-color: var(--aw-accent);
  background: var(--aw-accent-bg);
}
.aw-cairn-kind-sub {
  font-size: 0.8em;
  color: var(--aw-dim);
}
.aw-cairn-wheel {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.55em;
}
.aw-cairn-field {
  display: flex;
  flex-direction: column;
  gap: 0.24em;
}
.aw-cairn-field label {
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-cairn-field select {
  min-height: 36px;
  padding: 0.34em 0.52em;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: #141a28;
  color: var(--aw-text);
  font: inherit;
}
.aw-cairn-preview {
  padding: 0.56em 0.72em;
  border-radius: var(--aw-control-radius);
  background: #121826;
  border: 1px solid var(--aw-line);
  color: var(--aw-text);
  font-weight: 600;
}
.aw-cairn-status {
  min-height: 1.3em;
  font-size: 0.86em;
  color: var(--aw-dim);
}
.aw-cairn-status[data-kind="error"] {
  color: var(--aw-bad);
}
.aw-cairn-status[data-kind="info"] {
  color: var(--aw-good);
}
.aw-cairn-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5em;
  margin-top: 0.2em;
}
.aw-ui button.aw-cairn-submit,
.aw-cairn-submit {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  color: var(--aw-text);
  font-weight: 650;
  min-height: 36px;
  padding: 0.36em 0.9em;
}
.aw-ui button.aw-cairn-cancel,
.aw-cairn-cancel {
  min-height: 36px;
  padding: 0.36em 0.8em;
}
.aw-ui button.aw-cairn-open-btn:focus-visible,
.aw-ui button.aw-cairn-kind-btn:focus-visible,
.aw-ui button.aw-cairn-submit:focus-visible,
.aw-ui button.aw-cairn-cancel:focus-visible,
.aw-cairn-inspector button:focus-visible,
.aw-cairn-field select:focus-visible,
.aw-cairn-open-btn:focus-visible,
.aw-cairn-kind-btn:focus-visible,
.aw-cairn-submit:focus-visible,
.aw-cairn-cancel:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
${progressiveDialogCss('dialog.aw-cairn-dialog')}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-cairn-marker,
  .aw-cairn-marker,
  .aw-cairn-arrow,
  dialog.aw-cairn-dialog,
  .aw-cairn-dialog,
  .aw-cairn-dialog::backdrop {
    transition: none;
    animation: none;
    scale: none;
  }
}
@media (forced-colors: active) {
  .aw-cairn-inspector,
  .aw-cairn-dialog,
  .aw-cairn-arrival,
  .aw-cairn-preview {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ui button.aw-cairn-marker,
  .aw-cairn-marker,
  .aw-ui button.aw-cairn-marker:hover:not(:disabled),
  .aw-cairn-marker:hover:not(:disabled),
  .aw-ui button.aw-cairn-marker[data-kind="beacon"],
  .aw-cairn-marker[data-kind="beacon"],
  .aw-ui button.aw-cairn-open-btn,
  .aw-cairn-open-btn,
  .aw-ui button.aw-cairn-kind-btn,
  .aw-ui button.aw-cairn-submit,
  .aw-ui button.aw-cairn-cancel,
  .aw-cairn-inspector button,
  .aw-cairn-kind-btn,
  .aw-cairn-submit,
  .aw-cairn-cancel {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    box-shadow: none;
  }
  .aw-cairn-marker-label,
  .aw-cairn-marker-dist,
  .aw-cairn-kind-sub {
    color: inherit;
  }
  .aw-ui button.aw-cairn-kind-btn[aria-pressed="true"],
  .aw-cairn-kind-btn[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-cairn-field select {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border-color: FieldText;
  }
  .aw-cairn-icon,
  .aw-cairn-arrow,
  .aw-cairn-badge,
  .aw-cairn-inspector-kind {
    color: Highlight;
  }
  .aw-cairn-status[data-kind="error"],
  .aw-cairn-status[data-kind="info"] {
    color: CanvasText;
  }
  .aw-ui button.aw-cairn-marker:focus-visible,
  .aw-ui button.aw-cairn-open-btn:focus-visible,
  .aw-ui button.aw-cairn-kind-btn:focus-visible,
  .aw-ui button.aw-cairn-submit:focus-visible,
  .aw-ui button.aw-cairn-cancel:focus-visible,
  .aw-cairn-inspector button:focus-visible,
  .aw-cairn-field select:focus-visible,
  .aw-cairn-open-btn:focus-visible,
  .aw-cairn-marker:focus-visible,
  .aw-cairn-kind-btn:focus-visible,
  .aw-cairn-submit:focus-visible,
  .aw-cairn-cancel:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = CAIRNS_CSS;

function makeMarkerIconSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-cairn-icon');
  svg.setAttribute('aria-hidden', 'true');
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '6,1 10.5,9.5 1.5,9.5');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

function makeArrowSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-cairn-arrow');
  svg.setAttribute('aria-hidden', 'true');
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '10.5,6 2.5,1.8 4.4,6 2.5,10.2');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

interface CairnMarkerSlot {
  button: HTMLButtonElement;
  icon: SVGSVGElement;
  arrow: SVGSVGElement;
  label: HTMLSpanElement;
  dist: HTMLSpanElement;
  cairnId: string;
  lastX: number;
  lastY: number;
  lastDeg: number;
  lastOff: boolean;
  lastLabel: string;
  lastDist: string;
  lastKind: string;
  lastOpacity: string;
  halfW: number;
  halfH: number;
  projX: number;
  projY: number;
  projDeg: number;
  projOff: boolean;
  sizeDirty: boolean;
  visibleThisFrame: boolean;
}

const DEFAULT_COUNTS: SignalCairnsCounts = DEFAULT_SIGNAL_CAIRNS_COUNTS;

const panel: Panel = {
  id: 'cairns',
  area: 'bottom-left',
  order: 54,
  mount({ api, state, el, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const viewScratch = emptyViewState();
    const poseScratch = {
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
    };
    const projScratch: ProjectedMarker = {
      x: 0,
      y: 0,
      distanceM: 0,
      offScreen: false,
      behind: false,
      arrowDeg: 0,
    };

    // Start completely dormant: zero DOM built and panel hidden until `?flags=signal-cairns`
    // dispatches `SIGNAL_CAIRNS_EVENT` with `{ active: true }`.
    el.hidden = true;

    let active = false;
    let showTrigger = true;
    let mountedDom = false;
    let destroyed = false;
    let rafId = 0;
    let lastOpenNonce = 0;
    let lastStatusNonce = -1;

    let cairns: readonly UiCairnItem[] = [];
    let counts: SignalCairnsCounts = DEFAULT_COUNTS;
    let eventReadView: ((out: ViewState) => boolean) | null = null;
    let selectedCairnId: string | null = null;
    let selectedKind: UiCairnKind = 'trail';
    let phrase: UiCairnPhrase = { ...DEFAULT_UI_CAIRN_PHRASE };
    let returnFocusTo: HTMLElement | null = null;

    const slots: CairnMarkerSlot[] = [];
    let markersLayer: HTMLDivElement | null = null;
    let barEl: HTMLDivElement | null = null;
    let openBtn: HTMLButtonElement | null = null;
    let badgeEl: HTMLSpanElement | null = null;
    let arrivalEl: HTMLDivElement | null = null;
    let inspectorEl: HTMLElement | null = null;
    let inspectorKindEl: HTMLSpanElement | null = null;
    let inspectorPhraseEl: HTMLParagraphElement | null = null;
    let inspectorMetaEl: HTMLParagraphElement | null = null;
    let dialogEl: HTMLDialogElement | null = null;
    let trailKindBtn: HTMLButtonElement | null = null;
    let trailKindSub: HTMLSpanElement | null = null;
    let beaconKindBtn: HTMLButtonElement | null = null;
    let beaconKindSub: HTMLSpanElement | null = null;
    let dirSelect: HTMLSelectElement | null = null;
    let subjSelect: HTMLSelectElement | null = null;
    let distSelect: HTMLSelectElement | null = null;
    let glyphSelect: HTMLSelectElement | null = null;
    let previewEl: HTMLOutputElement | null = null;
    let statusEl: HTMLDivElement | null = null;

    const dispatchAction = (detail: SignalCairnsActionDetail): void => {
      if (destroyed) return;
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(
            new CustomEvent<SignalCairnsActionDetail>(SIGNAL_CAIRNS_ACTION_EVENT, { detail }),
          );
        }
      } catch {
        // Isolate throwing host listeners so cairn controls remain responsive.
      }
    };

    const hasViewReader = (): boolean => Boolean(api.readViewSnapshot || eventReadView);

    const readActiveView = (out: ViewState): boolean => {
      try {
        if (api.readViewSnapshot?.(out)) return true;
      } catch {
        // Fall through to bridge view reader if api snapshot throws.
      }
      try {
        if (eventReadView?.(out)) return true;
      } catch {
        // Isolate throwing bridge view reader.
      }
      return false;
    };

    const findSelected = (): UiCairnItem | null => {
      if (!selectedCairnId) return null;
      for (let i = 0; i < cairns.length; i++) {
        const c = cairns[i];
        if (c && c.id === selectedCairnId) return c;
      }
      return null;
    };

    const updatePreview = (): void => {
      if (!previewEl) return;
      const prefix = selectedKind === 'beacon' ? 'Signal Beacon' : 'Trail Cairn';
      setText(previewEl, `${prefix}: ${formatUiCairnPhrase(phrase)}`);
    };

    const updateKindButtons = (): void => {
      if (trailKindBtn) setAttr(trailKindBtn, 'aria-pressed', String(selectedKind === 'trail'));
      if (beaconKindBtn) setAttr(beaconKindBtn, 'aria-pressed', String(selectedKind === 'beacon'));
      if (trailKindSub) setText(trailKindSub, `20 km · ${counts.trail}/${counts.maxTrail}`);
      if (beaconKindSub) setText(beaconKindSub, `500 km · ${counts.beacon}/${counts.maxBeacon}`);
      if (badgeEl) setText(badgeEl, String(counts.trail + counts.beacon));
    };

    const hasVisibleUi = (): boolean =>
      Boolean(
        showTrigger ||
          dialogEl?.open ||
          dialogEl?.hasAttribute('open') ||
          (arrivalEl && !arrivalEl.hidden) ||
          (inspectorEl && !inspectorEl.hidden),
      );

    const syncPanelVisibility = (): void => {
      if (barEl) barEl.hidden = !showTrigger;
      if (openBtn) openBtn.hidden = !showTrigger;
      el.hidden = !active || !hasVisibleUi();
    };

    const renderInspector = (): void => {
      if (!inspectorEl || !inspectorKindEl || !inspectorPhraseEl || !inspectorMetaEl) return;
      const item = findSelected();
      if (!item) {
        selectedCairnId = null;
        inspectorEl.hidden = true;
        syncPanelVisibility();
        return;
      }
      inspectorEl.hidden = false;
      setText(inspectorKindEl, item.kind === 'beacon' ? 'Signal Beacon' : 'Trail Cairn');
      setText(inspectorPhraseEl, item.label);
      const patinaPct = formatPatinaPercent(item.patina);
      const distText = Number.isFinite(item.distanceM) ? formatLength(item.distanceM) : '—';
      setText(
        inspectorMetaEl,
        `${distText} · ${formatPatinaState(item.patina)} (${patinaPct}% patina)`,
      );
      syncPanelVisibility();
    };

    const openComposer = (): void => {
      if (destroyed || !dialogEl) return;
      if (dialogEl.open) return;
      el.hidden = false;
      const activeEl = doc.activeElement;
      returnFocusTo =
        activeEl && typeof (activeEl as HTMLElement).focus === 'function'
          ? (activeEl as HTMLElement)
          : openBtn;
      api.exitPointerLock?.();
      api.releaseGameInput?.();
      updateKindButtons();
      updatePreview();
      if (dialogEl.isConnected && typeof dialogEl.showModal === 'function') {
        try {
          dialogEl.showModal();
          // Only a real top-layer modal is announced as modal (#5137).
          dialogEl.setAttribute('aria-modal', 'true');
        } catch {
          dialogEl.removeAttribute('aria-modal');
          dialogEl.setAttribute('open', '');
        }
      } else {
        dialogEl.removeAttribute('aria-modal');
        dialogEl.setAttribute('open', '');
      }
      trailKindBtn?.focus();
    };

    let closingComposer = false;
    const finishClosedComposer = (): void => {
      dialogEl?.removeAttribute('aria-modal');
      const target = returnFocusTo;
      returnFocusTo = null;
      if (!destroyed && target?.isConnected && typeof target.focus === 'function') {
        target.focus();
      }
      syncPanelVisibility();
    };

    const closeComposer = (): void => {
      if (!dialogEl) return;
      if (!dialogEl.open && !dialogEl.hasAttribute('open')) {
        dialogEl.removeAttribute('aria-modal');
        returnFocusTo = null;
        return;
      }
      closingComposer = true;
      try {
        if (dialogEl.open && typeof dialogEl.close === 'function') {
          try {
            dialogEl.close();
          } catch {
            dialogEl.removeAttribute('open');
          }
        } else {
          dialogEl.removeAttribute('open');
        }
      } finally {
        closingComposer = false;
      }
      finishClosedComposer();
    };

    const stopLoop = (): void => {
      if (rafId !== 0 && win) {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const hideAllMarkers = (): void => {
      for (const slot of slots) {
        slot.button.hidden = true;
        slot.cairnId = '';
      }
    };

    const projectMarkers = (): void => {
      const count = Math.min(cairns.length, MAX_VISIBLE_CAIRN_MARKERS);
      if (!active || count === 0 || !readActiveView(viewScratch)) {
        hideAllMarkers();
        return;
      }
      const width = markersLayer?.clientWidth || win?.innerWidth || 1280;
      const height = markersLayer?.clientHeight || win?.innerHeight || 720;
      poseScratch.pos.ts0 = viewScratch.ts0;
      poseScratch.pos.s = viewScratch.s;
      poseScratch.pos.u = viewScratch.u;
      poseScratch.pos.h = viewScratch.h;
      poseScratch.yaw = viewScratch.yaw;
      poseScratch.pitch = viewScratch.pitch;
      poseScratch.fovRad = viewScratch.fovRad;

      const radiusM = state.ring.radiusM;
      const circumferenceM = state.ring.circumferenceM;

      // Pass 1 (write-only): project every cairn and update visibility/text/attrs without
      // reading layout geometry so dirty markers incur at most one batched reflow (#1182).
      let anySizeDirty = false;
      for (let i = 0; i < count; i++) {
        const item = cairns[i];
        const slot = slots[i];
        if (!item || !slot) continue;
        projectRingPosInto(
          poseScratch,
          item.pos,
          radiusM,
          circumferenceM,
          width,
          height,
          projScratch,
        );
        if (
          !Number.isFinite(projScratch.distanceM) ||
          !Number.isFinite(projScratch.x) ||
          !Number.isFinite(projScratch.y)
        ) {
          slot.button.hidden = true;
          slot.cairnId = '';
          slot.visibleThisFrame = false;
          slot.sizeDirty = false;
          continue;
        }
        const wasHidden = slot.button.hidden;
        slot.button.hidden = false;
        slot.visibleThisFrame = true;
        slot.projX = projScratch.x;
        slot.projY = projScratch.y;
        slot.projDeg = Number.isFinite(projScratch.arrowDeg) ? projScratch.arrowDeg : 0;
        slot.projOff = projScratch.offScreen;
        slot.cairnId = item.id;
        setAttr(slot.button, 'data-cairn-id', item.id);
        if (item.kind !== slot.lastKind) {
          slot.lastKind = item.kind;
          setAttr(slot.button, 'data-kind', item.kind);
        }
        const opacity = String(markerOpacityForPatina(item.patina, item.kind));
        if (opacity !== slot.lastOpacity) {
          slot.lastOpacity = opacity;
          slot.button.style.opacity = opacity;
        }
        const distText = formatLength(projScratch.distanceM);
        let sizeDirty = Boolean(wasHidden) || slot.halfW === 0;
        if (item.label !== slot.lastLabel) {
          slot.lastLabel = item.label;
          setText(slot.label, item.label);
          setAttr(
            slot.button,
            'aria-label',
            `${item.kind === 'beacon' ? 'Signal Beacon' : 'Trail Cairn'}: ${item.label}, ${distText}`,
          );
          sizeDirty = true;
        }
        if (distText !== slot.lastDist) {
          slot.lastDist = distText;
          setText(slot.dist, distText);
          sizeDirty = true;
        }
        if (projScratch.offScreen !== slot.lastOff) {
          slot.lastOff = projScratch.offScreen;
          setAttr(slot.button, 'data-offscreen', String(projScratch.offScreen));
          slot.icon.toggleAttribute('hidden', projScratch.offScreen);
          slot.arrow.toggleAttribute('hidden', !projScratch.offScreen);
          sizeDirty = true;
        }
        slot.sizeDirty = sizeDirty;
        if (sizeDirty) anySizeDirty = true;
      }

      for (let i = count; i < slots.length; i++) {
        const slot = slots[i];
        if (slot) {
          slot.button.hidden = true;
          slot.cairnId = '';
          slot.visibleThisFrame = false;
          slot.sizeDirty = false;
        }
      }

      // Pass 2 (read-only): measure dirty marker dimensions in a single batched pass.
      if (anySizeDirty) {
        for (let i = 0; i < count; i++) {
          const slot = slots[i];
          if (!slot?.visibleThisFrame || !slot.sizeDirty) continue;
          slot.halfW = slot.button.offsetWidth * 0.5;
          slot.halfH = slot.button.offsetHeight * 0.5;
          slot.sizeDirty = false;
        }
      }

      // Pass 3 (write-only): apply clamped screen transforms without reading layout.
      for (let i = 0; i < count; i++) {
        const slot = slots[i];
        if (!slot?.visibleThisFrame) continue;
        const padX = Math.max(12, slot.halfW + 12);
        const padY = Math.max(12, slot.halfH + 12);
        const drawX =
          width > padX * 2 ? Math.max(padX, Math.min(width - padX, slot.projX)) : width * 0.5;
        const drawY =
          height > padY * 2 ? Math.max(padY, Math.min(height - padY, slot.projY)) : height * 0.5;
        if (slot.projOff && !(Math.abs(slot.projDeg - slot.lastDeg) < 0.5)) {
          slot.lastDeg = slot.projDeg;
          slot.arrow.style.transform = `rotate(${slot.projDeg.toFixed(1)}deg)`;
        }
        if (!(Math.abs(drawX - slot.lastX) < 0.25) || !(Math.abs(drawY - slot.lastY) < 0.25)) {
          slot.lastX = drawX;
          slot.lastY = drawY;
          slot.button.dataset.x = drawX.toFixed(1);
          slot.button.dataset.y = drawY.toFixed(1);
          slot.button.style.transform = `translate3d(${drawX.toFixed(1)}px, ${drawY.toFixed(1)}px, 0) translate(-50%, -50%)`;
        }
      }
    };

    const frame = (): void => {
      rafId = 0;
      if (destroyed || !active || cairns.length === 0) return;
      projectMarkers();
      if (!destroyed && active && win && cairns.length > 0 && hasViewReader()) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const syncLoop = (): void => {
      if (destroyed || !active || cairns.length === 0 || !hasViewReader()) {
        stopLoop();
        return;
      }
      if (rafId === 0 && win) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const ensureDom = (): void => {
      if (mountedDom) return;
      mountedDom = true;

      const frag = doc.createDocumentFragment();
      frag.append(h('style', {}, CSS));

      // 1. Projected markers layer
      markersLayer = h('div', {
        class: 'aw-cairn-markers-layer',
        role: 'region',
        'aria-label': 'Nearby signal cairns and beacons',
      });
      for (let i = 0; i < MAX_VISIBLE_CAIRN_MARKERS; i++) {
        const icon = makeMarkerIconSvg(doc);
        const arrow = makeArrowSvg(doc);
        arrow.setAttribute('hidden', '');
        const label = h('span', { class: 'aw-cairn-marker-label' });
        const dist = h('span', { class: 'aw-cairn-marker-dist' });
        const button = h(
          'button',
          {
            type: 'button',
            class: 'aw-cairn-marker',
            hidden: true,
            'data-offscreen': 'false',
            'data-kind': 'trail',
          },
          icon,
          arrow,
          label,
          dist,
        );
        const slot: CairnMarkerSlot = {
          button,
          icon,
          arrow,
          label,
          dist,
          cairnId: '',
          lastX: Number.NaN,
          lastY: Number.NaN,
          lastDeg: Number.NaN,
          lastOff: false,
          lastLabel: '',
          lastDist: '',
          lastKind: 'trail',
          lastOpacity: '',
          halfW: 0,
          halfH: 0,
          projX: 0,
          projY: 0,
          projDeg: 0,
          projOff: false,
          sizeDirty: false,
          visibleThisFrame: false,
        };
        button.addEventListener('click', () => {
          if (destroyed || !slot.cairnId) return;
          selectedCairnId = slot.cairnId;
          renderInspector();
        });
        slots.push(slot);
        markersLayer.append(button);
      }
      // Mount directly on `.aw-ui` (outside `.aw-panel`'s `backdrop-filter` containing block)
      // so `position: fixed; inset: 0` spans the full viewport instead of the corner pill (#988).
      const layerHost = el.closest('.aw-ui') ?? doc.body;
      layerHost?.append(markersLayer);

      // 2. Compact corner trigger + optional read-only ?cairn= arrival preview
      badgeEl = h('span', { class: 'aw-cairn-badge' }, '0');
      openBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-cairn-open-btn',
          'aria-keyshortcuts': 'B',
        },
        'Place Cairn',
        badgeEl,
      );
      openBtn.addEventListener('click', () => {
        if (!destroyed) openComposer();
      });
      arrivalEl = h('div', { class: 'aw-cairn-arrival', hidden: true, role: 'status' });
      barEl = h('div', { class: 'aw-cairn-bar' }, openBtn);
      frag.append(barEl, arrivalEl);

      // 3. Compact Cairn Inspector Card
      inspectorKindEl = h('span', { class: 'aw-cairn-inspector-kind' });
      const closeInspectorBtn = h(
        'button',
        { type: 'button', 'aria-label': 'Close cairn details' },
        'Close',
      );
      closeInspectorBtn.addEventListener('click', () => {
        if (destroyed) return;
        selectedCairnId = null;
        renderInspector();
      });
      inspectorPhraseEl = h('p', { class: 'aw-cairn-inspector-phrase' });
      inspectorMetaEl = h('p', { class: 'aw-cairn-inspector-meta' });

      const trackBtn = h('button', { type: 'button', 'data-action': 'track' }, 'Track as Waypoint');
      trackBtn.addEventListener('click', () => {
        if (destroyed) return;
        const item = findSelected();
        if (!item) return;
        dispatchAction({ type: 'track', id: item.id, pos: item.pos, label: item.label });
        toast('Tracking cairn as waypoint');
      });

      const copyBtn = h('button', { type: 'button', 'data-action': 'copy' }, 'Copy Permalink');
      copyBtn.addEventListener('click', () => {
        if (destroyed) return;
        const item = findSelected();
        if (!item) return;
        const writer =
          api.copyText ??
          ((text: string) =>
            win?.navigator.clipboard?.writeText
              ? win.navigator.clipboard.writeText(text)
              : Promise.resolve());
        void Promise.resolve(writer(item.permalink))
          .then(() => {
            toast('Cairn permalink copied');
          })
          .catch(() => {
            toast('Could not copy permalink');
          });
        dispatchAction({ type: 'copyPermalink', id: item.id, permalink: item.permalink });
      });

      const removeBtn = h('button', { type: 'button', 'data-action': 'remove' }, 'Remove');
      removeBtn.addEventListener('click', () => {
        if (destroyed) return;
        const item = findSelected();
        if (!item) return;
        dispatchAction({ type: 'remove', id: item.id });
        selectedCairnId = null;
        renderInspector();
      });

      inspectorEl = h(
        'section',
        {
          class: 'aw-cairn-inspector',
          hidden: true,
          'aria-label': 'Selected signal cairn',
        },
        h('div', { class: 'aw-cairn-inspector-head' }, inspectorKindEl, closeInspectorBtn),
        inspectorPhraseEl,
        inspectorMetaEl,
        h('div', { class: 'aw-cairn-inspector-actions' }, trackBtn, copyBtn, removeBtn),
      );
      frag.append(inspectorEl);

      // 4. Keyboard-accessible <dialog> composer modal (closed Tier 1 phrase wheel, zero free text)
      const dialogTitleId = uid('cairn-title');
      trailKindSub = h('span', { class: 'aw-cairn-kind-sub' }, '20 km · 0/64');
      trailKindBtn = h(
        'button',
        { type: 'button', class: 'aw-cairn-kind-btn', 'aria-pressed': 'true' },
        h('strong', {}, 'Trail Cairn'),
        trailKindSub,
      );
      trailKindBtn.addEventListener('click', () => {
        if (destroyed) return;
        selectedKind = 'trail';
        updateKindButtons();
        updatePreview();
      });

      beaconKindSub = h('span', { class: 'aw-cairn-kind-sub' }, '500 km · 0/16');
      beaconKindBtn = h(
        'button',
        { type: 'button', class: 'aw-cairn-kind-btn', 'aria-pressed': 'false' },
        h('strong', {}, 'Signal Beacon'),
        beaconKindSub,
      );
      beaconKindBtn.addEventListener('click', () => {
        if (destroyed) return;
        selectedKind = 'beacon';
        updateKindButtons();
        updatePreview();
      });

      const makeSelectField = <T extends string>(
        labelText: string,
        values: readonly T[],
        format: (v: T) => string,
        initial: T,
        onChange: (v: T) => void,
      ): { wrapper: HTMLDivElement; select: HTMLSelectElement } => {
        const id = uid('cairn-field');
        const select = h(
          'select',
          { id, name: labelText.toLowerCase() },
          ...values.map((v) =>
            h('option', { value: v, selected: v === initial ? true : undefined }, format(v)),
          ),
        );
        select.value = initial;
        select.addEventListener('change', () => {
          if (destroyed) return;
          if (!(values as readonly string[]).includes(select.value)) return;
          onChange(select.value as T);
          updatePreview();
        });
        const wrapper = h(
          'div',
          { class: 'aw-cairn-field' },
          h('label', { for: id }, labelText),
          select,
        );
        return { wrapper, select };
      };

      const dirField = makeSelectField<UiCairnDirection>(
        'Direction',
        UI_CAIRN_DIRECTIONS,
        directionLabel,
        phrase.direction,
        (v) => {
          phrase = { ...phrase, direction: v };
        },
      );
      dirSelect = dirField.select;

      const subjField = makeSelectField<UiCairnSubject>(
        'Subject',
        UI_CAIRN_SUBJECTS,
        subjectLabel,
        phrase.subject,
        (v) => {
          phrase = { ...phrase, subject: v };
        },
      );
      subjSelect = subjField.select;

      const distField = makeSelectField<UiCairnDistance>(
        'Distance',
        UI_CAIRN_DISTANCES,
        distanceLabel,
        phrase.distance,
        (v) => {
          phrase = { ...phrase, distance: v };
        },
      );
      distSelect = distField.select;

      const glyphField = makeSelectField<UiCairnGlyph>(
        'Builder Glyph',
        UI_CAIRN_GLYPHS,
        glyphLabel,
        phrase.glyph,
        (v) => {
          phrase = { ...phrase, glyph: v };
        },
      );
      glyphSelect = glyphField.select;

      previewEl = h('output', {
        class: 'aw-cairn-preview',
        'aria-live': 'polite',
      });
      statusEl = h('div', {
        class: 'aw-cairn-status',
        role: 'status',
        'aria-live': 'polite',
      });

      const cancelBtn = h('button', { type: 'button', class: 'aw-cairn-cancel' }, 'Cancel');
      cancelBtn.addEventListener('click', () => {
        if (!destroyed) closeComposer();
      });
      const closeXBtn = h(
        'button',
        { type: 'button', class: 'aw-cairn-cancel', 'aria-label': 'Close composer' },
        '✕',
      );
      closeXBtn.addEventListener('click', () => {
        if (!destroyed) closeComposer();
      });
      const submitBtn = h('button', { type: 'submit', class: 'aw-cairn-submit' }, 'Place');

      const form = h(
        'form',
        { class: 'aw-cairn-form' },
        h(
          'fieldset',
          { class: 'aw-cairn-kind-group' },
          h('legend', { class: 'aw-sr-only' }, 'Marker kind'),
          trailKindBtn,
          beaconKindBtn,
        ),
        h(
          'div',
          { class: 'aw-cairn-wheel' },
          dirField.wrapper,
          subjField.wrapper,
          distField.wrapper,
          glyphField.wrapper,
        ),
        previewEl,
        statusEl,
        h('div', { class: 'aw-cairn-dialog-actions' }, cancelBtn, submitBtn),
      );

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (destroyed) return;
        const candidate: UiCairnPhrase = {
          direction: (dirSelect?.value ?? phrase.direction) as UiCairnDirection,
          subject: (subjSelect?.value ?? phrase.subject) as UiCairnSubject,
          distance: (distSelect?.value ?? phrase.distance) as UiCairnDistance,
          glyph: (glyphSelect?.value ?? phrase.glyph) as UiCairnGlyph,
        };
        if (!isValidUiCairnPhrase(candidate)) return;
        phrase = candidate;
        dispatchAction({ type: 'place', kind: selectedKind, phrase: candidate });
      });

      dialogEl = h(
        'dialog',
        {
          class: 'aw-cairn-dialog',
          closedby: 'any',
          'aria-labelledby': dialogTitleId,
        },
        h(
          'div',
          { class: 'aw-cairn-dialog-head' },
          h('h2', { id: dialogTitleId, class: 'aw-cairn-dialog-title' }, 'Place Signal Cairn'),
          closeXBtn,
        ),
        form,
      );
      dialogEl.addEventListener('cancel', (e) => {
        e.preventDefault();
        if (!destroyed) closeComposer();
      });
      dialogEl.addEventListener?.('close', () => {
        if (!closingComposer && !destroyed) finishClosedComposer();
      });

      frag.append(dialogEl);
      el.append(frag);
      updateKindButtons();
      updatePreview();
    };

    const applyEventDetail = (rawDetail: SignalCairnsPanelDetail | undefined): void => {
      if (destroyed) return;
      const detail = normalizeSignalCairnsPanelDetail(rawDetail);
      if (!detail?.active) {
        active = false;
        cairns = [];
        eventReadView = null;
        selectedCairnId = null;
        stopLoop();
        if (mountedDom) {
          closeComposer();
          hideAllMarkers();
          if (markersLayer) markersLayer.hidden = true;
          if (inspectorEl) inspectorEl.hidden = true;
          if (arrivalEl) arrivalEl.hidden = true;
        }
        el.hidden = true;
        return;
      }

      active = true;
      if (detail.showTrigger !== undefined) {
        showTrigger = detail.showTrigger;
      }
      ensureDom();
      if (markersLayer) markersLayer.hidden = false;

      if (detail.readView !== undefined) {
        eventReadView = detail.readView;
      }

      if (detail.cairns !== undefined) {
        cairns = detail.cairns;
      }
      if (detail.counts !== undefined) {
        counts = detail.counts;
      }
      if (arrivalEl) {
        if (detail.arrivalPreview) {
          arrivalEl.hidden = false;
          const kindName =
            detail.arrivalPreview.kind === 'beacon' ? 'Signal Beacon' : 'Trail Cairn';
          setText(arrivalEl, `Shared ${kindName}: ${detail.arrivalPreview.label}`);
        } else {
          arrivalEl.hidden = true;
        }
      }
      if (detail.statusMessage !== undefined && statusEl) {
        const msg = detail.statusMessage;
        if (msg === null) {
          setText(statusEl, '');
          statusEl.removeAttribute('data-kind');
        } else {
          setText(statusEl, msg.text);
          setAttr(statusEl, 'data-kind', msg.kind);
          const nonce = msg.nonce ?? 0;
          if (nonce !== lastStatusNonce) {
            lastStatusNonce = nonce;
            if (msg.kind === 'info' && dialogEl?.open) {
              closeComposer();
              toast(msg.text);
            }
          }
        }
      }

      updateKindButtons();
      renderInspector();
      syncPanelVisibility();
      projectMarkers();
      syncLoop();

      if (
        detail.openComposerNonce !== undefined &&
        detail.openComposerNonce > 0 &&
        detail.openComposerNonce !== lastOpenNonce
      ) {
        lastOpenNonce = detail.openComposerNonce;
        openComposer();
      }
    };

    const onCairnsEvent = (evt: Event): void => {
      if (destroyed || !evt || typeof evt !== 'object') return;
      const detail = (evt as CustomEvent<SignalCairnsPanelDetail | undefined>).detail;
      applyEventDetail(detail);
    };

    try {
      doc.addEventListener(SIGNAL_CAIRNS_EVENT, onCairnsEvent);
    } catch {
      // Isolate minimal host documents without event listener support.
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(SIGNAL_CAIRNS_READY_EVENT));
      }
    } catch {
      // Isolate throwing replay listeners on mount.
    }

    return {
      render(changed) {
        if (destroyed || !active) return;
        if (changed.size > 0 && !changed.has('ring') && !changed.has('address')) return;
        projectMarkers();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        active = false;
        eventReadView = null;
        stopLoop();
        try {
          doc.removeEventListener(SIGNAL_CAIRNS_EVENT, onCairnsEvent);
        } catch {
          // Ignore teardown errors on minimal host documents.
        }
        closeComposer();
        markersLayer?.remove();
        markersLayer = null;
        el.replaceChildren();
        el.hidden = true;
        cairns = [];
        selectedCairnId = null;
        returnFocusTo = null;
        slots.length = 0;
        openBtn = null;
        badgeEl = null;
        arrivalEl = null;
        inspectorEl = null;
        inspectorKindEl = null;
        inspectorPhraseEl = null;
        inspectorMetaEl = null;
        dialogEl = null;
        trailKindBtn = null;
        trailKindSub = null;
        beaconKindBtn = null;
        beaconKindSub = null;
        dirSelect = null;
        subjSelect = null;
        distSelect = null;
        glyphSelect = null;
        previewEl = null;
        statusEl = null;
      },
    };
  },
};

export default panel;
