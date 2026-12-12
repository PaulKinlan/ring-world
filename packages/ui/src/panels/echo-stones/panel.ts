// Procedural Resonance Echo-Stones panel (`?flags=echo-stones`, task `audio-echo-stones`, #193):
// Completely dormant (hidden, zero DOM nodes, zero rAF) unless activated via
// `ECHO_STONES_EVENT`. When active, renders:
//   1. Up to 8 subtle projected nearby Echo-Stone markers on a fixed layer mounted directly on
//      `.aw-ui` (outside `.aw-panel`'s `backdrop-filter` containing block).
//   2. A compact proximity & synchronized Tier 1 transcript pill (`aria-live="polite"`) showing
//      directional chevron, distance, timbre/cadence, Play/Stop button (explicit press-to-play
//      default), and opt-in Auto-play nearby toggle.
//   3. A keyboard-accessible `<dialog>` Echo-Stone composer (`KeyN`) with closed 4-timbre ×
//      6-cadence selectors, Preview Tone button, closed Tier 1 phrase wheel (zero free text),
//      Place Echo-Stone, and Remove Nearest actions with Escape focus restore.
import { emptyViewState } from '@arcward/core';
import { progressiveDialogCss } from '../../dialog-motion.ts';
import { h, setAttr, setText, uid } from '../../dom.ts';
import { formatLength } from '../../format.ts';
import type { Panel } from '../../types.ts';
import { directionIndicator } from '../audio-captions/captions.ts';
import { type ProjectedMarker, projectRingPosInto } from '../waypoints/project.ts';
import {
  cadenceLabel,
  DEFAULT_UI_CAIRN_PHRASE,
  DEFAULT_UI_ECHO_CADENCE,
  DEFAULT_UI_ECHO_TIMBRE,
  directionLabel,
  distanceLabel,
  ECHO_STONES_ACTION_EVENT,
  ECHO_STONES_DATASET_KEY,
  ECHO_STONES_EVENT,
  ECHO_STONES_READY_EVENT,
  type EchoStonesActionDetail,
  type EchoStonesPanelDetail,
  type EchoStonesPlaybackState,
  formatEchoMotif,
  formatEchoPatinaState,
  formatUiCairnPhrase,
  glyphLabel,
  isValidUiCairnPhrase,
  isValidUiEchoCadence,
  isValidUiEchoTimbre,
  MAX_VISIBLE_ECHO_MARKERS,
  normalizeEchoStonesPanelDetail,
  subjectLabel,
  timbreLabel,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
  UI_ECHO_CADENCES,
  UI_ECHO_TIMBRES,
  type UiCairnDirection,
  type UiCairnDistance,
  type UiCairnGlyph,
  type UiCairnPhrase,
  type UiCairnSubject,
  type UiEchoCadence,
  type UiEchoPlaybackPolicy,
  type UiEchoStoneItem,
  type UiEchoTimbre,
} from './types.ts';

export const ECHO_STONES_CSS = `
.aw-panel.aw-p-echo-stones {
  width: auto;
  max-width: min(26em, calc(100dvw - 24px));
  padding: 0.48em 0.64em;
  display: flex;
  flex-direction: column;
  gap: 0.48em;
  background: var(--aw-bg, rgb(10 13 20 / var(--aw-bg-alpha, 0.78)));
}
.aw-panel.aw-p-echo-stones[hidden],
.aw-ui.aw-clean .aw-p-echo-stones,
html.aw-clean .aw-p-echo-stones,
body.aw-clean .aw-p-echo-stones,
body:has(.aw-ui.aw-clean) .aw-p-echo-stones,
.aw-clean .aw-p-echo-stones,
.aw-ui.aw-clean .aw-echo-markers-layer,
html.aw-clean .aw-echo-markers-layer,
body.aw-clean .aw-echo-markers-layer,
body:has(.aw-ui.aw-clean) .aw-echo-markers-layer,
.aw-clean .aw-echo-markers-layer {
  display: none;
}
.aw-echo-bar {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  flex-wrap: wrap;
}
.aw-echo-open-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.45em;
  min-height: max(28px, 2.1em);
  font-weight: 600;
}
.aw-echo-badge {
  font-size: 0.88em;
  color: var(--aw-accent);
  font-variant-numeric: tabular-nums;
}
.aw-echo-proximity {
  display: flex;
  flex-direction: column;
  gap: 0.42em;
  padding: 0.56em 0.68em;
  border-radius: var(--aw-radius);
  background: var(--aw-bg-strong, rgb(10 13 20 / 0.94));
  border: 1px solid var(--aw-control-line);
  color: var(--aw-text);
}
.aw-echo-proximity[hidden] { display: none; }
.aw-echo-proximity[data-playing="true"] {
  border-color: var(--aw-accent);
}
.aw-echo-prox-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  flex-wrap: wrap;
}
.aw-echo-dir {
  display: inline-flex;
  align-items: center;
  gap: 0.28em;
  font-size: 0.78em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--aw-accent);
}
.aw-echo-meta {
  font-size: 0.82em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
}
.aw-echo-transcript {
  margin: 0;
  font-size: 0.92em;
  font-weight: 600;
  line-height: 1.35;
  color: var(--aw-text);
}
.aw-echo-progress-track {
  height: 3px;
  border-radius: 999px;
  background: rgb(255 255 255 / 0.14);
  overflow: hidden;
}
.aw-echo-progress-track[hidden] { display: none; }
.aw-echo-progress-fill {
  height: 100%;
  width: 0%;
  background: var(--aw-accent);
  transition: width 120ms linear;
}
.aw-echo-prox-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.38em;
}
.aw-ui button.aw-echo-play-btn {
  min-height: 30px;
  padding: 0.24em 0.68em;
  font-size: 0.84em;
  font-weight: 650;
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  color: var(--aw-text);
}
.aw-ui button.aw-echo-policy-btn {
  min-height: 30px;
  padding: 0.24em 0.58em;
  font-size: 0.8em;
}
.aw-ui button.aw-echo-policy-btn[aria-pressed="true"] {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  font-weight: 650;
}
.aw-echo-markers-layer {
  position: fixed;
  inset: 0;
  pointer-events: none;
  user-select: none;
  overflow: hidden;
  z-index: 2;
}
.aw-echo-markers-layer[hidden] { display: none; }
.aw-ui button.aw-echo-marker {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.34em;
  max-width: 17em;
  min-height: 28px;
  padding: 0.22em 0.56em;
  border-radius: 999px;
  background: rgb(10 13 20 / 0.92);
  border: 1px solid rgb(162 214 255 / 0.7);
  color: var(--aw-text);
  font-size: 0.82em;
  line-height: 1.25;
  white-space: nowrap;
  cursor: pointer;
  box-shadow: 0 2px 10px rgb(0 0 0 / 0.52);
  will-change: transform;
}
.aw-ui button.aw-echo-marker[hidden] { display: none; }
.aw-ui button.aw-echo-marker[data-playing="true"] {
  border-color: var(--aw-accent);
  box-shadow: 0 0 12px rgb(255 200 114 / 0.4), 0 2px 10px rgb(0 0 0 / 0.52);
}
.aw-ui button.aw-echo-marker:focus-visible,
.aw-ui button.aw-echo-open-btn:focus-visible,
.aw-ui button.aw-echo-play-btn:focus-visible,
.aw-ui button.aw-echo-policy-btn:focus-visible,
.aw-ui button.aw-echo-chip:focus-visible,
.aw-ui button.aw-echo-submit:focus-visible,
.aw-ui button.aw-echo-secondary:focus-visible,
.aw-echo-field select:focus-visible {
  outline: 2px solid var(--aw-accent);
  outline-offset: 2px;
}
.aw-echo-marker-dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: #9dd4ff;
}
.aw-ui button.aw-echo-marker[data-playing="true"] .aw-echo-marker-dot {
  background: var(--aw-accent);
}
.aw-echo-marker-label {
  overflow: hidden;
  text-overflow: ellipsis;
  font-weight: 600;
  color: var(--aw-text);
}
.aw-echo-marker-dist {
  flex: 0 0 auto;
  font-size: 0.9em;
  color: var(--aw-dim);
  font-variant-numeric: tabular-nums;
}
.aw-echo-dialog {
  width: min(29em, calc(100dvw - 24px));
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
:where(body:has(.aw-oneill-pill:not([hidden])), body:has(.aw-first-light:not([hidden]))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 140px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 184px);
}
:where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 180px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 240px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 280px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) dialog.aw-echo-dialog {
  max-height: calc(100dvh - 328px);
}
.aw-echo-dialog::backdrop {
  background: rgb(5 8 14 / 0.62);
}
.aw-echo-dialog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.6em;
  margin-bottom: 0.7em;
}
.aw-echo-dialog-title {
  margin: 0;
  font-size: 1.04em;
  font-weight: 700;
  color: var(--aw-text);
}
.aw-echo-form {
  display: flex;
  flex-direction: column;
  gap: 0.72em;
}
.aw-echo-section {
  display: flex;
  flex-direction: column;
  gap: 0.35em;
  border: 0;
  margin: 0;
  padding: 0;
}
.aw-echo-section legend {
  font-size: 0.76em;
  font-weight: 650;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-dim);
  margin-bottom: 0.14em;
}
.aw-echo-chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 0.36em;
}
.aw-ui button.aw-echo-chip {
  min-height: 32px;
  padding: 0.28em 0.64em;
  font-size: 0.84em;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: var(--aw-control-bg);
  color: var(--aw-text);
  cursor: pointer;
}
.aw-ui button.aw-echo-chip[aria-pressed="true"] {
  border-color: var(--aw-accent);
  background: var(--aw-accent-bg);
  font-weight: 650;
}
.aw-echo-preview-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5em;
  flex-wrap: wrap;
}
.aw-echo-wheel {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.55em;
}
.aw-echo-field {
  display: flex;
  flex-direction: column;
  gap: 0.24em;
}
.aw-echo-field label {
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--aw-dim);
}
.aw-echo-field select {
  min-height: 36px;
  padding: 0.34em 0.52em;
  border-radius: var(--aw-control-radius);
  border: 1px solid var(--aw-control-line);
  background: #141a28;
  color: var(--aw-text);
  font: inherit;
}
.aw-echo-preview-out {
  padding: 0.56em 0.72em;
  border-radius: var(--aw-control-radius);
  background: #121826;
  border: 1px solid var(--aw-line);
  color: var(--aw-text);
  font-weight: 600;
}
.aw-echo-status {
  min-height: 1.3em;
  font-size: 0.86em;
  color: var(--aw-dim);
}
.aw-echo-status[data-kind="error"] {
  color: var(--aw-bad);
}
.aw-echo-status[data-kind="info"] {
  color: var(--aw-good);
}
.aw-echo-dialog-actions {
  display: flex;
  justify-content: space-between;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.5em;
  margin-top: 0.2em;
}
.aw-echo-dialog-actions-right {
  display: flex;
  gap: 0.5em;
}
.aw-ui button.aw-echo-submit {
  background: var(--aw-accent-bg);
  border-color: var(--aw-accent);
  color: var(--aw-text);
  font-weight: 650;
  min-height: 36px;
  padding: 0.36em 0.9em;
}
.aw-ui button.aw-echo-secondary {
  min-height: 36px;
  padding: 0.36em 0.8em;
}
${progressiveDialogCss('dialog.aw-echo-dialog', [
  { selector: '.aw-ui button.aw-echo-chip, button.aw-echo-chip', intrinsicHeightPx: 36 },
])}
@media (prefers-reduced-motion: reduce) {
  .aw-ui button.aw-echo-marker,
  dialog.aw-echo-dialog,
  .aw-echo-dialog,
  .aw-echo-dialog::backdrop,
  .aw-echo-progress-fill {
    transition: none;
    animation: none;
    scale: none;
  }
}
@media (forced-colors: active) {
  .aw-echo-proximity,
  .aw-echo-dialog,
  .aw-echo-preview-out {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-ui button.aw-echo-marker,
  button.aw-echo-marker,
  .aw-ui button.aw-echo-open-btn,
  button.aw-echo-open-btn,
  .aw-ui button.aw-echo-play-btn,
  button.aw-echo-play-btn,
  .aw-ui button.aw-echo-policy-btn,
  button.aw-echo-policy-btn,
  .aw-ui button.aw-echo-chip,
  button.aw-echo-chip,
  .aw-ui button.aw-echo-submit,
  button.aw-echo-submit,
  .aw-ui button.aw-echo-secondary,
  button.aw-echo-secondary {
    forced-color-adjust: auto;
    background: ButtonFace;
    color: ButtonText;
    border-color: ButtonText;
    box-shadow: none;
  }
  .aw-echo-marker-label,
  .aw-echo-marker-dist {
    color: inherit;
  }
  .aw-ui button.aw-echo-policy-btn[aria-pressed="true"],
  button.aw-echo-policy-btn[aria-pressed="true"],
  .aw-ui button.aw-echo-chip[aria-pressed="true"],
  button.aw-echo-chip[aria-pressed="true"] {
    forced-color-adjust: auto;
    background: Highlight;
    color: HighlightText;
    border-color: Highlight;
  }
  .aw-echo-field select {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border-color: FieldText;
  }
  .aw-echo-dir,
  .aw-echo-badge {
    color: Highlight;
  }
  .aw-echo-marker-dot,
  .aw-echo-progress-fill {
    background: Highlight;
    forced-color-adjust: none;
  }
  .aw-echo-progress-track {
    forced-color-adjust: none;
    background: Canvas;
    border: 1px solid CanvasText;
  }
  .aw-ui button.aw-echo-marker[data-playing="true"],
  .aw-echo-proximity[data-playing="true"] {
    border: 2px solid Highlight;
  }
  .aw-ui button.aw-echo-marker:focus-visible,
  .aw-ui button.aw-echo-open-btn:focus-visible,
  .aw-ui button.aw-echo-play-btn:focus-visible,
  .aw-ui button.aw-echo-policy-btn:focus-visible,
  .aw-ui button.aw-echo-chip:focus-visible,
  .aw-ui button.aw-echo-submit:focus-visible,
  .aw-ui button.aw-echo-secondary:focus-visible,
  button.aw-echo-marker:focus-visible,
  button.aw-echo-open-btn:focus-visible,
  button.aw-echo-play-btn:focus-visible,
  button.aw-echo-policy-btn:focus-visible,
  button.aw-echo-chip:focus-visible,
  button.aw-echo-submit:focus-visible,
  button.aw-echo-secondary:focus-visible,
  .aw-echo-field select:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;
const CSS = ECHO_STONES_CSS;

interface EchoMarkerSlot {
  button: HTMLButtonElement;
  label: HTMLSpanElement;
  dist: HTMLSpanElement;
  stoneId: string;
  lastX: number;
  lastY: number;
  lastLabel: string;
  lastDist: string;
  lastPlaying: string;
  halfW: number;
  halfH: number;
  projX: number;
  projY: number;
  sizeDirty: boolean;
  visibleThisFrame: boolean;
}

/** Focused element, descending into open shadow roots so focus restore targets the real control. */
function deepActiveElement(doc: Document): HTMLElement | null {
  let active: Element | null = doc.activeElement;
  for (let depth = 0; depth < 16 && active?.shadowRoot?.activeElement; depth++) {
    active = active.shadowRoot.activeElement;
  }
  return active instanceof HTMLElement ? active : null;
}

const panel: Panel = {
  id: 'echo-stones',
  area: 'bottom-left',
  order: 55,
  mount({ api, state, el }) {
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

    // Completely dormant until `?flags=echo-stones` activates via `ECHO_STONES_EVENT`.
    el.hidden = true;

    let active = false;
    let showTrigger = true;
    let mountedDom = false;
    let destroyed = false;
    let rafId = 0;
    let lastOpenNonce = 0;
    let lastStatusNonce = -1;

    let stones: readonly UiEchoStoneItem[] = [];
    let nearest: UiEchoStoneItem | null = null;
    let totalCount = 0;
    let maxCount = 24;
    let playbackPolicy: UiEchoPlaybackPolicy = 'manual';
    let playback: EchoStonesPlaybackState | null = null;
    let selectedTimbre: UiEchoTimbre = DEFAULT_UI_ECHO_TIMBRE;
    let selectedCadence: UiEchoCadence = DEFAULT_UI_ECHO_CADENCE;
    let phrase: UiCairnPhrase = { ...DEFAULT_UI_CAIRN_PHRASE };
    let returnFocusTo: HTMLElement | null = null;
    let bridgeReadView: ((out: ReturnType<typeof emptyViewState>) => boolean) | undefined;

    const readActiveView = (): boolean => {
      try {
        if (api.readViewSnapshot?.(viewScratch)) return true;
      } catch {
        // Fall through to bridge view reader if api snapshot throws.
      }
      try {
        if (bridgeReadView?.(viewScratch)) return true;
      } catch {
        // Isolate throwing bridge view reader.
      }
      return false;
    };

    const hasViewReader = (): boolean => Boolean(api.readViewSnapshot || bridgeReadView);

    const slots: EchoMarkerSlot[] = [];
    let markersLayer: HTMLDivElement | null = null;
    let barEl: HTMLDivElement | null = null;
    let openBtn: HTMLButtonElement | null = null;
    let badgeEl: HTMLSpanElement | null = null;
    let proxEl: HTMLElement | null = null;
    let proxDirEl: HTMLSpanElement | null = null;
    let proxMetaEl: HTMLSpanElement | null = null;
    let proxTranscriptEl: HTMLParagraphElement | null = null;
    let proxProgressTrack: HTMLDivElement | null = null;
    let proxProgressFill: HTMLDivElement | null = null;
    let proxPlayBtn: HTMLButtonElement | null = null;
    let proxPolicyBtn: HTMLButtonElement | null = null;
    let dialogEl: HTMLDialogElement | null = null;
    const timbreBtns = new Map<UiEchoTimbre, HTMLButtonElement>();
    const cadenceBtns = new Map<UiEchoCadence, HTMLButtonElement>();
    let dirSelect: HTMLSelectElement | null = null;
    let subjSelect: HTMLSelectElement | null = null;
    let distSelect: HTMLSelectElement | null = null;
    let glyphSelect: HTMLSelectElement | null = null;
    let previewOutEl: HTMLOutputElement | null = null;
    let statusEl: HTMLDivElement | null = null;
    let removeNearestBtn: HTMLButtonElement | null = null;

    const dispatchAction = (detail: EchoStonesActionDetail): void => {
      if (destroyed) return;
      try {
        if (typeof CustomEvent === 'function') {
          doc.dispatchEvent(
            new CustomEvent<EchoStonesActionDetail>(ECHO_STONES_ACTION_EVENT, { detail }),
          );
        }
      } catch {
        // Isolate throwing host listeners so echo-stone controls stay responsive.
      }
    };

    const updateComposerControls = (): void => {
      for (const [timbre, btn] of timbreBtns) {
        setAttr(btn, 'aria-pressed', String(timbre === selectedTimbre));
      }
      for (const [cadence, btn] of cadenceBtns) {
        setAttr(btn, 'aria-pressed', String(cadence === selectedCadence));
      }
      if (previewOutEl) {
        setText(
          previewOutEl,
          `${formatEchoMotif(selectedTimbre, selectedCadence)} — ${formatUiCairnPhrase(phrase)}`,
        );
      }
      if (removeNearestBtn) {
        removeNearestBtn.disabled = nearest === null;
        setText(
          removeNearestBtn,
          nearest && Number.isFinite(nearest.distanceM)
            ? `Remove Nearest (${formatLength(nearest.distanceM)})`
            : 'Remove Nearest',
        );
      }
      if (badgeEl) {
        setText(badgeEl, `${totalCount}/${maxCount}`);
      }
    };

    const hasVisibleUi = (): boolean =>
      Boolean(
        showTrigger ||
          dialogEl?.open ||
          dialogEl?.hasAttribute('open') ||
          (proxEl && !proxEl.hidden),
      );

    const syncPanelVisibility = (): void => {
      if (barEl) barEl.hidden = !showTrigger;
      if (openBtn) openBtn.hidden = !showTrigger;
      el.hidden = !active || !hasVisibleUi();
    };

    const renderProximityCard = (): void => {
      if (
        !proxEl ||
        !proxDirEl ||
        !proxMetaEl ||
        !proxTranscriptEl ||
        !proxProgressTrack ||
        !proxProgressFill ||
        !proxPlayBtn ||
        !proxPolicyBtn
      ) {
        return;
      }

      const isPlaying = Boolean(playback?.active);
      const target = nearest;

      if (!target && !isPlaying) {
        proxEl.hidden = true;
        setAttr(proxEl, 'data-playing', 'false');
        syncPanelVisibility();
        return;
      }

      proxEl.hidden = false;
      setAttr(proxEl, 'data-playing', String(isPlaying));
      syncPanelVisibility();

      const dir = isPlaying && playback ? playback.direction : (target?.direction ?? 'center');
      const ind = directionIndicator(dir);
      setText(proxDirEl, `${ind.chevron} ${ind.tag}`);
      setAttr(proxDirEl, 'aria-label', `Echo-Stone ${ind.aria}`);

      const motifTimbre =
        (isPlaying && playback?.timbre ? playback.timbre : target?.timbre) ??
        DEFAULT_UI_ECHO_TIMBRE;
      const motifCadence =
        (isPlaying && playback?.cadence ? playback.cadence : target?.cadence) ??
        DEFAULT_UI_ECHO_CADENCE;
      const distText =
        target && Number.isFinite(target.distanceM) ? formatLength(target.distanceM) : 'Nearby';
      const patinaState = formatEchoPatinaState(
        isPlaying && playback ? playback.patina : (target?.patina ?? 0),
      );
      setText(
        proxMetaEl,
        `${distText} · ${formatEchoMotif(motifTimbre, motifCadence)} · ${patinaState}`,
      );

      if (isPlaying && playback) {
        setText(proxTranscriptEl, playback.label);
        proxProgressTrack.hidden = false;
        const progress = Number.isFinite(playback.progress) ? playback.progress : 0;
        const pct = Math.round(Math.min(1, Math.max(0, progress)) * 100);
        proxProgressFill.style.width = `${pct}%`;
        setText(proxPlayBtn, 'Stop');
        setAttr(proxPlayBtn, 'aria-label', 'Stop Echo-Stone playback');
      } else {
        setText(proxTranscriptEl, 'Echo-Stone nearby — press Play to resonate');
        proxProgressTrack.hidden = true;
        proxProgressFill.style.width = '0%';
        setText(proxPlayBtn, 'Play Echo');
        setAttr(proxPlayBtn, 'aria-label', 'Play nearby Echo-Stone');
      }

      const autoOn = playbackPolicy === 'auto';
      setAttr(proxPolicyBtn, 'aria-pressed', String(autoOn));
      setText(proxPolicyBtn, autoOn ? 'Auto-play: On' : 'Auto-play: Off');
    };

    const openComposer = (): void => {
      if (destroyed || !dialogEl || dialogEl.open) return;
      el.hidden = false;
      returnFocusTo = deepActiveElement(doc) ?? openBtn;
      api.exitPointerLock?.();
      api.releaseGameInput?.();
      updateComposerControls();
      if (typeof dialogEl.showModal === 'function') {
        try {
          dialogEl.showModal();
          // Only claim modality when the browser actually made the dialog modal.
          dialogEl.setAttribute('aria-modal', 'true');
        } catch {
          // Detached or already non-modally open: fall back to the `open` attribute.
          dialogEl.removeAttribute('aria-modal');
          dialogEl.setAttribute('open', '');
        }
      } else {
        dialogEl.removeAttribute('aria-modal');
        dialogEl.setAttribute('open', '');
      }
      timbreBtns.get(selectedTimbre)?.focus();
    };

    const restoreFocus = (): void => {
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
      dialogEl.removeAttribute('aria-modal');
      if (dialogEl.open && typeof dialogEl.close === 'function') {
        try {
          dialogEl.close();
        } catch {
          dialogEl.removeAttribute('open');
          restoreFocus();
        }
      } else {
        dialogEl.removeAttribute('open');
        restoreFocus();
      }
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
        slot.stoneId = '';
      }
      if (markersLayer) markersLayer.hidden = true;
    };

    const projectMarkers = (): void => {
      const count = Math.min(stones.length, MAX_VISIBLE_ECHO_MARKERS);
      if (!active || count === 0 || !readActiveView()) {
        hideAllMarkers();
        return;
      }
      if (markersLayer) markersLayer.hidden = false;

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

      // Pass 1 (write-only): project every echo-stone and update visibility/text/attrs without
      // reading layout geometry so dirty markers incur at most one batched reflow (#1182).
      let anySizeDirty = false;
      for (let i = 0; i < count; i++) {
        const item = stones[i];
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
          projScratch.offScreen ||
          !Number.isFinite(projScratch.distanceM) ||
          !Number.isFinite(projScratch.x) ||
          !Number.isFinite(projScratch.y)
        ) {
          slot.button.hidden = true;
          slot.stoneId = '';
          slot.visibleThisFrame = false;
          slot.sizeDirty = false;
          continue;
        }
        const wasHidden = slot.button.hidden;
        slot.button.hidden = false;
        slot.visibleThisFrame = true;
        slot.projX = projScratch.x;
        slot.projY = projScratch.y;
        slot.stoneId = item.id;
        setAttr(slot.button, 'data-echo-id', item.id);
        const playingStr = String(Boolean(playback?.active && playback.stoneId === item.id));
        if (playingStr !== slot.lastPlaying) {
          slot.lastPlaying = playingStr;
          setAttr(slot.button, 'data-playing', playingStr);
        }
        const motif = formatEchoMotif(item.timbre, item.cadence);
        const distText = formatLength(projScratch.distanceM);
        let sizeDirty = Boolean(wasHidden) || slot.halfW === 0;
        if (motif !== slot.lastLabel) {
          slot.lastLabel = motif;
          setText(slot.label, motif);
          setAttr(slot.button, 'aria-label', `Play Echo-Stone (${motif}), ${distText}`);
          sizeDirty = true;
        }
        if (distText !== slot.lastDist) {
          slot.lastDist = distText;
          setText(slot.dist, distText);
          sizeDirty = true;
        }
        slot.sizeDirty = sizeDirty;
        if (sizeDirty) anySizeDirty = true;
      }

      for (let i = count; i < slots.length; i++) {
        const slot = slots[i];
        if (slot) {
          slot.button.hidden = true;
          slot.stoneId = '';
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
      if (destroyed || !active || stones.length === 0) return;
      projectMarkers();
      if (!destroyed && active && win && stones.length > 0 && hasViewReader()) {
        try {
          rafId = win.requestAnimationFrame(frame);
        } catch {
          rafId = 0;
        }
      }
    };

    const syncLoop = (): void => {
      if (destroyed || !active || stones.length === 0 || !hasViewReader()) {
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

      // 1. Projected nearby Echo-Stone markers mounted on `.aw-ui` outside `.aw-panel`
      // (`backdrop-filter: blur(14px)` creates a containing block for `position: fixed`).
      markersLayer = h('div', {
        class: 'aw-echo-markers-layer',
        role: 'region',
        'aria-label': 'Nearby resonance Echo-Stones',
        hidden: true,
      });
      for (let i = 0; i < MAX_VISIBLE_ECHO_MARKERS; i++) {
        const dot = h('span', { class: 'aw-echo-marker-dot', 'aria-hidden': 'true' });
        const label = h('span', { class: 'aw-echo-marker-label' });
        const dist = h('span', { class: 'aw-echo-marker-dist' });
        const button = h(
          'button',
          {
            type: 'button',
            class: 'aw-echo-marker',
            hidden: true,
            'data-playing': 'false',
          },
          dot,
          label,
          dist,
        );
        const slot: EchoMarkerSlot = {
          button,
          label,
          dist,
          stoneId: '',
          lastX: Number.NaN,
          lastY: Number.NaN,
          lastLabel: '',
          lastDist: '',
          lastPlaying: 'false',
          halfW: 0,
          halfH: 0,
          projX: 0,
          projY: 0,
          sizeDirty: false,
          visibleThisFrame: false,
        };
        button.addEventListener('click', () => {
          if (destroyed || !slot.stoneId) return;
          if (playback?.active && playback.stoneId === slot.stoneId) {
            dispatchAction({ type: 'stop' });
          } else {
            dispatchAction({ type: 'play', id: slot.stoneId });
          }
        });
        slots.push(slot);
        markersLayer.append(button);
      }
      const uiRoot = el.closest('.aw-ui') ?? doc.body;
      uiRoot.append(markersLayer);

      // 2. Compact corner trigger button (`KeyN`)
      badgeEl = h('span', { class: 'aw-echo-badge' }, `${totalCount}/${maxCount}`);
      openBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-echo-open-btn',
          'aria-keyshortcuts': 'N',
        },
        'Echo-Stone',
        badgeEl,
      );
      openBtn.addEventListener('click', () => {
        if (!destroyed) openComposer();
      });
      barEl = h('div', { class: 'aw-echo-bar' }, openBtn);
      frag.append(barEl);

      // 3. Proximity & synchronized Tier 1 transcript pill
      proxDirEl = h('span', { class: 'aw-echo-dir' });
      proxMetaEl = h('span', { class: 'aw-echo-meta' });
      proxTranscriptEl = h('p', {
        class: 'aw-echo-transcript',
        role: 'status',
        'aria-live': 'polite',
        'aria-atomic': 'true',
      });
      proxProgressFill = h('div', { class: 'aw-echo-progress-fill' });
      proxProgressTrack = h(
        'div',
        { class: 'aw-echo-progress-track', hidden: true, 'aria-hidden': 'true' },
        proxProgressFill,
      );
      proxPlayBtn = h(
        'button',
        { type: 'button', class: 'aw-echo-play-btn', 'data-action': 'toggle-play' },
        'Play Echo',
      );
      proxPlayBtn.addEventListener('click', () => {
        if (destroyed) return;
        if (playback?.active) {
          dispatchAction({ type: 'stop' });
        } else if (nearest) {
          dispatchAction({ type: 'play', id: nearest.id });
        }
      });
      proxPolicyBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-echo-policy-btn',
          'data-action': 'toggle-policy',
          'aria-pressed': 'false',
        },
        'Auto-play: Off',
      );
      proxPolicyBtn.addEventListener('click', () => {
        if (destroyed) return;
        const next: UiEchoPlaybackPolicy = playbackPolicy === 'auto' ? 'manual' : 'auto';
        playbackPolicy = next;
        renderProximityCard();
        dispatchAction({ type: 'setPolicy', policy: next });
      });

      proxEl = h(
        'section',
        {
          class: 'aw-echo-proximity',
          hidden: true,
          'data-playing': 'false',
          'aria-label': 'Nearby Echo-Stone resonance',
        },
        h('div', { class: 'aw-echo-prox-head' }, proxDirEl, proxMetaEl),
        proxTranscriptEl,
        proxProgressTrack,
        h('div', { class: 'aw-echo-prox-actions' }, proxPlayBtn, proxPolicyBtn),
      );
      frag.append(proxEl);

      // 4. Accessible `<dialog>` Echo-Stone Composer (`KeyN`)
      const titleId = uid('echo-dialog-title');
      const closeXBtn = h(
        'button',
        { type: 'button', class: 'aw-echo-secondary', 'aria-label': 'Close Echo-Stone composer' },
        'Close',
      );
      closeXBtn.addEventListener('click', () => {
        if (!destroyed) closeComposer();
      });

      const timbreGrid = h('div', { class: 'aw-echo-chip-grid' });
      for (const timbre of UI_ECHO_TIMBRES) {
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-echo-chip',
            'data-timbre': timbre,
            'aria-pressed': String(timbre === selectedTimbre),
          },
          timbreLabel(timbre),
        );
        btn.addEventListener('click', () => {
          if (destroyed) return;
          selectedTimbre = timbre;
          updateComposerControls();
        });
        timbreBtns.set(timbre, btn);
        timbreGrid.append(btn);
      }

      const cadenceGrid = h('div', { class: 'aw-echo-chip-grid' });
      for (const cadence of UI_ECHO_CADENCES) {
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-echo-chip',
            'data-cadence': cadence,
            'aria-pressed': String(cadence === selectedCadence),
          },
          cadenceLabel(cadence),
        );
        btn.addEventListener('click', () => {
          if (destroyed) return;
          selectedCadence = cadence;
          updateComposerControls();
        });
        cadenceBtns.set(cadence, btn);
        cadenceGrid.append(btn);
      }

      const previewToneBtn = h(
        'button',
        { type: 'button', class: 'aw-echo-secondary', 'data-action': 'preview-tone' },
        'Preview Tone',
      );
      previewToneBtn.addEventListener('click', () => {
        if (destroyed) return;
        dispatchAction({
          type: 'preview',
          timbre: selectedTimbre,
          cadence: selectedCadence,
        });
      });

      const dirId = uid('echo-dir');
      const subjId = uid('echo-subj');
      const distId = uid('echo-dist');
      const glyphId = uid('echo-glyph');

      dirSelect = h(
        'select',
        { id: dirId, name: 'direction' },
        ...UI_CAIRN_DIRECTIONS.map((d) =>
          h('option', { value: d, selected: d === phrase.direction }, directionLabel(d)),
        ),
      );
      subjSelect = h(
        'select',
        { id: subjId, name: 'subject' },
        ...UI_CAIRN_SUBJECTS.map((s) =>
          h('option', { value: s, selected: s === phrase.subject }, subjectLabel(s)),
        ),
      );
      distSelect = h(
        'select',
        { id: distId, name: 'distance' },
        ...UI_CAIRN_DISTANCES.map((d) =>
          h('option', { value: d, selected: d === phrase.distance }, distanceLabel(d)),
        ),
      );
      glyphSelect = h(
        'select',
        { id: glyphId, name: 'glyph' },
        ...UI_CAIRN_GLYPHS.map((g) =>
          h('option', { value: g, selected: g === phrase.glyph }, glyphLabel(g)),
        ),
      );

      const syncPhraseFromSelects = (): void => {
        if (destroyed) return;
        const candidate: UiCairnPhrase = {
          direction: (dirSelect?.value ?? DEFAULT_UI_CAIRN_PHRASE.direction) as UiCairnDirection,
          subject: (subjSelect?.value ?? DEFAULT_UI_CAIRN_PHRASE.subject) as UiCairnSubject,
          distance: (distSelect?.value ?? DEFAULT_UI_CAIRN_PHRASE.distance) as UiCairnDistance,
          glyph: (glyphSelect?.value ?? DEFAULT_UI_CAIRN_PHRASE.glyph) as UiCairnGlyph,
        };
        if (isValidUiCairnPhrase(candidate)) {
          phrase = candidate;
          updateComposerControls();
        }
      };

      dirSelect.addEventListener('change', syncPhraseFromSelects);
      subjSelect.addEventListener('change', syncPhraseFromSelects);
      distSelect.addEventListener('change', syncPhraseFromSelects);
      glyphSelect.addEventListener('change', syncPhraseFromSelects);

      previewOutEl = h('output', { class: 'aw-echo-preview-out', 'aria-live': 'polite' });
      statusEl = h('div', {
        class: 'aw-echo-status',
        role: 'status',
        'aria-live': 'polite',
      });

      removeNearestBtn = h(
        'button',
        {
          type: 'button',
          class: 'aw-echo-secondary',
          'data-action': 'remove-nearest',
          disabled: true,
        },
        'Remove Nearest',
      );
      removeNearestBtn.addEventListener('click', () => {
        if (destroyed || !nearest) return;
        dispatchAction({ type: 'remove', id: nearest.id });
      });

      const cancelBtn = h(
        'button',
        { type: 'button', class: 'aw-echo-secondary', 'data-action': 'cancel' },
        'Cancel',
      );
      cancelBtn.addEventListener('click', () => {
        if (!destroyed) closeComposer();
      });

      const submitBtn = h(
        'button',
        { type: 'submit', class: 'aw-echo-submit', 'data-action': 'place' },
        'Place Echo-Stone',
      );

      const form = h(
        'form',
        { class: 'aw-echo-form' },
        h(
          'fieldset',
          { class: 'aw-echo-section' },
          h('legend', {}, 'Resonator Timbre'),
          timbreGrid,
        ),
        h(
          'fieldset',
          { class: 'aw-echo-section' },
          h('legend', {}, 'Harmonic Cadence'),
          cadenceGrid,
          h('div', { class: 'aw-echo-preview-row' }, previewToneBtn),
        ),
        h(
          'fieldset',
          { class: 'aw-echo-section' },
          h('legend', {}, 'Tier 1 Phrase Caption'),
          h(
            'div',
            { class: 'aw-echo-wheel' },
            h(
              'div',
              { class: 'aw-echo-field' },
              h('label', { for: dirId }, 'Direction'),
              dirSelect,
            ),
            h(
              'div',
              { class: 'aw-echo-field' },
              h('label', { for: subjId }, 'Subject'),
              subjSelect,
            ),
            h(
              'div',
              { class: 'aw-echo-field' },
              h('label', { for: distId }, 'Distance'),
              distSelect,
            ),
            h(
              'div',
              { class: 'aw-echo-field' },
              h('label', { for: glyphId }, 'Glyph'),
              glyphSelect,
            ),
          ),
        ),
        previewOutEl,
        statusEl,
        h(
          'div',
          { class: 'aw-echo-dialog-actions' },
          removeNearestBtn,
          h('div', { class: 'aw-echo-dialog-actions-right' }, cancelBtn, submitBtn),
        ),
      );

      form.addEventListener('submit', (e) => {
        e.preventDefault();
        if (destroyed) return;
        syncPhraseFromSelects();
        if (
          !isValidUiEchoTimbre(selectedTimbre) ||
          !isValidUiEchoCadence(selectedCadence) ||
          !isValidUiCairnPhrase(phrase)
        ) {
          return;
        }
        dispatchAction({
          type: 'place',
          timbre: selectedTimbre,
          cadence: selectedCadence,
          phrase: { ...phrase },
        });
      });

      dialogEl = h(
        'dialog',
        {
          class: 'aw-echo-dialog',
          closedby: 'any',
          'aria-labelledby': titleId,
        },
        h(
          'div',
          { class: 'aw-echo-dialog-head' },
          h('h2', { id: titleId, class: 'aw-echo-dialog-title' }, 'Resonance Echo-Stone'),
          closeXBtn,
        ),
        form,
      );
      dialogEl.addEventListener('close', () => {
        dialogEl?.removeAttribute('aria-modal');
        restoreFocus();
      });

      frag.append(dialogEl);
      el.append(frag);
      updateComposerControls();
      renderProximityCard();
    };

    const onEchoStonesEvent = (evt: Event): void => {
      if (destroyed || !evt || typeof evt !== 'object') return;
      applySnapshot(normalizeEchoStonesPanelDetail((evt as CustomEvent<unknown>).detail));
    };

    /** Applies a detail that has already been through `normalizeEchoStonesPanelDetail`. */
    const applySnapshot = (detail: EchoStonesPanelDetail | null): void => {
      if (destroyed) return;
      if (!detail?.active) {
        active = false;
        stones = [];
        nearest = null;
        playback = null;
        stopLoop();
        if (mountedDom) {
          hideAllMarkers();
          renderProximityCard();
          closeComposer();
        }
        el.hidden = true;
        return;
      }

      active = true;
      if (detail.showTrigger !== undefined) {
        showTrigger = detail.showTrigger;
      }
      ensureDom();
      syncPanelVisibility();

      if (detail.stones !== undefined) stones = detail.stones;
      if (detail.nearest !== undefined) nearest = detail.nearest;
      if (detail.totalCount !== undefined && Number.isFinite(detail.totalCount)) {
        totalCount = Math.max(0, Math.floor(detail.totalCount));
      }
      if (detail.maxCount !== undefined && Number.isFinite(detail.maxCount)) {
        maxCount = Math.max(1, Math.floor(detail.maxCount));
      }
      if (detail.playbackPolicy === 'manual' || detail.playbackPolicy === 'auto') {
        playbackPolicy = detail.playbackPolicy;
      }
      if (detail.playback !== undefined) playback = detail.playback;
      if (detail.readView !== undefined) bridgeReadView = detail.readView;

      if (detail.statusMessage && statusEl) {
        const nonce = detail.statusMessage.nonce ?? -1;
        if (nonce === -1 || nonce !== lastStatusNonce) {
          lastStatusNonce = nonce;
          setAttr(statusEl, 'data-kind', detail.statusMessage.kind);
          setText(statusEl, detail.statusMessage.text);
        }
      } else if (detail.statusMessage === null && statusEl) {
        setAttr(statusEl, 'data-kind', '');
        setText(statusEl, '');
      }

      updateComposerControls();
      renderProximityCard();
      projectMarkers();
      syncLoop();

      if (detail.openComposerNonce !== undefined && detail.openComposerNonce > lastOpenNonce) {
        lastOpenNonce = detail.openComposerNonce;
        openComposer();
      }
    };

    try {
      doc.addEventListener(ECHO_STONES_EVENT, onEchoStonesEvent);
    } catch {
      // Isolate minimal host documents without event listener support.
    }

    // `#959` async startup safety: if `?flags=echo-stones` already marked the document active
    // before `mountUi` ran, activate immediately; always dispatch `ECHO_STONES_READY_EVENT`
    // so the controller replays its latest snapshot.
    if (doc.documentElement?.dataset?.[ECHO_STONES_DATASET_KEY] === '1') {
      active = true;
      ensureDom();
      syncPanelVisibility();
    }
    try {
      if (typeof CustomEvent === 'function') {
        doc.dispatchEvent(new CustomEvent(ECHO_STONES_READY_EVENT));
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
        stopLoop();
        try {
          doc.removeEventListener(ECHO_STONES_EVENT, onEchoStonesEvent);
        } catch {
          // Ignore teardown errors on minimal host documents.
        }
        closeComposer();
        returnFocusTo = null;
        markersLayer?.remove();
        markersLayer = null;
        el.replaceChildren();
        el.hidden = true;
        stones = [];
        nearest = null;
        playback = null;
        bridgeReadView = undefined;
      },
    };
  },
};

export default panel;
