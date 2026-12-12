// Physical World Artifacts UI panel (`?flags=physical-artifacts`, `#194`):
// completely dormant (`el.hidden = true`, zero DOM, zero rAF) until `boot.ts` activates it.
import { emptyViewState, type ViewState } from '@arcward/core';
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText, uid } from '../../dom.ts';
import { formatLength } from '../../format.ts';
import type { Panel } from '../../types.ts';
import {
  DEFAULT_MARKER_MARGIN_PX,
  type ProjectedMarker,
  projectRingPosInto,
  ringCircumferenceM,
  type ViewPose,
} from '../waypoints/project.ts';
import {
  artifactMarkerOpacityForPatina,
  DEFAULT_UI_CAIRN_PHRASE,
  formatBottleTravel,
  formatPatinaState,
  formatUiCairnPhrase,
  formatUiChimeLabel,
  isValidUiCairnPhrase,
  isValidUiChimeMaterial,
  isValidUiChimeScale,
  MAX_VISIBLE_ARTIFACT_MARKERS,
  normalizePhysicalArtifactsPanelDetail,
  PHYSICAL_ARTIFACTS_ACTION_EVENT,
  PHYSICAL_ARTIFACTS_EVENT,
  PHYSICAL_ARTIFACTS_READY_EVENT,
  type PhysicalArtifactsActionDetail,
  type PhysicalArtifactsCounts,
  type PhysicalArtifactsPanelDetail,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
  UI_CHIME_MATERIALS,
  UI_CHIME_SCALES,
  type UiArtifactItem,
  type UiArtifactKind,
  type UiCairnPhrase,
  type UiChimeMaterial,
  type UiChimeScale,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const ARTIFACTS_CSS = `
.aw-panel.aw-p-artifacts {
  width: auto;
  max-width: min(24em, calc(100dvw - 24px));
  padding: 0.48em 0.64em;
  display: flex;
  flex-direction: column;
  gap: 0.45em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
}
.aw-artifact-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  flex-wrap: wrap;
}
.aw-artifact-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: max(28px, 2.1em);
  font-weight: 600;
}
.aw-artifact-badge {
  font-size: 0.88em;
  color: var(--aw-accent);
  font-variant-numeric: tabular-nums;
}
.aw-artifact-kbd {
  font-size: 0.78em;
  padding: 0.08em 0.36em;
  border-radius: 4px;
  background: rgb(255 255 255 / 0.12);
  color: var(--aw-dim);
  font-family: inherit;
}
.aw-artifact-arrival {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  font-size: 0.84em;
  color: var(--aw-text);
  padding: 0.34em 0.56em;
  border-radius: var(--aw-control-radius);
  background: rgb(10 13 20 / 0.92);
  border: 1px solid var(--aw-accent);
}
.aw-artifact-arrival[hidden] { display: none; }
.aw-artifact-markers-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: 2;
}
.aw-artifact-markers-layer[hidden],
.aw-panel.aw-p-artifacts[hidden],
.aw-ui.aw-clean .aw-artifact-markers-layer,
html.aw-clean .aw-artifact-markers-layer,
body.aw-clean .aw-artifact-markers-layer,
body:has(.aw-ui.aw-clean) .aw-artifact-markers-layer,
.aw-clean .aw-artifact-markers-layer,
html.aw-clean .aw-panel.aw-p-artifacts,
body.aw-clean .aw-panel.aw-p-artifacts,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-artifacts,
.aw-ui.aw-clean .aw-panel.aw-p-artifacts,
.aw-clean .aw-panel.aw-p-artifacts {
  display: none;
}
.aw-ui button.aw-artifact-marker,
.aw-artifact-marker {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.36em;
  max-width: 21em;
  min-height: 28px;
  padding: 0.24em 0.58em;
  border-radius: 999px;
  background: rgb(10 13 20 / 0.92);
  border: 1px solid rgb(134 226 206 / 0.72);
  color: var(--aw-text);
  font-size: 0.84em;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 2px 10px rgb(0 0 0 / 0.52);
  will-change: transform;
}
.aw-ui button.aw-artifact-marker:hover:not(:disabled),
.aw-artifact-marker:hover:not(:disabled) {
  background: rgb(16 22 34 / 0.96);
  border-color: var(--aw-accent);
}
.aw-ui button.aw-artifact-marker[hidden],
.aw-artifact-marker[hidden] { display: none; }
.aw-ui button.aw-artifact-marker[data-kind="chime"],
.aw-artifact-marker[data-kind="chime"] {
  border-color: var(--aw-accent);
}
.aw-ui button.aw-artifact-marker[data-audible="true"],
.aw-artifact-marker[data-audible="true"] {
  box-shadow: 0 0 0 2px rgb(255 200 114 / 0.52), 0 0 14px rgb(255 200 114 / 0.44), 0 2px 10px rgb(0 0 0 / 0.52);
  animation: aw-chime-pulse 1.8s ease-in-out infinite;
}
@keyframes aw-chime-pulse {
  0%, 100% { box-shadow: 0 0 0 2px rgb(255 200 114 / 0.42), 0 0 10px rgb(255 200 114 / 0.3), 0 2px 10px rgb(0 0 0 / 0.52); }
  50% { box-shadow: 0 0 0 4px rgb(255 200 114 / 0.65), 0 0 18px rgb(255 200 114 / 0.55), 0 2px 10px rgb(0 0 0 / 0.52); }
}
.aw-artifact-marker:focus-visible,
.aw-artifact-open-btn:focus-visible,
.aw-artifact-arrival button:focus-visible,
.aw-artifact-inspector button:focus-visible,
.aw-artifact-kind-btn:focus-visible,
.aw-artifact-submit:focus-visible,
.aw-artifact-cancel:focus-visible,
.aw-artifact-field select:focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
}
.aw-artifact-icon,
.aw-artifact-arrow {
  flex: 0 0 auto;
  width: 0.92em;
  height: 0.92em;
  color: var(--aw-accent);
}
.aw-artifact-marker[data-kind="bottle"] .aw-artifact-icon {
  color: #8ce4d2;
}
.aw-artifact-icon[hidden],
.aw-artifact-arrow[hidden] { display: none; }
.aw-artifact-marker-label {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--aw-text);
}
.aw-artifact-marker-dist {
  flex: 0 0 auto;
  font-size: 0.92em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
}
.aw-artifact-inspector {
  display: flex;
  flex-direction: column;
  gap: 0.5em;
  padding: 0.62em 0.74em;
  border-radius: var(--aw-radius);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  border: 1px solid var(--aw-control-line);
  color: var(--aw-text);
  max-width: min(24em, calc(100dvw - 24px));
}
.aw-artifact-inspector[hidden] { display: none; }
.aw-artifact-inspector-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
}
.aw-artifact-inspector-kind {
  font-size: 0.76em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-accent);
}
.aw-artifact-inspector-title {
  margin: 0;
  font-size: 0.96em;
  font-weight: 650;
  color: var(--aw-text);
}
.aw-artifact-inspector-meta {
  margin: 0;
  font-size: 0.84em;
  color: var(--aw-dim);
}
.aw-artifact-inspector-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 0.36em;
}
.aw-artifact-inspector-actions button {
  min-height: 30px;
  font-size: 0.84em;
}
.aw-artifact-dialog {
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
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-artifact-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-artifact-dialog::backdrop {
  background: rgb(5 8 14 / 0.62);
}
.aw-artifact-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  margin-bottom: 0.7em;
}
.aw-artifact-dialog-title {
  margin: 0;
  font-size: 1.04em;
  font-weight: 700;
  color: var(--aw-text);
}
.aw-artifact-form {
  display: flex;
  flex-direction: column;
  gap: 0.72em;
}
.aw-artifact-kind-group {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.45em;
  border: 0;
  margin: 0;
  padding: 0;
}
.aw-ui button.aw-artifact-kind-btn,
.aw-artifact-kind-btn {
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
.aw-ui button.aw-artifact-kind-btn[aria-pressed="true"],
.aw-artifact-kind-btn[aria-pressed="true"] {
  border-color: var(--aw-accent);
  background: var(--aw-accent-bg);
}
.aw-artifact-kind-sub {
  font-size: 0.8em;
  color: var(--aw-dim);
}
.aw-artifact-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.55em;
}
.aw-artifact-grid[hidden] { display: none; }
.aw-artifact-field {
  display: flex;
  flex-direction: column;
  gap: 0.24em;
}
.aw-artifact-field label {
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-artifact-field select {
  min-height: 36px;
  padding: 0.34em 0.52em;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: #141a28;
  color: var(--aw-text);
  font: inherit;
}
.aw-artifact-preview {
  padding: 0.56em 0.72em;
  border-radius: var(--aw-control-radius);
  background: #121826;
  border: 1px solid var(--aw-line);
  color: var(--aw-text);
  font-weight: 600;
}
.aw-artifact-status {
  min-height: 1.3em;
  font-size: 0.86em;
  color: var(--aw-dim);
}
.aw-artifact-status[data-kind="error"] { color: var(--aw-bad); }
.aw-artifact-status[data-kind="info"] { color: var(--aw-good); }
.aw-artifact-dialog-actions {
  display: flex;
  justify-content: flex-end;
  gap: 0.5em;
  margin-top: 0.2em;
}
.aw-ui button.aw-artifact-submit,
.aw-artifact-submit {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  color: var(--aw-text);
  font-weight: 650;
  min-height: 36px;
  padding: 0.36em 0.9em;
}
.aw-ui button.aw-artifact-cancel,
.aw-artifact-cancel {
  min-height: 36px;
  padding: 0.36em 0.8em;
}
${progressiveDialogCss('dialog.aw-artifact-dialog')}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-artifact-marker,
  .aw-ui button.aw-artifact-marker[data-audible="true"],
  .aw-artifact-marker,
  .aw-artifact-marker[data-audible="true"],
  dialog.aw-artifact-dialog,
  .aw-artifact-dialog,
  .aw-artifact-dialog::backdrop {
    transition: none;
    animation: none;
    scale: none;
  }
}
@media (forced-colors: active) {
  .aw-artifact-inspector,
  .aw-artifact-dialog,
  .aw-artifact-arrival,
  .aw-artifact-preview {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ui button.aw-artifact-marker,
  .aw-artifact-marker,
  .aw-ui button.aw-artifact-marker:hover:not(:disabled),
  .aw-artifact-marker:hover:not(:disabled),
  .aw-ui button.aw-artifact-marker[data-kind="chime"],
  .aw-artifact-marker[data-kind="chime"],
  .aw-ui button.aw-artifact-open-btn,
  .aw-artifact-open-btn,
  .aw-artifact-arrival button,
  .aw-artifact-inspector button,
  .aw-ui button.aw-artifact-kind-btn,
  .aw-ui button.aw-artifact-submit,
  .aw-ui button.aw-artifact-cancel,
  .aw-artifact-kind-btn,
  .aw-artifact-submit,
  .aw-artifact-cancel {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    box-shadow: none;
  }
  .aw-artifact-marker-label,
  .aw-artifact-marker-dist,
  .aw-artifact-kind-sub {
    color: inherit;
  }
  .aw-ui button.aw-artifact-kind-btn[aria-pressed="true"],
  .aw-artifact-kind-btn[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-artifact-field select {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border-color: FieldText;
  }
  .aw-artifact-icon,
  .aw-artifact-arrow,
  .aw-artifact-badge,
  .aw-artifact-inspector-kind {
    color: Highlight;
  }
  .aw-ui button.aw-artifact-marker[data-audible="true"],
  .aw-artifact-marker[data-audible="true"] {
    border: 2px solid Highlight;
  }
  .aw-artifact-marker:focus-visible,
  .aw-artifact-open-btn:focus-visible,
  .aw-artifact-arrival button:focus-visible,
  .aw-artifact-inspector button:focus-visible,
  .aw-artifact-kind-btn:focus-visible,
  .aw-artifact-submit:focus-visible,
  .aw-artifact-cancel:focus-visible,
  .aw-artifact-field select:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = ARTIFACTS_CSS;

function makeArtifactIconSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-artifact-icon');
  svg.setAttribute('aria-hidden', 'true');
  const diamond = doc.createElementNS(SVG_NS, 'polygon');
  diamond.setAttribute('points', '6,1 10.5,6 6,11 1.5,6');
  diamond.setAttribute('fill', 'currentColor');
  svg.append(diamond);
  return svg;
}

function makeArrowSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 12 12');
  svg.setAttribute('class', 'aw-artifact-arrow');
  svg.setAttribute('aria-hidden', 'true');
  const poly = doc.createElementNS(SVG_NS, 'polygon');
  poly.setAttribute('points', '10.5,6 2.5,1.8 4.4,6 2.5,10.2');
  poly.setAttribute('fill', 'currentColor');
  svg.append(poly);
  return svg;
}

/** Focused element, descending into open shadow roots so focus restore targets the real control. */
function deepActiveElement(doc: Document): HTMLElement | null {
  let active: Element | null = doc.activeElement;
  for (let depth = 0; depth < 16 && active?.shadowRoot?.activeElement; depth++) {
    active = active.shadowRoot.activeElement;
  }
  return active instanceof HTMLElement ? active : null;
}

interface ArtifactMarkerSlot {
  button: HTMLButtonElement;
  icon: SVGSVGElement;
  arrow: SVGSVGElement;
  label: HTMLSpanElement;
  dist: HTMLSpanElement;
  artifactId: string;
  lastX: number;
  lastY: number;
  lastDeg: number;
  lastOff: boolean;
  lastLabel: string;
  lastDist: string;
  lastKind: string;
  lastAudible: string;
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

const DEFAULT_COUNTS: PhysicalArtifactsCounts = {
  bottle: 0,
  maxBottle: 32,
  chime: 0,
  maxChime: 32,
};

const panel: Panel = {
  id: 'artifacts',
  area: 'bottom-left',
  order: 55,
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

    // Completely dormant until `?flags=physical-artifacts` activates via `PHYSICAL_ARTIFACTS_EVENT`.
    el.hidden = true;

    let active = false;
    let showTrigger = true;
    let mountedDom = false;
    let destroyed = false;
    let rafId = 0;
    let lastOpenNonce = 0;
    let lastStatusNonce = -1;
    let eventReadView: ((out: ViewState) => boolean) | null = null;

    let artifacts: readonly UiArtifactItem[] = [];
    let counts: PhysicalArtifactsCounts = DEFAULT_COUNTS;
    let audibleChimeId: string | null = null;
    let muted = false;
    let selectedId: string | null = null;
    let selectedKind: UiArtifactKind = 'bottle';
    let phrase: UiCairnPhrase = { ...DEFAULT_UI_CAIRN_PHRASE };
    let chimeScale: UiChimeScale = 'pentatonic';
    let chimeMaterial: UiChimeMaterial = 'brass';
    let returnFocusTo: HTMLElement | null = null;

    const slots: ArtifactMarkerSlot[] = [];
    let markersLayer: HTMLDivElement | null = null;
    let barEl: HTMLDivElement | null = null;
    let openBtn: HTMLButtonElement | null = null;
    let badgeEl: HTMLSpanElement | null = null;
    let arrivalEl: HTMLDivElement | null = null;
    let arrivalTextEl: HTMLSpanElement | null = null;
    let inspectorEl: HTMLElement | null = null;
    let inspectorKindEl: HTMLSpanElement | null = null;
    let inspectorTitleEl: HTMLParagraphElement | null = null;
    let inspectorMetaEl: HTMLParagraphElement | null = null;
    let dialogEl: HTMLDialogElement | null = null;
    let bottleKindBtn: HTMLButtonElement | null = null;
    let bottleKindSub: HTMLSpanElement | null = null;
    let chimeKindBtn: HTMLButtonElement | null = null;
    let chimeKindSub: HTMLSpanElement | null = null;
    let bottleGrid: HTMLDivElement | null = null;
    let chimeGrid: HTMLDivElement | null = null;
    let dirSelect: HTMLSelectElement | null = null;
    let subjSelect: HTMLSelectElement | null = null;
    let distSelect: HTMLSelectElement | null = null;
    let glyphSelect: HTMLSelectElement | null = null;
    let scaleSelect: HTMLSelectElement | null = null;
    let materialSelect: HTMLSelectElement | null = null;
    let previewEl: HTMLDivElement | null = null;
    let statusEl: HTMLDivElement | null = null;
    let submitBtn: HTMLButtonElement | null = null;

    const dispatchAction = (detail: PhysicalArtifactsActionDetail): void => {
      if (destroyed) return;
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(new CustomEvent(PHYSICAL_ARTIFACTS_ACTION_EVENT, { detail }));
        }
      } catch {
        // Isolate throwing host listeners so artifact controls stay responsive.
      }
    };

    const activeReadView = (): ((out: ViewState) => boolean) | null =>
      api.readViewSnapshot ?? eventReadView;

    const readPose = (): ViewPose | null => {
      const reader = activeReadView();
      let ok = false;
      try {
        ok = Boolean(reader?.(viewScratch));
      } catch {
        ok = false;
      }
      if (!ok) return null;
      poseScratch.pos.ts0 = viewScratch.ts0;
      poseScratch.pos.s = viewScratch.s;
      poseScratch.pos.u = viewScratch.u;
      poseScratch.pos.h = viewScratch.h;
      poseScratch.yaw = viewScratch.yaw;
      poseScratch.pitch = viewScratch.pitch;
      poseScratch.fovRad = viewScratch.fovRad > 0 ? viewScratch.fovRad : 1.2;
      return poseScratch;
    };

    const stopLoop = (): void => {
      if (rafId !== 0 && win) {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const syncComposer = (): void => {
      if (!bottleKindBtn || !chimeKindBtn || !previewEl || !submitBtn) return;
      setAttr(bottleKindBtn, 'aria-pressed', String(selectedKind === 'bottle'));
      setAttr(chimeKindBtn, 'aria-pressed', String(selectedKind === 'chime'));
      if (bottleGrid) bottleGrid.hidden = selectedKind !== 'bottle';
      if (chimeGrid) chimeGrid.hidden = selectedKind !== 'chime';
      if (bottleKindSub) {
        setText(bottleKindSub, `${counts.bottle}/${counts.maxBottle} · river / stream`);
      }
      if (chimeKindSub) {
        setText(chimeKindSub, `${counts.chime}/${counts.maxChime} · dry overlook`);
      }
      if (selectedKind === 'bottle') {
        setText(previewEl, `Bottle note: ${formatUiCairnPhrase(phrase)}`);
        setText(submitBtn, 'Drop River Bottle');
      } else {
        setText(previewEl, `Chime tuning: ${formatUiChimeLabel(chimeScale, chimeMaterial)}`);
        setText(submitBtn, 'Hang Wind Chime');
      }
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

    const syncInspector = (): void => {
      if (!inspectorEl || !inspectorKindEl || !inspectorTitleEl || !inspectorMetaEl) return;
      if (!selectedId) {
        inspectorEl.hidden = true;
        syncPanelVisibility();
        return;
      }
      const item = artifacts.find((a) => a.id === selectedId);
      if (!item) {
        selectedId = null;
        inspectorEl.hidden = true;
        syncPanelVisibility();
        return;
      }
      inspectorEl.hidden = false;
      const distLabel = Number.isFinite(item.distanceM) ? formatLength(item.distanceM) : '—';
      const patinaLabel = formatPatinaState(item.patina);
      if (item.kind === 'bottle') {
        const stateText = item.bottleState === 'beached' ? 'Beached bottle' : 'Drifting bottle';
        setText(inspectorKindEl, stateText);
        setText(inspectorTitleEl, item.label);
        const travel = formatBottleTravel(item.traveledM ?? 0);
        const origin = item.originLabel ? ` · from ${item.originLabel}` : '';
        setText(inspectorMetaEl, `${distLabel} · ${travel}${origin} · ${patinaLabel}`);
      } else {
        const isAudible = Boolean(item.audible) || item.id === audibleChimeId;
        const cue = isAudible
          ? muted
            ? ' · Audible range (audio muted)'
            : ' · Singing on wind'
          : '';
        setText(inspectorKindEl, 'Wind Chime');
        setText(inspectorTitleEl, item.label);
        setText(inspectorMetaEl, `${distLabel} · ${patinaLabel}${cue}`);
      }
      syncPanelVisibility();
    };

    const openComposer = (initialKind?: UiArtifactKind): void => {
      if (!active || !dialogEl || destroyed) return;
      if (doc.querySelector('dialog[open]')) return;
      el.hidden = false;
      if (initialKind) selectedKind = initialKind;
      returnFocusTo = deepActiveElement(doc) ?? openBtn;
      api.releaseGameInput?.();
      api.exitPointerLock?.();
      if (statusEl) {
        delete statusEl.dataset.kind;
        setText(statusEl, '');
      }
      syncComposer();
      if (typeof dialogEl.showModal === 'function') {
        if (!dialogEl.open) {
          try {
            dialogEl.showModal();
            // Only claim modality when the browser actually made the dialog modal.
            dialogEl.setAttribute('aria-modal', 'true');
          } catch {
            // Detached or already non-modally open: fall back to the `open` attribute.
            dialogEl.removeAttribute('aria-modal');
            dialogEl.setAttribute('open', '');
          }
        }
      } else {
        dialogEl.removeAttribute('aria-modal');
        dialogEl.setAttribute('open', '');
      }
      (selectedKind === 'bottle' ? bottleKindBtn : chimeKindBtn)?.focus();
    };

    const closeComposer = (): void => {
      if (!dialogEl) return;
      if (!dialogEl.open && !dialogEl.hasAttribute('open')) {
        dialogEl.removeAttribute('aria-modal');
        returnFocusTo = null;
        syncPanelVisibility();
        return;
      }
      dialogEl.removeAttribute('aria-modal');
      if (dialogEl.open && typeof dialogEl.close === 'function') {
        try {
          dialogEl.close();
        } catch {
          dialogEl.removeAttribute('open');
        }
      } else {
        dialogEl.removeAttribute('open');
      }
      const back = returnFocusTo;
      returnFocusTo = null;
      if (!destroyed && back?.isConnected && typeof back.focus === 'function') back.focus();
      syncPanelVisibility();
    };

    const projectMarkers = (): void => {
      if (!mountedDom || !active || !win) return;
      const w = win.innerWidth || doc.documentElement.clientWidth || 1;
      const hPx = win.innerHeight || doc.documentElement.clientHeight || 1;
      const radiusM = state.ring.radiusM;
      const circM = ringCircumferenceM(radiusM, state.ring.circumferenceM);
      const pose = readPose();
      const count = Math.min(slots.length, artifacts.length);
      // Pass 1 (write-only): project artifacts and update DOM text/visibility/attrs before
      // measuring geometry so dirty markers incur at most one batched reflow and measure after
      // label/distance updates (#1182).
      let anySizeDirty = false;
      for (let i = 0; i < slots.length; i++) {
        const slot = slots[i];
        if (!slot) continue;
        if (i >= count || !pose) {
          if (!slot.button.hidden) slot.button.hidden = true;
          slot.visibleThisFrame = false;
          slot.sizeDirty = false;
          continue;
        }
        const item = artifacts[i];
        if (!item) {
          slot.visibleThisFrame = false;
          slot.sizeDirty = false;
          continue;
        }
        slot.artifactId = item.id;
        projectRingPosInto(
          pose,
          item.pos,
          radiusM,
          circM,
          w,
          hPx,
          projScratch,
          DEFAULT_MARKER_MARGIN_PX,
        );
        const wasHidden = slot.button.hidden;
        if (wasHidden) {
          slot.button.hidden = false;
          slot.halfW = 0;
          slot.halfH = 0;
        }
        slot.visibleThisFrame = true;
        slot.projX = projScratch.x;
        slot.projY = projScratch.y;
        slot.projDeg = projScratch.arrowDeg;
        slot.projOff = projScratch.offScreen;

        let sizeDirty = Boolean(wasHidden) || slot.halfW === 0;
        if (slot.lastKind !== item.kind) {
          slot.lastKind = item.kind;
          slot.button.dataset.kind = item.kind;
        }
        const audibleStr = String(Boolean(item.audible) || item.id === audibleChimeId);
        if (slot.lastAudible !== audibleStr) {
          slot.lastAudible = audibleStr;
          slot.button.dataset.audible = audibleStr;
        }
        if (slot.lastLabel !== item.label) {
          slot.lastLabel = item.label;
          setText(slot.label, item.label);
          sizeDirty = true;
        }
        const dText = Number.isFinite(projScratch.distanceM)
          ? formatLength(projScratch.distanceM)
          : '';
        if (slot.lastDist !== dText) {
          slot.lastDist = dText;
          setText(slot.dist, dText);
          sizeDirty = true;
        }
        const opacity = String(artifactMarkerOpacityForPatina(item.patina, item.kind));
        if (slot.lastOpacity !== opacity) {
          slot.lastOpacity = opacity;
          slot.button.style.opacity = opacity;
        }
        if (slot.lastOff !== projScratch.offScreen) {
          slot.lastOff = projScratch.offScreen;
          slot.button.dataset.offscreen = String(projScratch.offScreen);
          if (projScratch.offScreen) {
            slot.arrow.removeAttribute('hidden');
            slot.icon.setAttribute('hidden', '');
          } else {
            slot.arrow.setAttribute('hidden', '');
            slot.icon.removeAttribute('hidden');
          }
          sizeDirty = true;
        }
        slot.sizeDirty = sizeDirty;
        if (sizeDirty) anySizeDirty = true;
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

      // Pass 3 (write-only): apply screen transforms without reading layout.
      for (let i = 0; i < count; i++) {
        const slot = slots[i];
        if (!slot?.visibleThisFrame) continue;
        if (!Number.isFinite(slot.projX) || !Number.isFinite(slot.projY)) {
          slot.button.hidden = true;
          continue;
        }
        const tx = Math.round(slot.projX - slot.halfW);
        const ty = Math.round(slot.projY - slot.halfH);
        if (tx !== slot.lastX || ty !== slot.lastY) {
          slot.lastX = tx;
          slot.lastY = ty;
          slot.button.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
        }
        if (slot.projOff) {
          const deg = Number.isFinite(slot.projDeg) ? Math.round(slot.projDeg) : 0;
          if (deg !== slot.lastDeg) {
            slot.lastDeg = deg;
            slot.arrow.style.transform = `rotate(${deg}deg)`;
          }
        }
      }
    };

    const frame = (): void => {
      rafId = 0;
      if (destroyed || !active || artifacts.length === 0) return;
      projectMarkers();
      if (!destroyed && active && win && artifacts.length > 0 && activeReadView()) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const syncLoop = (): void => {
      if (destroyed || !active || artifacts.length === 0 || !activeReadView()) {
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

      markersLayer = h('div', {
        class: 'aw-artifact-markers-layer',
        role: 'region',
        'aria-label': 'Nearby river bottles and wind chimes',
      });
      for (let i = 0; i < MAX_VISIBLE_ARTIFACT_MARKERS; i++) {
        const icon = makeArtifactIconSvg(doc);
        const arrow = makeArrowSvg(doc);
        arrow.setAttribute('hidden', '');
        const label = h('span', { class: 'aw-artifact-marker-label' });
        const dist = h('span', { class: 'aw-artifact-marker-dist' });
        const button = h(
          'button',
          {
            type: 'button',
            class: 'aw-artifact-marker',
            hidden: true,
            'data-offscreen': 'false',
          },
          icon,
          arrow,
          label,
          dist,
        );
        const slotIndex = i;
        button.addEventListener('click', () => {
          if (destroyed) return;
          const slot = slots[slotIndex];
          if (!slot?.artifactId) return;
          selectedId = selectedId === slot.artifactId ? null : slot.artifactId;
          syncInspector();
        });
        markersLayer.append(button);
        slots.push({
          button,
          icon,
          arrow,
          label,
          dist,
          artifactId: '',
          lastX: Number.NaN,
          lastY: Number.NaN,
          lastDeg: Number.NaN,
          lastOff: false,
          lastLabel: '',
          lastDist: '',
          lastKind: '',
          lastAudible: '',
          lastOpacity: '',
          halfW: 0,
          halfH: 0,
          projX: 0,
          projY: 0,
          projDeg: 0,
          projOff: false,
          sizeDirty: false,
          visibleThisFrame: false,
        });
      }

      badgeEl = h('span', { class: 'aw-artifact-badge' }, '0');
      openBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-artifact-open-btn',
          'aria-keyshortcuts': 'y',
          title: 'Drop a river bottle or hang a wind chime (Y)',
        },
        h('span', {}, 'Artifacts'),
        badgeEl,
        h('kbd', { class: 'aw-artifact-kbd', 'aria-hidden': 'true' }, 'Y'),
      );
      openBtn.addEventListener('click', () => {
        if (!destroyed) openComposer();
      });

      barEl = h('div', { class: 'aw-artifact-bar' }, openBtn);

      arrivalTextEl = h('span', { class: 'aw-artifact-arrival-text' });
      const dismissArrivalBtn = h(
        'button',
        { type: 'button', 'aria-label': 'Dismiss shared artifact preview' },
        'Dismiss',
      );
      dismissArrivalBtn.addEventListener('click', () => {
        dispatchAction({ type: 'dismiss-arrival' });
      });
      arrivalEl = h(
        'div',
        { class: 'aw-artifact-arrival', role: 'status', hidden: true },
        arrivalTextEl,
        dismissArrivalBtn,
      );

      inspectorKindEl = h('span', { class: 'aw-artifact-inspector-kind' });
      const closeInspectorBtn = h(
        'button',
        { type: 'button', 'aria-label': 'Close artifact card' },
        'Close',
      );
      closeInspectorBtn.addEventListener('click', () => {
        if (destroyed) return;
        selectedId = null;
        syncInspector();
        openBtn?.focus();
      });
      inspectorTitleEl = h('p', { class: 'aw-artifact-inspector-title' });
      inspectorMetaEl = h('p', { class: 'aw-artifact-inspector-meta' });

      const trackBtn = h('button', { type: 'button' }, 'Track as Waypoint');
      trackBtn.addEventListener('click', () => {
        if (destroyed || !selectedId) return;
        dispatchAction({ type: 'track-waypoint', id: selectedId });
      });
      const copyBtn = h('button', { type: 'button' }, 'Copy Permalink');
      copyBtn.addEventListener('click', () => {
        if (destroyed || !selectedId) return;
        dispatchAction({ type: 'copy-permalink', id: selectedId });
      });
      const removeBtn = h('button', { type: 'button' }, 'Remove');
      removeBtn.addEventListener('click', () => {
        if (destroyed || !selectedId) return;
        const id = selectedId;
        selectedId = null;
        syncInspector();
        dispatchAction({ type: 'remove', id });
      });

      inspectorEl = h(
        'section',
        { class: 'aw-artifact-inspector', hidden: true, 'aria-label': 'Artifact details' },
        h('div', { class: 'aw-artifact-inspector-head' }, inspectorKindEl, closeInspectorBtn),
        inspectorTitleEl,
        inspectorMetaEl,
        h('div', { class: 'aw-artifact-inspector-actions' }, trackBtn, copyBtn, removeBtn),
      );

      const titleId = uid('artifact-dialog-title');
      const dialogCloseBtn = h(
        'button',
        { type: 'button', class: 'aw-artifact-cancel', 'aria-label': 'Close dialog' },
        'Close',
      );
      dialogCloseBtn.addEventListener('click', () => {
        if (!destroyed) closeComposer();
      });

      bottleKindSub = h('span', { class: 'aw-artifact-kind-sub' });
      bottleKindBtn = h(
        'button',
        { type: 'button', class: 'aw-artifact-kind-btn', 'aria-pressed': 'true' },
        h('strong', {}, 'Drop River Bottle'),
        bottleKindSub,
      );
      bottleKindBtn.addEventListener('click', () => {
        if (destroyed) return;
        selectedKind = 'bottle';
        syncComposer();
      });

      chimeKindSub = h('span', { class: 'aw-artifact-kind-sub' });
      chimeKindBtn = h(
        'button',
        { type: 'button', class: 'aw-artifact-kind-btn', 'aria-pressed': 'false' },
        h('strong', {}, 'Hang Wind Chime'),
        chimeKindSub,
      );
      chimeKindBtn.addEventListener('click', () => {
        if (destroyed) return;
        selectedKind = 'chime';
        syncComposer();
      });

      const PHRASE_LABELS: Readonly<Record<string, string>> = {
        here: 'Here',
        spinward: 'Spinward',
        antispinward: 'Anti-spinward',
        port: 'Port rimward',
        starboard: 'Starboard rimward',
        up: 'Higher up',
        down: 'Lower down',
        water: 'Fresh water',
        shelter: 'Shelter',
        passage: 'Clear passage',
        overlook: 'Overlook',
        hatch: 'Buried hatch',
        ruin: 'Builder ruin',
        hazard: 'Steep hazard',
        camp: 'Rest spot',
        cascade: 'Cascade',
        near: 'Nearby',
        '40m': '40 m',
        '200m': '200 m',
        '1km': '1 km',
        far: 'Far ahead',
        relay: 'Relay',
        compass: 'Compass',
        arch: 'Arch',
        wave: 'Wave',
        ridge: 'Ridge',
        star: 'Star',
        gate: 'Gate',
        eye: 'Eye',
      };

      const makePhraseSelect = <K extends keyof UiCairnPhrase>(
        key: K,
        labelText: string,
        options: ReadonlyArray<UiCairnPhrase[K]>,
      ): { wrap: HTMLDivElement; select: HTMLSelectElement } => {
        const id = uid(`artifact-${key}`);
        const select = h('select', { id });
        for (const opt of options) {
          select.append(h('option', { value: opt }, PHRASE_LABELS[opt] ?? opt));
        }
        select.value = phrase[key];
        select.addEventListener('change', () => {
          if (destroyed) return;
          const candidate = { ...phrase, [key]: select.value as UiCairnPhrase[K] };
          if (!isValidUiCairnPhrase(candidate)) return;
          phrase = candidate;
          syncComposer();
        });
        return {
          wrap: h(
            'div',
            { class: 'aw-artifact-field' },
            h('label', { for: id }, labelText),
            select,
          ),
          select,
        };
      };

      const dField = makePhraseSelect('direction', 'Direction', UI_CAIRN_DIRECTIONS);
      const sField = makePhraseSelect('subject', 'Subject', UI_CAIRN_SUBJECTS);
      const rField = makePhraseSelect('distance', 'Distance', UI_CAIRN_DISTANCES);
      const gField = makePhraseSelect('glyph', 'Glyph', UI_CAIRN_GLYPHS);
      dirSelect = dField.select;
      subjSelect = sField.select;
      distSelect = rField.select;
      glyphSelect = gField.select;
      bottleGrid = h(
        'div',
        { class: 'aw-artifact-grid' },
        dField.wrap,
        sField.wrap,
        rField.wrap,
        gField.wrap,
      );

      const scaleId = uid('artifact-chime-scale');
      scaleSelect = h('select', { id: scaleId });
      for (const s of UI_CHIME_SCALES) scaleSelect.append(h('option', { value: s.id }, s.label));
      scaleSelect.value = chimeScale;
      scaleSelect.addEventListener('change', () => {
        if (destroyed) return;
        const next = scaleSelect?.value;
        if (!isValidUiChimeScale(next)) return;
        chimeScale = next;
        syncComposer();
      });

      const matId = uid('artifact-chime-material');
      materialSelect = h('select', { id: matId });
      for (const m of UI_CHIME_MATERIALS) {
        materialSelect.append(h('option', { value: m.id }, m.label));
      }
      materialSelect.value = chimeMaterial;
      materialSelect.addEventListener('change', () => {
        if (destroyed) return;
        const next = materialSelect?.value;
        if (!isValidUiChimeMaterial(next)) return;
        chimeMaterial = next;
        syncComposer();
      });

      chimeGrid = h(
        'div',
        { class: 'aw-artifact-grid', hidden: true },
        h(
          'div',
          { class: 'aw-artifact-field' },
          h('label', { for: scaleId }, 'Scale'),
          scaleSelect,
        ),
        h(
          'div',
          { class: 'aw-artifact-field' },
          h('label', { for: matId }, 'Material'),
          materialSelect,
        ),
      );

      previewEl = h('div', { class: 'aw-artifact-preview', role: 'status', 'aria-live': 'polite' });
      statusEl = h('div', { class: 'aw-artifact-status', role: 'status', 'aria-live': 'polite' });

      const cancelBtn = h('button', { type: 'button', class: 'aw-artifact-cancel' }, 'Cancel');
      cancelBtn.addEventListener('click', () => {
        if (!destroyed) closeComposer();
      });

      submitBtn = h('button', { type: 'submit', class: 'aw-artifact-submit' }, 'Drop River Bottle');

      const form = h(
        'form',
        { class: 'aw-artifact-form' },
        h('fieldset', { class: 'aw-artifact-kind-group' }, bottleKindBtn, chimeKindBtn),
        bottleGrid,
        chimeGrid,
        previewEl,
        statusEl,
        h('div', { class: 'aw-artifact-dialog-actions' }, cancelBtn, submitBtn),
      );
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (destroyed) return;
        if (selectedKind === 'bottle') {
          dispatchAction({ type: 'place-bottle', phrase: { ...phrase } });
        } else {
          dispatchAction({
            type: 'place-chime',
            scale: chimeScale,
            material: chimeMaterial,
          });
        }
      });

      dialogEl = h(
        'dialog',
        { class: 'aw-artifact-dialog', closedby: 'any', 'aria-labelledby': titleId },
        h(
          'div',
          { class: 'aw-artifact-dialog-head' },
          h('h2', { id: titleId, class: 'aw-artifact-dialog-title' }, 'Physical Artifacts'),
          dialogCloseBtn,
        ),
        form,
      ) as HTMLDialogElement;
      dialogEl.addEventListener('close', () => {
        dialogEl?.removeAttribute('aria-modal');
        returnFocusTo = null;
        syncPanelVisibility();
      });
      dialogEl.addEventListener('cancel', (e) => {
        e.preventDefault();
        if (!destroyed) closeComposer();
      });
      dialogEl.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (destroyed || e.isComposing || e.keyCode === 229) return;
        if (e.code === 'Escape') {
          e.preventDefault();
          closeComposer();
        }
      });

      frag.append(barEl, arrivalEl, inspectorEl, dialogEl);
      el.append(frag);
      const layerHost = el.closest('.aw-ui') ?? doc.body;
      layerHost.append(markersLayer);
      syncComposer();
    };

    const applyDetail = (detail: PhysicalArtifactsPanelDetail): void => {
      if (destroyed) return;
      if (!detail.active) {
        active = false;
        eventReadView = null;
        el.hidden = true;
        if (markersLayer) markersLayer.hidden = true;
        artifacts = [];
        selectedId = null;
        stopLoop();
        closeComposer();
        return;
      }
      active = true;
      if (detail.showTrigger !== undefined) {
        showTrigger = detail.showTrigger;
      }
      if (detail.readView !== undefined) {
        eventReadView = detail.readView;
      }
      ensureDom();
      if (markersLayer) markersLayer.hidden = false;

      if (detail.counts) counts = detail.counts;
      if (detail.artifacts) artifacts = detail.artifacts;
      if (detail.audibleChimeId !== undefined) audibleChimeId = detail.audibleChimeId;
      if (detail.muted !== undefined) muted = detail.muted;

      if (badgeEl) {
        setText(badgeEl, String(counts.bottle + counts.chime));
      }

      if (arrivalEl && arrivalTextEl) {
        const arr = detail.arrivalPreview;
        if (arr) {
          const prefix = arr.kind === 'bottle' ? 'Shared River Bottle:' : 'Shared Wind Chime:';
          setText(arrivalTextEl, `${prefix} ${arr.label}`);
          arrivalEl.hidden = false;
        } else {
          arrivalEl.hidden = true;
        }
      }

      if (detail.status && detail.status.nonce !== lastStatusNonce && statusEl) {
        lastStatusNonce = detail.status.nonce;
        statusEl.dataset.kind = detail.status.kind;
        setText(statusEl, detail.status.text);
        if (detail.status.kind === 'info') {
          toast(detail.status.text);
          if (dialogEl?.open) closeComposer();
        }
      }

      if (detail.openComposerNonce !== undefined && detail.openComposerNonce > lastOpenNonce) {
        lastOpenNonce = detail.openComposerNonce;
        openComposer();
      }

      if (dirSelect) dirSelect.value = phrase.direction;
      if (subjSelect) subjSelect.value = phrase.subject;
      if (distSelect) distSelect.value = phrase.distance;
      if (glyphSelect) glyphSelect.value = phrase.glyph;
      if (scaleSelect) scaleSelect.value = chimeScale;
      if (materialSelect) materialSelect.value = chimeMaterial;

      syncComposer();
      syncInspector();
      syncPanelVisibility();
      projectMarkers();
      syncLoop();
    };

    const onArtifactsEvent = (ev: Event): void => {
      if (destroyed || !ev || typeof ev !== 'object') return;
      const detail = normalizePhysicalArtifactsPanelDetail((ev as CustomEvent<unknown>).detail);
      if (!detail) return;
      applyDetail(detail);
    };

    try {
      doc.addEventListener(PHYSICAL_ARTIFACTS_EVENT, onArtifactsEvent);
    } catch {
      // Isolate minimal host documents without event listener support.
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(PHYSICAL_ARTIFACTS_READY_EVENT));
      }
    } catch {
      // Isolate throwing replay listeners on mount.
    }

    return {
      render() {
        if (destroyed || !active) return;
        projectMarkers();
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        active = false;
        eventReadView = null;
        stopLoop();
        try {
          doc.removeEventListener(PHYSICAL_ARTIFACTS_EVENT, onArtifactsEvent);
        } catch {
          // Ignore teardown errors on minimal host documents.
        }
        closeComposer();
        markersLayer?.remove();
        markersLayer = null;
        artifacts = [];
        selectedId = null;
        returnFocusTo = null;
        slots.length = 0;
        el.replaceChildren();
        el.hidden = true;
      },
    };
  },
};

export default panel;
