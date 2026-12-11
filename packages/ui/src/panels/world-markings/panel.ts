// Stamp & Stencil Kit panel (`?flags=world-markings`, task `world-markings`, #172):
// Completely dormant (hidden, zero DOM nodes, zero rAF) unless activated via
// `WORLD_MARKINGS_EVENT`. When active, provides:
//   1. A compact corner trigger button (`Stamp Kit`, `KeyX`) with live ring marking count.
//   2. A keyboard-accessible `<dialog>` palette modal with the closed 16-motif Stamp & Stencil
//      Kit (8 Explorer Marks + 8 Builders' Script Glyphs), 6 mineral pigments (with visible labels,
//      finish tags, and full `aria-label` descriptions — never relying on color alone), size
//      slider (`0.2..1.5 m`), rotation presets (`-45° / 0° / +45°`), and Stamp Surface / Erase
//      Nearest actions. Zero free-text inputs (MP2), WCAG 2.2 AA contrast (`>= 4.5:1`),
//      `prefers-reduced-motion`, and zero `@arcward/sim` / `@arcward/render` imports.
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText, uid } from '../../dom.ts';
import type { Panel } from '../../types.ts';
import {
  clampUiMarkingRadiusM,
  formatUiMarkingSummary,
  normalizeUiMarkingRollDeg,
  normalizeWorldMarkingsDetail,
  UI_MARKING_DEFAULT_RADIUS_M,
  UI_MARKING_MAX_RADIUS_M,
  UI_MARKING_MIN_RADIUS_M,
  UI_MARKING_PIGMENTS,
  UI_MARKING_ROLL_PRESETS,
  UI_MARKING_STAMPS,
  type UiMarkingPigmentId,
  type UiMarkingRollDeg,
  type UiMarkingStampId,
  WORLD_MARKINGS_ACTION_EVENT,
  WORLD_MARKINGS_EVENT,
  type WorldMarkingsActionDetail,
  type WorldMarkingsCounts,
} from './types.ts';

const SVG_NS = 'http://www.w3.org/2000/svg';

export const WORLD_MARKINGS_CSS = `
.aw-panel.aw-p-world-markings {
  width: auto;
  max-width: min(24em, calc(100dvw - 24px));
  padding: 0.44em 0.62em;
  display: flex;
  flex-direction: column;
  gap: 0.4em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
}
.aw-panel.aw-p-world-markings[hidden],
.aw-clean .aw-panel.aw-p-world-markings,
html.aw-clean .aw-panel.aw-p-world-markings,
body.aw-clean .aw-panel.aw-p-world-markings,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-world-markings,
.aw-ui.aw-clean .aw-panel.aw-p-world-markings {
  display: none;
}
.aw-markings-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
}
.aw-markings-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: max(28px, 2.1em);
  font-weight: 600;
}
.aw-markings-key {
  display: inline-block;
  padding: 0.06em 0.36em;
  font: 600 0.82em/1.2 inherit;
  color: var(--aw-dim);
  background: rgb(255 255 255 / 0.1);
  border: 1px solid var(--aw-control-line);
  border-radius: 4px;
}
.aw-markings-badge {
  display: inline-block;
  min-width: 3ch;
  text-align: end;
  font-size: 0.88em;
  color: var(--aw-accent);
  font-variant-numeric: tabular-nums;
}
.aw-markings-dialog {
  pointer-events: auto;
  width: min(36em, calc(100dvw - 24px));
  max-height: calc(100dvh - 32px);
  overflow-y: auto;
  padding: 1em 1.15em;
  border-radius: var(--aw-radius);
  border: 1px solid var(--aw-control-line);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  color: var(--aw-text);
  box-shadow: 0 18px 48px rgb(0 0 0 / 0.68);
}
/* #3053 / #3088 HUD-yield clearance so open dialog respects active top pills & bottom captions/toast. */
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-markings-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-markings-dialog::backdrop {
  background: rgb(5 8 14 / 0.62);
}
.aw-markings-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  margin-bottom: 0.72em;
}
.aw-markings-title {
  margin: 0;
  font-size: 1.05em;
  font-weight: 700;
  color: var(--aw-text);
}
.aw-markings-counts {
  font-size: 0.82em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
  margin-inline-start: auto;
  margin-inline-end: 0.45em;
}
.aw-markings-body {
  display: flex;
  flex-direction: column;
  gap: 0.78em;
}
.aw-markings-fieldset {
  border: 0;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.36em;
}
.aw-markings-legend {
  padding: 0;
  font-size: 0.78em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-markings-stamp-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 0.38em;
}
.aw-ui button.aw-markings-stamp-btn,
.aw-markings-stamp-btn {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 0.24em;
  min-height: 54px;
  padding: 0.38em 0.32em;
  text-align: center;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: #141a28;
  color: var(--aw-text);
  font-size: 0.82em;
  line-height: 1.18;
}
.aw-ui button.aw-markings-stamp-btn:hover:not(:disabled),
.aw-markings-stamp-btn:hover:not(:disabled) {
  background: #1c2538;
  border-color: rgb(255 255 255 / 0.42);
}
.aw-ui button.aw-markings-stamp-btn[aria-pressed="true"],
.aw-markings-stamp-btn[aria-pressed="true"] {
  border-color: var(--aw-accent);
  background: #2b261d;
  color: #ffffff;
  font-weight: 650;
}
.aw-markings-stamp-svg {
  width: 22px;
  height: 22px;
  flex: 0 0 auto;
  color: currentColor;
}
.aw-markings-pigment-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.38em;
}
.aw-ui button.aw-markings-pigment-btn,
.aw-markings-pigment-btn {
  display: flex;
  align-items: center;
  gap: 0.44em;
  min-height: 40px;
  padding: 0.34em 0.54em;
  text-align: left;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: #141a28;
  color: var(--aw-text);
}
.aw-ui button.aw-markings-pigment-btn:hover:not(:disabled),
.aw-markings-pigment-btn:hover:not(:disabled) {
  background: #1c2538;
  border-color: rgb(255 255 255 / 0.42);
}
.aw-ui button.aw-markings-pigment-btn[aria-pressed="true"],
.aw-markings-pigment-btn[aria-pressed="true"] {
  border-color: var(--aw-accent);
  background: #2b261d;
  color: #ffffff;
}
.aw-markings-swatch {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  flex: 0 0 auto;
  border: 2px solid rgb(255 255 255 / 0.72);
}
.aw-markings-swatch[data-emissive="true"] {
  box-shadow: 0 0 8px rgb(103 232 184 / 0.75);
}
.aw-markings-pigment-copy {
  display: flex;
  flex-direction: column;
  min-width: 0;
  line-height: 1.18;
}
.aw-markings-pigment-name {
  font-size: 0.84em;
  font-weight: 600;
  color: inherit;
}
.aw-markings-pigment-finish {
  font-size: 0.74em;
  color: var(--aw-dim);
}
.aw-markings-controls {
  display: grid;
  grid-template-columns: minmax(0, 1.35fr) minmax(0, 1fr);
  gap: 0.65em;
  align-items: end;
}
.aw-markings-control-col {
  display: flex;
  flex-direction: column;
  gap: 0.28em;
}
.aw-markings-size-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.4em;
}
.aw-markings-size-head label {
  font-size: 0.78em;
  font-weight: 700;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-markings-size-val {
  font-size: 0.84em;
  font-weight: 600;
  color: var(--aw-text);
  font-variant-numeric: tabular-nums;
}
.aw-markings-roll-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 0.34em;
}
.aw-ui button.aw-markings-roll-btn,
.aw-markings-roll-btn {
  min-height: 32px;
  padding: 0.24em 0.4em;
  font-size: 0.84em;
  background: #141a28;
  color: var(--aw-text);
}
.aw-ui button.aw-markings-roll-btn:hover:not(:disabled),
.aw-markings-roll-btn:hover:not(:disabled) {
  background: #1c2538;
  border-color: rgb(255 255 255 / 0.42);
}
.aw-ui button.aw-markings-roll-btn[aria-pressed="true"],
.aw-markings-roll-btn[aria-pressed="true"] {
  border-color: var(--aw-accent);
  background: #2b261d;
  color: #ffffff;
}
.aw-markings-summary {
  display: block;
  padding: 0.52em 0.7em;
  border-radius: var(--aw-control-radius);
  background: #121826;
  border: 1px solid var(--aw-line);
  color: var(--aw-text);
  font-size: 0.86em;
  font-weight: 600;
}
.aw-markings-status {
  min-height: 1.35em;
  font-size: 0.84em;
  color: var(--aw-dim);
}
.aw-markings-status[data-kind="error"] {
  color: var(--aw-bad);
}
.aw-markings-status[data-kind="info"] {
  color: var(--aw-good);
}
.aw-markings-actions {
  display: flex;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 0.48em;
}
.aw-ui button.aw-markings-btn-primary,
.aw-markings-btn-primary {
  background: #362a16;
  border-color: var(--aw-accent);
  color: #ffffff;
  font-weight: 650;
  min-height: 36px;
  padding: 0.36em 0.92em;
}
.aw-ui button.aw-markings-btn-primary:hover:not(:disabled),
.aw-markings-btn-primary:hover:not(:disabled) {
  background: #47371d;
  border-color: var(--aw-accent);
}
.aw-ui button.aw-markings-btn-secondary,
.aw-markings-btn-secondary {
  min-height: 36px;
  padding: 0.36em 0.8em;
  background: #141a28;
  color: var(--aw-text);
}
.aw-ui button.aw-markings-btn-secondary:hover:not(:disabled),
.aw-markings-btn-secondary:hover:not(:disabled) {
  background: #1c2538;
  border-color: rgb(255 255 255 / 0.42);
}
.aw-ui button.aw-markings-btn-secondary:disabled,
.aw-markings-btn-secondary:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}
.aw-ui button.aw-markings-open-btn:focus-visible,
.aw-markings-open-btn:focus-visible,
.aw-ui button.aw-markings-stamp-btn:focus-visible,
.aw-markings-stamp-btn:focus-visible,
.aw-ui button.aw-markings-pigment-btn:focus-visible,
.aw-markings-pigment-btn:focus-visible,
.aw-ui button.aw-markings-roll-btn:focus-visible,
.aw-markings-roll-btn:focus-visible,
.aw-ui button.aw-markings-btn-primary:focus-visible,
.aw-markings-btn-primary:focus-visible,
.aw-ui button.aw-markings-btn-secondary:focus-visible,
.aw-markings-btn-secondary:focus-visible {
  outline: 2px solid var(--aw-accent, #93e5ff);
  outline-offset: 2px;
}
@media (max-width: 560px) {
  .aw-markings-stamp-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .aw-markings-pigment-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .aw-markings-controls {
    grid-template-columns: 1fr;
  }
}
${progressiveDialogCss('dialog.aw-markings-dialog', [
  {
    selector: '.aw-ui button.aw-markings-stamp-btn, button.aw-markings-stamp-btn',
    intrinsicHeightPx: 60,
  },
])}
@media (prefers-reduced-motion: reduce) {
  dialog.aw-markings-dialog,
  .aw-markings-dialog,
  .aw-ui button.aw-markings-stamp-btn,
  .aw-ui button.aw-markings-pigment-btn,
  .aw-ui button.aw-markings-roll-btn,
  .aw-markings-stamp-btn,
  .aw-markings-pigment-btn,
  .aw-markings-roll-btn {
    transition: none;
    animation: none;
    translate: none;
  }
}
@media (forced-colors: active) {
  .aw-markings-dialog,
  .aw-markings-summary {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ui button.aw-markings-open-btn,
  .aw-markings-open-btn,
  .aw-ui button.aw-markings-stamp-btn,
  .aw-markings-stamp-btn,
  .aw-ui button.aw-markings-stamp-btn:hover:not(:disabled),
  .aw-markings-stamp-btn:hover:not(:disabled),
  .aw-ui button.aw-markings-pigment-btn,
  .aw-markings-pigment-btn,
  .aw-ui button.aw-markings-pigment-btn:hover:not(:disabled),
  .aw-markings-pigment-btn:hover:not(:disabled),
  .aw-ui button.aw-markings-roll-btn,
  .aw-markings-roll-btn,
  .aw-ui button.aw-markings-roll-btn:hover:not(:disabled),
  .aw-markings-roll-btn:hover:not(:disabled),
  .aw-ui button.aw-markings-btn-primary,
  .aw-markings-btn-primary,
  .aw-ui button.aw-markings-btn-primary:hover:not(:disabled),
  .aw-markings-btn-primary:hover:not(:disabled),
  .aw-ui button.aw-markings-btn-secondary,
  .aw-markings-btn-secondary,
  .aw-ui button.aw-markings-btn-secondary:hover:not(:disabled),
  .aw-markings-btn-secondary:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    box-shadow: none;
  }
  .aw-markings-pigment-finish {
    color: inherit;
  }
  .aw-ui button.aw-markings-stamp-btn[aria-pressed="true"],
  .aw-markings-stamp-btn[aria-pressed="true"],
  .aw-ui button.aw-markings-stamp-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-markings-stamp-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-markings-pigment-btn[aria-pressed="true"],
  .aw-markings-pigment-btn[aria-pressed="true"],
  .aw-ui button.aw-markings-pigment-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-markings-pigment-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-ui button.aw-markings-roll-btn[aria-pressed="true"],
  .aw-markings-roll-btn[aria-pressed="true"],
  .aw-ui button.aw-markings-roll-btn[aria-pressed="true"]:hover:not(:disabled),
  .aw-markings-roll-btn[aria-pressed="true"]:hover:not(:disabled) {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-ui button.aw-markings-btn-secondary:disabled,
  .aw-markings-btn-secondary:disabled {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-ui button.aw-markings-open-btn:focus-visible,
  .aw-markings-open-btn:focus-visible,
  .aw-ui button.aw-markings-stamp-btn:focus-visible,
  .aw-markings-stamp-btn:focus-visible,
  .aw-ui button.aw-markings-pigment-btn:focus-visible,
  .aw-markings-pigment-btn:focus-visible,
  .aw-ui button.aw-markings-roll-btn:focus-visible,
  .aw-markings-roll-btn:focus-visible,
  .aw-ui button.aw-markings-btn-primary:focus-visible,
  .aw-markings-btn-primary:focus-visible,
  .aw-ui button.aw-markings-btn-secondary:focus-visible,
  .aw-markings-btn-secondary:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
  .aw-markings-badge {
    color: Highlight;
  }
}
`;
const CSS = WORLD_MARKINGS_CSS;

const STAMP_SVG_PATHS: Readonly<Record<UiMarkingStampId, string>> = {
  handprint:
    'M7 13V6.5a1 1 0 0 1 2 0V11m0-5.5a1 1 0 0 1 2 0V11m0-6a1 1 0 0 1 2 0V11m0-4.5a1 1 0 0 1 2 0V13.5c0 3.2-2.2 5.5-5 5.5-2.6 0-4.8-1.9-5-4.5l-.4-3.3a1 1 0 0 1 1.9-.4L7 13',
  arrow: 'M4 12h15m-5-5 5 5-5 5',
  'water-tally': 'M4 9c2-2 4-2 6 0s4 2 6 0 2-1 4 0M4 15c2-2 4-2 6 0s4 2 6 0 2-1 4 0',
  'camp-tally': 'M4 18 12 6l8 12H4Zm8-5v5',
  'danger-tally': 'M12 4 21 19H3L12 4Zm0 6v4m0 2.5v.5',
  'arch-motif': 'M3 18a9 9 0 0 1 18 0M6.5 18a5.5 5.5 0 0 1 11 0',
  'eclipse-motif': 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14Zm0 2.5a4.5 4.5 0 0 1 0 9',
  'flora-silhouette': 'M12 20V5m0 10-5-3m5-1 5-3m-5 0-4-3m4-1 4-2',
  'glyph-water': 'M5 6h14M7 11c2.5-2 7.5 2 10 0M6 17h12',
  'glyph-station': 'M5 5h14v14H5V5Zm4 4h6v6H9V9Z',
  'glyph-passage': 'M6 19V9a6 6 0 0 1 12 0v10M9 19v-7h6v7',
  'glyph-plates': 'M4 7h6v4H4V7Zm10 0h6v4h-6V7ZM9 13h6v4H9v-4Z',
  'glyph-foundation': 'M4 17h16M6 13h12M8 9h8M12 5v12',
  'glyph-shelter': 'M4 12 12 5l8 7M6 11v8h12v-8M10 19v-4h4v4',
  'glyph-danger': 'M12 3 21 12l-9 9-9-9 9-9Zm-3 9h6',
  'glyph-star': 'M12 3v18M3 12h18M6.5 6.5l11 11M17.5 6.5l-11 11',
};

function makeStampSvg(doc: Document, id: UiMarkingStampId): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'aw-markings-stamp-svg');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', STAMP_SVG_PATHS[id]);
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  svg.append(path);
  return svg;
}

const DEFAULT_COUNTS: WorldMarkingsCounts = {
  ringCount: 0,
  maxRing: 256,
  cellCount: 0,
  maxCell: 32,
  nearbyCount: 0,
};

function isFocusableElement(value: unknown): value is HTMLElement {
  return (
    value !== null &&
    typeof value === 'object' &&
    typeof (value as HTMLElement).focus === 'function'
  );
}

const panel: Panel = {
  id: 'world-markings',
  area: 'top-right',
  order: 7,
  mount({ api, el, toast }) {
    const doc = el.ownerDocument ?? document;

    // Completely dormant (hidden, zero DOM built) until `?flags=world-markings` activates it.
    el.hidden = true;

    let active = false;
    let mountedDom = false;
    let destroyed = false;
    let lastToggleNonce = 0;
    let lastOpenNonce = 0;
    let lastStatusNonce = -1;

    let selectedStamp: UiMarkingStampId = 'handprint';
    let selectedPigment: UiMarkingPigmentId = 'ochre';
    let radiusM = UI_MARKING_DEFAULT_RADIUS_M;
    let rollDeg: UiMarkingRollDeg = 0;
    let counts: WorldMarkingsCounts = DEFAULT_COUNTS;
    let canEraseNearest = false;
    let nearestLabel: string | null = null;
    let returnFocusTo: HTMLElement | null = null;

    let openBtn: HTMLButtonElement | null = null;
    let badgeEl: HTMLSpanElement | null = null;
    let dialogEl: HTMLDialogElement | null = null;
    let countsEl: HTMLSpanElement | null = null;
    let sizeSlider: HTMLInputElement | null = null;
    let sizeValEl: HTMLOutputElement | null = null;
    let summaryEl: HTMLOutputElement | null = null;
    let statusEl: HTMLDivElement | null = null;
    let eraseBtn: HTMLButtonElement | null = null;
    const stampBtns = new Map<UiMarkingStampId, HTMLButtonElement>();
    const pigmentBtns = new Map<UiMarkingPigmentId, HTMLButtonElement>();
    const rollBtns = new Map<UiMarkingRollDeg, HTMLButtonElement>();

    const dispatchAction = (detail: WorldMarkingsActionDetail): void => {
      if (destroyed) return;
      try {
        doc.dispatchEvent(
          new CustomEvent<WorldMarkingsActionDetail>(WORLD_MARKINGS_ACTION_EVENT, { detail }),
        );
      } catch {
        // Isolate action listener errors from stamp kit controls.
      }
    };

    const syncSelectionUi = (): void => {
      for (const [id, btn] of stampBtns) {
        setAttr(btn, 'aria-pressed', String(id === selectedStamp));
      }
      for (const [id, btn] of pigmentBtns) {
        setAttr(btn, 'aria-pressed', String(id === selectedPigment));
      }
      for (const [deg, btn] of rollBtns) {
        setAttr(btn, 'aria-pressed', String(deg === rollDeg));
      }
      if (sizeSlider) {
        const val = radiusM.toFixed(2);
        if (sizeSlider.value !== val) sizeSlider.value = val;
        setAttr(sizeSlider, 'aria-valuetext', `${val} metres`);
      }
      if (sizeValEl) {
        setText(sizeValEl, `${radiusM.toFixed(2)} m`);
      }
      if (summaryEl) {
        setText(
          summaryEl,
          formatUiMarkingSummary(selectedStamp, selectedPigment, radiusM, rollDeg),
        );
      }
    };

    const syncCountsUi = (): void => {
      if (badgeEl) {
        setText(badgeEl, String(counts.ringCount));
      }
      if (countsEl) {
        setText(
          countsEl,
          `Cell ${counts.cellCount}/${counts.maxCell} · Ring ${counts.ringCount}/${counts.maxRing}`,
        );
      }
      if (eraseBtn) {
        eraseBtn.disabled = !canEraseNearest;
        setAttr(
          eraseBtn,
          'aria-label',
          canEraseNearest && nearestLabel
            ? `Erase nearest marking: ${nearestLabel}`
            : 'Erase nearest marking within reach',
        );
      }
    };

    const openDialog = (): void => {
      if (destroyed || !dialogEl || dialogEl.open) return;
      const activeEl = doc.activeElement;
      returnFocusTo = isFocusableElement(activeEl) ? activeEl : openBtn;
      try {
        api.exitPointerLock?.();
      } catch {
        // Ignore pointer lock exit failures when opening modal.
      }
      try {
        api.releaseGameInput?.();
      } catch {
        // Ignore input release failures when opening modal.
      }
      syncSelectionUi();
      syncCountsUi();
      if (typeof dialogEl.showModal === 'function') {
        try {
          dialogEl.showModal();
        } catch {
          dialogEl.setAttribute('open', '');
        }
      } else {
        dialogEl.setAttribute('open', '');
      }
      const focusTarget =
        stampBtns.get(selectedStamp) ?? dialogEl.querySelector<HTMLElement>('button');
      if (typeof focusTarget?.focus === 'function') {
        focusTarget.focus();
      }
    };

    let closingDialog = false;
    const finishClosedDialog = (): void => {
      if (!destroyed && returnFocusTo?.isConnected && typeof returnFocusTo.focus === 'function') {
        returnFocusTo.focus();
      }
      returnFocusTo = null;
    };

    const closeDialog = (): void => {
      if (!dialogEl) return;
      closingDialog = true;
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
        closingDialog = false;
      }
      finishClosedDialog();
    };

    const ensureDom = (): void => {
      if (mountedDom) return;
      mountedDom = true;

      const frag = doc.createDocumentFragment();
      frag.append(h('style', {}, CSS));

      // 1. Compact corner trigger pill
      const keyBadge = h('kbd', { class: 'aw-markings-key', 'aria-hidden': 'true' }, 'X');
      badgeEl = h('span', { class: 'aw-markings-badge' }, '0');
      openBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-markings-open-btn',
          'aria-keyshortcuts': 'x',
          'aria-label': 'Open Stamp and Stencil Kit (X)',
        },
        'Stamp Kit',
        keyBadge,
        badgeEl,
      );
      openBtn.addEventListener('click', () => {
        if (!destroyed) openDialog();
      });
      frag.append(h('div', { class: 'aw-markings-bar' }, openBtn));

      // 2. Accessible Stamp & Stencil Kit <dialog>
      const titleId = uid('markings-title');
      const titleEl = h('h2', { id: titleId, class: 'aw-markings-title' }, 'Stamp & Stencil Kit');
      countsEl = h('span', { class: 'aw-markings-counts' });
      const headCloseBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-markings-btn-secondary',
          'aria-label': 'Close Stamp and Stencil Kit',
        },
        'Close',
      );
      headCloseBtn.addEventListener('click', () => {
        if (!destroyed) closeDialog();
      });

      const explorerGrid = h('div', { class: 'aw-markings-stamp-grid' });
      const glyphGrid = h('div', { class: 'aw-markings-stamp-grid' });
      for (const stamp of UI_MARKING_STAMPS) {
        const icon = makeStampSvg(doc, stamp.id);
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-markings-stamp-btn',
            'data-stamp-id': stamp.id,
            'aria-pressed': String(stamp.id === selectedStamp),
            'aria-label': `${stamp.label} — ${stamp.description}`,
          },
          icon,
          h('span', {}, stamp.label),
        );
        btn.addEventListener('click', () => {
          if (destroyed) return;
          selectedStamp = stamp.id;
          syncSelectionUi();
        });
        stampBtns.set(stamp.id, btn);
        if (stamp.group === 'explorer') explorerGrid.append(btn);
        else glyphGrid.append(btn);
      }

      const explorerFieldset = h(
        'fieldset',
        { class: 'aw-markings-fieldset' },
        h('legend', { class: 'aw-markings-legend' }, 'Explorer Marks'),
        explorerGrid,
      );
      const glyphFieldset = h(
        'fieldset',
        { class: 'aw-markings-fieldset' },
        h('legend', { class: 'aw-markings-legend' }, "Builders' Script Glyphs"),
        glyphGrid,
      );

      const pigmentGrid = h('div', { class: 'aw-markings-pigment-grid' });
      for (const pig of UI_MARKING_PIGMENTS) {
        const swatch = h('span', {
          class: 'aw-markings-swatch',
          'aria-hidden': 'true',
          'data-emissive': String(pig.emissive),
        });
        swatch.style.backgroundColor = pig.swatchHex;
        const copy = h(
          'span',
          { class: 'aw-markings-pigment-copy' },
          h('span', { class: 'aw-markings-pigment-name' }, pig.label),
          h('span', { class: 'aw-markings-pigment-finish' }, pig.finishLabel),
        );
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-markings-pigment-btn',
            'data-pigment-id': pig.id,
            'aria-pressed': String(pig.id === selectedPigment),
            'aria-label': pig.description,
          },
          swatch,
          copy,
        );
        btn.addEventListener('click', () => {
          if (destroyed) return;
          selectedPigment = pig.id;
          syncSelectionUi();
        });
        pigmentBtns.set(pig.id, btn);
        pigmentGrid.append(btn);
      }
      const pigmentFieldset = h(
        'fieldset',
        { class: 'aw-markings-fieldset' },
        h('legend', { class: 'aw-markings-legend' }, 'Mineral Pigments'),
        pigmentGrid,
      );

      // Size slider (0.2..1.5 m)
      const sizeId = uid('markings-size');
      sizeValEl = h(
        'output',
        { class: 'aw-markings-size-val', for: sizeId },
        `${radiusM.toFixed(2)} m`,
      );
      sizeSlider = h('input', {
        id: sizeId,
        type: 'range',
        min: String(UI_MARKING_MIN_RADIUS_M),
        max: String(UI_MARKING_MAX_RADIUS_M),
        step: '0.05',
        value: radiusM.toFixed(2),
        'aria-label': 'Stamp radius in metres',
        'aria-valuetext': `${radiusM.toFixed(2)} metres`,
      });
      sizeSlider.addEventListener('input', () => {
        if (destroyed || !sizeSlider) return;
        radiusM = clampUiMarkingRadiusM(Number(sizeSlider.value));
        syncSelectionUi();
      });

      const sizeCol = h(
        'div',
        { class: 'aw-markings-control-col' },
        h(
          'div',
          { class: 'aw-markings-size-head' },
          h('label', { for: sizeId }, 'Size'),
          sizeValEl,
        ),
        sizeSlider,
      );

      // Rotation buttons (-45° / 0° / +45°)
      const rollRow = h('div', {
        class: 'aw-markings-roll-row',
        role: 'group',
        'aria-label': 'Stamp rotation angle',
      });
      for (const deg of UI_MARKING_ROLL_PRESETS) {
        const text = deg > 0 ? `+${deg}°` : `${deg}°`;
        const aria =
          deg < 0
            ? 'Rotate stamp minus 45 degrees'
            : deg > 0
              ? 'Rotate stamp plus 45 degrees'
              : 'No stamp rotation (0 degrees)';
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-markings-roll-btn',
            'data-roll': String(deg),
            'aria-pressed': String(deg === rollDeg),
            'aria-label': aria,
          },
          text,
        );
        btn.addEventListener('click', () => {
          if (destroyed) return;
          rollDeg = normalizeUiMarkingRollDeg(deg);
          syncSelectionUi();
        });
        rollBtns.set(deg, btn);
        rollRow.append(btn);
      }
      const rollCol = h(
        'div',
        { class: 'aw-markings-control-col' },
        h('span', { class: 'aw-markings-legend' }, 'Rotation'),
        rollRow,
      );

      summaryEl = h('output', { class: 'aw-markings-summary', 'aria-live': 'off' });
      statusEl = h('div', {
        class: 'aw-markings-status',
        role: 'status',
        'aria-live': 'polite',
      });

      eraseBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-markings-btn-secondary',
          'data-action': 'erase-nearest',
          disabled: true,
        },
        'Erase Nearest',
      );
      eraseBtn.addEventListener('click', () => {
        if (destroyed || !canEraseNearest) return;
        dispatchAction({ type: 'eraseNearest' });
      });

      const stampSubmitBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-markings-btn-primary',
          'data-action': 'stamp',
        },
        'Stamp Surface',
      );
      stampSubmitBtn.addEventListener('click', () => {
        if (destroyed) return;
        dispatchAction({
          type: 'stamp',
          stampId: selectedStamp,
          pigment: selectedPigment,
          radiusM,
          rollDeg,
        });
      });

      dialogEl = h(
        'dialog',
        {
          class: 'aw-markings-dialog',
          closedby: 'any',
          'aria-labelledby': titleId,
        },
        h('div', { class: 'aw-markings-head' }, titleEl, countsEl, headCloseBtn),
        h(
          'div',
          { class: 'aw-markings-body' },
          explorerFieldset,
          glyphFieldset,
          pigmentFieldset,
          h('div', { class: 'aw-markings-controls' }, sizeCol, rollCol),
          summaryEl,
          statusEl,
          h('div', { class: 'aw-markings-actions' }, eraseBtn, stampSubmitBtn),
        ),
      );
      dialogEl.addEventListener('cancel', (ev) => {
        ev.preventDefault();
        if (!destroyed) closeDialog();
      });
      dialogEl.addEventListener?.('close', () => {
        if (!closingDialog && !destroyed) finishClosedDialog();
      });
      // Handle Escape directly on `<dialog>` before `.aw-ui`'s `onOverlayKey` can swallow it.
      dialogEl.addEventListener('keydown', (ev) => {
        if (destroyed || ev.isComposing || ev.keyCode === 229) return;
        if (ev.code === 'Escape' && dialogEl?.open) {
          ev.preventDefault();
          ev.stopPropagation();
          closeDialog();
        }
      });

      // Mount `<dialog>` directly under `.aw-ui` (outside `.aw-panel`'s `backdrop-filter`
      // containing block, #988) while still inheriting `.aw-ui` CSS custom properties.
      const uiHost = el.closest('.aw-ui') ?? el;
      el.append(frag);
      uiHost.append(dialogEl);
      syncSelectionUi();
      syncCountsUi();
    };

    const onEvent = (evt: Event): void => {
      if (destroyed || !evt || typeof evt !== 'object') return;
      const detail = normalizeWorldMarkingsDetail((evt as CustomEvent<unknown>).detail);
      if (!detail) return;

      if (!detail.active) {
        active = false;
        closeDialog();
        el.hidden = true;
        return;
      }

      if (!active) {
        active = true;
        ensureDom();
        el.hidden = false;
      }

      if (detail.counts) {
        counts = detail.counts;
      }
      if (detail.canEraseNearest !== undefined) {
        canEraseNearest = detail.canEraseNearest;
      }
      if (detail.nearestLabel !== undefined) {
        nearestLabel = detail.nearestLabel;
      }
      syncCountsUi();

      if (detail.statusMessage !== undefined && statusEl) {
        if (detail.statusMessage === null) {
          setText(statusEl, '');
          statusEl.removeAttribute('data-kind');
        } else {
          setText(statusEl, detail.statusMessage.text);
          setAttr(statusEl, 'data-kind', detail.statusMessage.kind);
          const nonce = detail.statusMessage.nonce ?? -1;
          if (nonce !== lastStatusNonce) {
            lastStatusNonce = nonce;
            if (detail.statusMessage.kind === 'info') {
              try {
                toast(detail.statusMessage.text);
              } catch {
                // Isolate toast errors from status message sync.
              }
            }
          }
        }
      }

      if (detail.toggleDialogNonce !== undefined && detail.toggleDialogNonce !== lastToggleNonce) {
        lastToggleNonce = detail.toggleDialogNonce;
        if (dialogEl?.open) closeDialog();
        else openDialog();
      } else if (detail.openDialogNonce !== undefined && detail.openDialogNonce !== lastOpenNonce) {
        lastOpenNonce = detail.openDialogNonce;
        openDialog();
      }
    };

    try {
      doc.addEventListener(WORLD_MARKINGS_EVENT, onEvent);
    } catch {
      // Ignore host document listener attachment failures.
    }
    // Notify any already-booted `?flags=world-markings` controller to replay its current snapshot,
    // eliminating async startup races when `mountUi` completes after flag boot (#959).
    dispatchAction({ type: 'ready' });

    return {
      destroy() {
        if (destroyed) return;
        destroyed = true;
        active = false;
        mountedDom = false;
        lastToggleNonce = 0;
        lastOpenNonce = 0;
        lastStatusNonce = -1;
        try {
          doc.removeEventListener(WORLD_MARKINGS_EVENT, onEvent);
        } catch {
          // Ignore host document listener removal failures.
        }
        closeDialog();
        dialogEl?.remove();
        dialogEl = null;
        openBtn = null;
        badgeEl = null;
        countsEl = null;
        sizeSlider = null;
        sizeValEl = null;
        summaryEl = null;
        statusEl = null;
        eraseBtn = null;
        returnFocusTo = null;
        stampBtns.clear();
        pigmentBtns.clear();
        rollBtns.clear();
        el.hidden = true;
        el.textContent = '';
      },
    };
  },
};

export default panel;
