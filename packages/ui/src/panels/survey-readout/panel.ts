// Survey readout: shows the sector, surface material, distance, and (under
// `?flags=ui-atlas-and-waypoints`) snapped notable feature name, "New" badge, and Mark
// waypoint action (M / pad X) of the last survey pointer hit (design 20).
//
// Stays empty (hidden via `.aw-panel:empty { display: none }`) until a survey arrives or
// after the user clears it, so `mountUi` keeps calling `render` on future `survey` updates.
import {
  type AtlasEntry,
  emptyViewState,
  featureRefKey,
  type RingPos,
  type SurveyResult,
  type WorldAddress,
} from '@arcward/core';
import { collapsibleHeader, h, setText } from '../../dom.ts';
import type { Panel, UiApi, UiRing } from '../../types.ts';
import {
  isEditableTarget,
  isExploreEnabled,
  type SetWaypointInput,
  watchGamepadButton,
} from '../atlas/helpers.ts';
import { estimateSurveyHitPos } from '../waypoints/project.ts';
import { formatSurveyReadout } from './format.ts';
import {
  buildSurveyPointUrl,
  computeLocalSectorPinDelta,
  computePinDelta,
  estimateLocalSectorPinPos,
  formatScaleHint,
  formatSurveyOrientation,
  type LocalSectorPinPos,
  lookToRadians,
  MAX_SURVEY_PINS,
  pushSurveyPin,
  type SurveyPin,
} from './theodolite.ts';

/** Standard gamepad mapping index for X (Mark action per task `ui-atlas-and-waypoints`). */
const PAD_X_BUTTON = 2;

function ringHistoryKey(ring: UiRing): string {
  return `${ring.name}\0${ring.ringClass}\0${ring.radiusM}\0${ring.circumferenceM ?? ''}`;
}

export const SURVEY_READOUT_STYLE_ID = 'aw-survey-readout-style';

export const SURVEY_READOUT_CSS = `
.aw-panel.aw-p-survey-readout {
  max-height: calc(100dvh - 140px);
  overflow-y: auto;
  overscroll-behavior: contain;
}
.aw-panel.aw-p-survey-readout[hidden],
html.aw-clean .aw-panel.aw-p-survey-readout,
body.aw-clean .aw-panel.aw-p-survey-readout,
body:has(.aw-ui.aw-clean) .aw-panel.aw-p-survey-readout,
.aw-ui.aw-clean .aw-panel.aw-p-survey-readout,
.aw-clean .aw-panel.aw-p-survey-readout {
  display: none;
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-survey-readout,
:where(body:has(.aw-toast.aw-show)) .aw-panel.aw-p-survey-readout {
  max-height: calc(100dvh - 196px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-survey-readout,
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-survey-readout {
  max-height: calc(100dvh - 248px);
}
:where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-survey-readout {
  max-height: calc(100dvh - 300px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) .aw-panel.aw-p-survey-readout {
  max-height: calc(100dvh - 220px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-panel.aw-p-survey-readout,
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-survey-readout {
  max-height: calc(100dvh - 276px);
}
:where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden])):has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]) ~ .aw-cap-pill:not([hidden])):has(.aw-toast.aw-show)) .aw-panel.aw-p-survey-readout {
  max-height: calc(100dvh - 328px);
}
.aw-p-survey-readout .aw-survey-feature {
  display: flex;
  flex-direction: column;
  gap: 0.2em;
  margin-bottom: 0.4em;
  padding-bottom: 0.4em;
  border-bottom: 1px solid var(--aw-line);
}
.aw-p-survey-readout .aw-survey-feature[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-feature-meta {
  display: flex;
  align-items: center;
  gap: 0.45em;
  flex-wrap: wrap;
}
.aw-p-survey-readout .aw-survey-feature-kind {
  font-size: 0.78em;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--aw-accent);
}
.aw-p-survey-readout .aw-survey-new {
  display: inline-block;
  padding: 0.08em 0.45em;
  border-radius: 999px;
  background: var(--aw-accent);
  color: #0a0d14;
  font-size: 0.72em;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  line-height: 1.35;
}
.aw-p-survey-readout .aw-survey-new[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-feature-name {
  font-size: 1.15em;
  font-weight: 650;
  color: var(--aw-text);
  overflow-wrap: anywhere;
}
.aw-p-survey-readout .aw-mark-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.35em;
  min-height: max(26px, 2em);
}
.aw-p-survey-readout .aw-mark-btn[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-scale {
  display: block;
  margin-top: 0.12em;
  font-size: 0.84em;
  color: var(--aw-dim);
}
.aw-p-survey-readout .aw-survey-scale[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-actions {
  display: flex;
  flex-direction: column;
  gap: 0.3em;
  margin-top: 0.45em;
}
.aw-p-survey-readout .aw-survey-actions[hidden] { display: none; }
.aw-p-survey-readout .aw-copy-point-btn,
.aw-p-survey-readout .aw-repair-btn {
  align-self: flex-start;
  min-height: max(26px, 2em);
}
.aw-p-survey-readout .aw-copy-point-btn[hidden],
.aw-p-survey-readout .aw-repair-btn[hidden] {
  display: none;
}
.aw-p-survey-readout .aw-survey-link { width: 100%; }
.aw-p-survey-readout .aw-survey-link[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-history {
  margin-top: 0.5em;
  padding-top: 0.45em;
  border-top: 1px solid var(--aw-line);
  display: flex;
  flex-direction: column;
  gap: 0.28em;
}
.aw-p-survey-readout .aw-survey-history[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-delta {
  font-size: 0.86em;
  font-weight: 600;
  color: var(--aw-accent);
}
.aw-p-survey-readout .aw-survey-delta[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-pins {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.2em;
}
.aw-p-survey-readout .aw-survey-pin[hidden] { display: none; }
.aw-p-survey-readout .aw-survey-pin-row,
.aw-p-survey-readout .aw-survey-pin-btn {
  width: 100%;
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 0.5em;
  font-size: 0.84em;
  padding: 0.2em 0.4em;
  border-radius: var(--aw-control-radius);
  text-align: left;
}
.aw-p-survey-readout .aw-survey-pin-row {
  color: var(--aw-text);
  background: var(--aw-surface-hi);
}
.aw-p-survey-readout .aw-survey-pin-btn {
  background: transparent;
  border: 1px solid transparent;
  color: var(--aw-dim);
  min-height: max(24px, 1.85em);
}
.aw-p-survey-readout .aw-survey-pin-btn[aria-pressed='true'] {
  color: var(--aw-text);
  border-color: var(--aw-control-line);
  background: var(--aw-control-bg);
}
.aw-p-survey-readout .aw-survey-pin-label {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.aw-p-survey-readout .aw-survey-pin-dist {
  flex: none;
  color: var(--aw-dim);
}
@media (max-height: 460px) {
  .aw-ui.aw-phone .aw-p-survey-readout .aw-survey-bearing-dt,
  .aw-ui.aw-phone .aw-p-survey-readout .aw-survey-bearing,
  .aw-ui.aw-phone .aw-p-survey-readout .aw-survey-scale,
  .aw-ui.aw-phone .aw-p-survey-readout .aw-survey-actions,
  .aw-ui.aw-phone .aw-p-survey-readout .aw-survey-history {
    display: none;
  }
}
.aw-p-survey-readout button:focus-visible,
.aw-p-survey-readout input:focus-visible {
  outline: 2px solid #9be6ff;
  outline-offset: 2px;
}
@media (pointer: coarse) {
  .aw-p-survey-readout .aw-mark-btn,
  .aw-p-survey-readout .aw-copy-point-btn,
  .aw-p-survey-readout .aw-repair-btn,
  .aw-p-survey-readout .aw-survey-pin-btn,
  .aw-p-survey-readout button {
    min-height: 44px;
    min-width: 44px;
  }
}
@media (prefers-reduced-motion: reduce) {
  .aw-p-survey-readout,
  .aw-p-survey-readout * {
    transition: none;
    animation: none;
    scroll-behavior: auto;
  }
}
@media (forced-colors: active) {
  .aw-panel.aw-p-survey-readout,
  .aw-p-survey-readout .aw-survey-pin-row {
    forced-color-adjust: auto;
    background: Canvas;
    color: CanvasText;
    border-color: CanvasText;
  }
  .aw-p-survey-readout button,
  .aw-p-survey-readout button:hover:not(:disabled),
  .aw-p-survey-readout .aw-survey-pin-btn,
  .aw-p-survey-readout .aw-survey-pin-btn:hover:not(:disabled) {
    forced-color-adjust: auto;
    border: 1px solid ButtonText;
    background: ButtonFace;
    color: ButtonText;
  }
  .aw-p-survey-readout input.aw-survey-link {
    forced-color-adjust: auto;
    background: Field;
    color: FieldText;
    border: 1px solid FieldText;
  }
  .aw-p-survey-readout input.aw-survey-link::placeholder {
    color: GrayText;
    opacity: 1;
  }
  .aw-p-survey-readout .aw-survey-new {
    background: Highlight;
    color: HighlightText;
    border: 1px solid HighlightText;
  }
  .aw-p-survey-readout .aw-survey-pin-btn[aria-pressed='true'],
  .aw-p-survey-readout .aw-survey-pin-btn[aria-pressed='true']:hover:not(:disabled) {
    border: 2px solid Highlight;
    background: Highlight;
    color: HighlightText;
  }
  .aw-p-survey-readout button:disabled,
  .aw-p-survey-readout .aw-survey-pin-btn:disabled {
    background: ButtonFace;
    color: GrayText;
    border-color: GrayText;
    opacity: 1;
  }
  .aw-p-survey-readout .aw-survey-pin-btn .aw-survey-pin-label,
  .aw-p-survey-readout .aw-survey-pin-btn .aw-survey-pin-dist {
    color: inherit;
  }
  .aw-p-survey-readout button:focus-visible,
  .aw-p-survey-readout input:focus-visible {
    outline: 2px solid Highlight;
    outline-offset: 2px;
  }
}
`;

const styleUsersByDoc = new WeakMap<Document, number>();

function acquireStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  styleUsersByDoc.set(doc, prev + 1);
  const host = doc.head ?? doc.documentElement;
  if (!host || doc.getElementById(SURVEY_READOUT_STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = SURVEY_READOUT_STYLE_ID;
  style.textContent = SURVEY_READOUT_CSS;
  host.append(style);
}

function releaseStyle(doc: Document): void {
  const prev = styleUsersByDoc.get(doc) ?? 0;
  const next = Math.max(0, prev - 1);
  if (next === 0) {
    styleUsersByDoc.delete(doc);
    doc.getElementById(SURVEY_READOUT_STYLE_ID)?.remove();
    return;
  }
  styleUsersByDoc.set(doc, next);
}

function releaseControlsForOverlay(api: UiApi, doc: Document): void {
  try {
    if (api.exitPointerLock) {
      api.exitPointerLock();
    } else if (doc.pointerLockElement && typeof doc.exitPointerLock === 'function') {
      doc.exitPointerLock();
    }
  } catch {
    // ignore pointer lock exit failures
  }
  try {
    api.releaseGameInput?.();
  } catch {
    // ignore game input release failures
  }
}

function isImeComposing(e: KeyboardEvent): boolean {
  return Boolean(e.isComposing || e.keyCode === 229);
}

function hasOpenModalDialog(doc: Document): boolean {
  try {
    return Boolean(
      doc.querySelector('dialog[open]') ||
        doc.querySelector('[role="dialog"][aria-modal="true"]:not([hidden])'),
    );
  } catch {
    return false;
  }
}

function isCleanViewActive(doc: Document, el: HTMLElement): boolean {
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (el.closest('.aw-clean') || el.closest('.aw-ui.aw-clean')) return true;
    return Boolean(doc.querySelector('.aw-ui.aw-clean'));
  } catch {
    return false;
  }
}

function readSafeOrigin(api: UiApi, win: Window | null): string {
  if (typeof api.origin === 'string') return api.origin;
  try {
    if (typeof win?.location?.origin === 'string') return win.location.origin;
  } catch {
    // ignore cross-origin or sandboxed location access errors
  }
  try {
    if (typeof globalThis.location?.origin === 'string') return globalThis.location.origin;
  } catch {
    // ignore global location access errors
  }
  return 'https://arcward.invalid';
}

const panel: Panel = {
  id: 'survey-readout',
  area: 'top-right',
  order: 10,
  mount({ api, state, el, set, toast }) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    const viewScratch = emptyViewState();

    const markKbd = h('kbd', { 'aria-hidden': 'true' }, 'M');
    const markBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-mark-btn',
        'aria-keyshortcuts': 'm',
        title: 'Set waypoint on surveyed spot (M, pad X)',
        hidden: true,
      },
      'Mark',
      markKbd,
    );
    const clearBtn = h('button', { type: 'button', 'aria-label': 'Clear survey readout' }, 'Clear');
    clearBtn.addEventListener('click', () => {
      if (!destroyed) set({ survey: null });
    });

    const featKind = h('span', { class: 'aw-survey-feature-kind' });
    const featNew = h('span', { class: 'aw-survey-new', hidden: true }, 'New');
    const featName = h('div', { class: 'aw-survey-feature-name' });
    const featBlock = h(
      'div',
      { class: 'aw-survey-feature', hidden: true },
      h('div', { class: 'aw-survey-feature-meta' }, featKind, featNew),
      featName,
    );

    const title = h('div', { class: 'aw-title' });
    const kindVal = h('dd');
    const bearingLabel = h('dt', { class: 'aw-survey-bearing-dt', hidden: true }, 'Bearing');
    const bearingVal = h('dd', { class: 'aw-survey-bearing', hidden: true });
    const matLabel = h('dt', {}, 'Surface');
    const matVal = h('dd');
    const depthLabel = h('dt', {}, 'Depth');
    const depthVal = h('dd');
    const distLabel = h('dt', {}, 'Distance');
    const distText = h('span');
    const scaleHint = h('span', { class: 'aw-survey-scale', hidden: true });
    const distVal = h('dd', {}, distText, scaleHint);
    const facts = h(
      'dl',
      { class: 'aw-facts' },
      h('dt', {}, 'Target'),
      kindVal,
      bearingLabel,
      bearingVal,
      matLabel,
      matVal,
      depthLabel,
      depthVal,
      distLabel,
      distVal,
    );
    const repairBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-repair-btn',
        title: 'Restore this artificial-light relay segment',
        hidden: true,
      },
      'Repair segment',
    );
    const copyBtn = h(
      'button',
      {
        type: 'button',
        class: 'aw-copy-point-btn',
        title: 'Copy a direct link to this surveyed spot',
      },
      'Copy link',
    );
    const copyField = h('input', {
      type: 'text',
      readonly: true,
      class: 'aw-link aw-survey-link',
      'aria-label': 'Link to surveyed spot',
      hidden: true,
    });
    copyField.addEventListener('blur', () => {
      if (!destroyed) copyField.hidden = true;
    });
    copyField.addEventListener('keydown', (e) => {
      if (destroyed || isImeComposing(e) || e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      copyField.hidden = true;
      copyBtn.focus();
    });
    const actionsRow = h(
      'div',
      { class: 'aw-survey-actions', hidden: true },
      repairBtn,
      copyBtn,
      copyField,
    );

    const deltaLine = h('div', { class: 'aw-survey-delta', hidden: true });
    const pinList = h('ol', { class: 'aw-survey-pins', 'aria-label': 'Recent survey pins' });
    interface PinSlot {
      item: HTMLLIElement;
      label: HTMLSpanElement;
      dist: HTMLSpanElement;
      btn?: HTMLButtonElement;
    }
    const pinSlots: PinSlot[] = [];
    for (let i = 0; i < MAX_SURVEY_PINS; i++) {
      const labelEl = h('span', { class: 'aw-survey-pin-label' });
      const distEl = h('span', { class: 'aw-survey-pin-dist' });
      if (i === 0) {
        const row = h(
          'div',
          { class: 'aw-survey-pin-row', 'aria-current': 'true' },
          labelEl,
          distEl,
        );
        const item = h('li', { class: 'aw-survey-pin', hidden: true }, row);
        pinSlots.push({ item, label: labelEl, dist: distEl });
        pinList.append(item);
      } else {
        const idx = i;
        const btn = h(
          'button',
          {
            type: 'button',
            class: 'aw-survey-pin-btn',
            'aria-pressed': 'false',
            title: 'Compare current survey against this pin',
          },
          labelEl,
          distEl,
        );
        btn.addEventListener('click', () => {
          if (destroyed) return;
          compareIndex = idx;
          renderHistory();
        });
        const item = h('li', { class: 'aw-survey-pin', hidden: true }, btn);
        pinSlots.push({ item, label: labelEl, dist: distEl, btn });
        pinList.append(item);
      }
    }
    const historyBlock = h('div', { class: 'aw-survey-history', hidden: true }, deltaLine, pinList);

    const headerRow = h('div', { class: 'aw-row' }, h('span', { class: 'aw-grow' }), clearBtn);
    const details = h(
      'div',
      { class: 'aw-survey-details' },
      headerRow,
      featBlock,
      title,
      facts,
      actionsRow,
      historyBlock,
    );
    const header = collapsibleHeader('Survey', details, false);
    const live = h('span', { class: 'aw-sr-only', role: 'status', 'aria-live': 'polite' });
    const body = h('div', { class: 'aw-body' }, header.heading, details, live);

    let lastSurvey: SurveyResult | null | undefined;
    let lastExplore = false;
    let lastInAtlas = false;
    let lastPointUrl: string | null = null;
    let lastRingKey = ringHistoryKey(state.ring);
    let cachedEntriesRef: readonly AtlasEntry[] | undefined;
    let cachedAtlasByKey: Map<string, AtlasEntry> | null = null;
    let capturedViewPos: RingPos | null = null;
    let capturedYaw: number | null = null;
    let capturedPitch: number | null = null;
    let capturedHitPos: RingPos | null = null;
    let capturedLocalPos: LocalSectorPinPos | null = null;
    let capturedAddress: WorldAddress | null = null;
    let currentLabel = '';
    let currentPointUrl: string | null = null;
    let pins: SurveyPin[] = [];
    let compareIndex = 1;
    let styleAcquired = false;
    let destroyed = false;

    const renderHistory = () => {
      const show = pins.length >= 2 && state.survey !== null && state.survey.kind !== 'sky';
      historyBlock.hidden = !show;
      if (!show) return;
      const activeCompare = Math.max(1, Math.min(compareIndex, pins.length - 1));
      compareIndex = activeCompare;
      const latest = pins[0];
      const refPin = pins[activeCompare];
      const delta =
        latest?.pos && refPin?.pos
          ? computePinDelta(refPin.pos, latest.pos, state.ring.radiusM, state.ring.circumferenceM)
          : latest?.localPos && refPin?.localPos
            ? computeLocalSectorPinDelta(refPin.localPos, latest.localPos)
            : null;
      deltaLine.hidden = delta === null;
      if (delta) setText(deltaLine, delta.text);

      for (let i = 0; i < MAX_SURVEY_PINS; i++) {
        const slot = pinSlots[i];
        if (!slot) continue;
        const pin = pins[i];
        slot.item.hidden = !pin;
        if (!pin) continue;
        setText(slot.label, `${i + 1}. ${pin.label}`);
        setText(slot.dist, pin.distance ?? '');
        if (slot.btn) {
          slot.btn.setAttribute('aria-pressed', i === activeCompare ? 'true' : 'false');
        }
      }
    };

    const lookupAtlasEntry = (key: string): AtlasEntry | undefined => {
      const entries = state.atlas?.entries;
      if (!entries || entries.length === 0) return undefined;
      if (entries !== cachedEntriesRef) {
        cachedEntriesRef = entries;
        const map = new Map<string, AtlasEntry>();
        for (const entry of entries) {
          map.set(featureRefKey(entry.ref), entry);
        }
        cachedAtlasByKey = map;
      }
      return cachedAtlasByKey?.get(key);
    };

    const resolveHitPos = (survey: SurveyResult): RingPos | null => {
      if (survey.kind === 'sky') return null;
      const fromFeature = survey.feature
        ? lookupAtlasEntry(featureRefKey(survey.feature.ref))?.pos
        : undefined;
      if (fromFeature) return fromFeature;
      if (api.getSurveyHitPos) {
        try {
          const hit = api.getSurveyHitPos(survey);
          if (hit) return hit;
        } catch {
          // ignore host hit-position lookup failures
        }
      }
      return capturedHitPos;
    };

    const resolveMarkInput = (): SetWaypointInput | null => {
      if (!isExploreEnabled(api.explore, state.address.flags)) return null;
      const survey = state.survey;
      if (!api.setWaypoint || !survey || survey.kind === 'sky') return null;
      const pos = resolveHitPos(survey);
      if (!pos) return null;
      const label = currentLabel || survey.sector || survey.kind;
      return survey.feature ? { pos, label, feature: survey.feature.ref } : { pos, label };
    };

    repairBtn.addEventListener('click', () => {
      if (destroyed) return;
      const survey = state.survey;
      const art = survey?.artificial;
      if (!survey || !art || !api.repairArtificialSegment || art.repaired) return;
      try {
        api.repairArtificialSegment(art.segmentIndex);
      } catch {
        return;
      }
      const segLabel =
        typeof art.segmentNumber === 'number' && Number.isFinite(art.segmentNumber)
          ? ` #${Math.round(art.segmentNumber)}`
          : '';
      toast(`Restored Relay Segment${segLabel}`);
      set({
        survey: {
          ...survey,
          artificial: {
            ...art,
            fault: 'nominal',
            health: 1,
            repaired: true,
          },
        },
      });
    });

    copyBtn.addEventListener('click', async () => {
      const url = currentPointUrl;
      if (destroyed || !url) return;
      try {
        await (api.copyText ? api.copyText(url) : navigator.clipboard.writeText(url));
        if (destroyed || currentPointUrl !== url) return;
        toast('Point link copied');
        copyField.hidden = true;
      } catch {
        if (destroyed || currentPointUrl !== url) return;
        releaseControlsForOverlay(api, doc);
        copyField.value = url;
        copyField.hidden = false;
        copyField.focus();
        copyField.select();
        toast('Copy the link from the box');
      }
    });

    const triggerMark = (): boolean => {
      if (destroyed) return false;
      const req = resolveMarkInput();
      if (!req || !api.setWaypoint) return false;
      try {
        api.setWaypoint(req);
      } catch {
        return false;
      }
      toast(`Marked ${req.label}`);
      return true;
    };

    markBtn.addEventListener('click', () => {
      triggerMark();
    });

    const onKeyDown = (e: KeyboardEvent) => {
      if (destroyed || isImeComposing(e)) return;
      if (e.code !== 'KeyM' || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
      if (isEditableTarget(e.target)) return;
      if (hasOpenModalDialog(doc) || isCleanViewActive(doc, el)) return;
      if (!triggerMark()) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    doc.addEventListener('keydown', onKeyDown, true);

    const padWatch = win
      ? watchGamepadButton(
          win,
          PAD_X_BUTTON,
          () => resolveMarkInput() !== null,
          () => {
            triggerMark();
          },
        )
      : null;

    return {
      render(changed) {
        if (destroyed) return;
        if (
          changed.size > 0 &&
          !changed.has('survey') &&
          !changed.has('atlas') &&
          !changed.has('address') &&
          !changed.has('ring')
        ) {
          return;
        }
        const survey = state.survey;
        const explore = isExploreEnabled(api.explore, state.address.flags);
        const surveyChanged = survey !== lastSurvey;
        const nextRingKey = ringHistoryKey(state.ring);
        const ringChanged = nextRingKey !== lastRingKey;
        if (ringChanged) {
          lastRingKey = nextRingKey;
          pins = [];
          compareIndex = 1;
          copyField.hidden = true;
        }

        if (!survey) {
          lastSurvey = survey;
          lastExplore = explore;
          lastInAtlas = false;
          lastPointUrl = null;
          capturedViewPos = null;
          capturedYaw = null;
          capturedPitch = null;
          capturedHitPos = null;
          capturedLocalPos = null;
          capturedAddress = null;
          currentLabel = '';
          currentPointUrl = null;
          copyField.hidden = true;
          body.remove();
          padWatch?.sync();
          return;
        }

        const inAtlas =
          explore && survey.feature !== undefined
            ? lookupAtlasEntry(featureRefKey(survey.feature.ref)) !== undefined
            : false;

        if (surveyChanged) {
          copyField.hidden = true;
          capturedAddress = state.address;
          let hasView = false;
          if (api.readViewSnapshot) {
            try {
              hasView = Boolean(api.readViewSnapshot(viewScratch));
            } catch {
              hasView = false;
            }
          }
          if (hasView) {
            capturedViewPos = {
              ts0: viewScratch.ts0,
              s: viewScratch.s,
              u: viewScratch.u,
              h: viewScratch.h,
            };
            capturedYaw = viewScratch.yaw;
            capturedPitch = viewScratch.pitch;
          } else {
            const addrLook = lookToRadians(state.address.look);
            capturedViewPos = null;
            capturedYaw = addrLook?.yaw ?? null;
            capturedPitch = addrLook?.pitch ?? null;
          }
          capturedHitPos =
            survey.kind !== 'sky' && survey.distanceM !== undefined && capturedViewPos
              ? estimateSurveyHitPos(
                  {
                    pos: capturedViewPos,
                    yaw: capturedYaw ?? 0,
                    pitch: capturedPitch ?? 0,
                  },
                  survey.distanceM,
                  state.ring.radiusM,
                  state.ring.circumferenceM,
                )
              : null;
          capturedLocalPos =
            survey.kind !== 'sky' && capturedHitPos === null
              ? estimateLocalSectorPinPos(
                  state.address,
                  capturedYaw,
                  capturedPitch,
                  survey.distanceM,
                  state.ring.radiusM,
                  state.ring.circumferenceM,
                )
              : null;
        }

        const resolvedPos = resolveHitPos(survey);
        const origin = readSafeOrigin(api, win);
        const nextPointUrl = buildSurveyPointUrl(
          origin,
          capturedAddress ?? state.address,
          survey,
          capturedViewPos,
          resolvedPos,
          state.ring.radiusM,
          state.ring.circumferenceM,
          capturedLocalPos,
        );
        const posRefined =
          !surveyChanged && pins[0]?.survey === survey && pins[0].pos !== resolvedPos;

        if (
          !surveyChanged &&
          !ringChanged &&
          !posRefined &&
          explore === lastExplore &&
          inAtlas === lastInAtlas &&
          nextPointUrl === lastPointUrl
        ) {
          return;
        }
        lastSurvey = survey;
        lastExplore = explore;
        lastInAtlas = inAtlas;
        if (nextPointUrl !== lastPointUrl) copyField.hidden = true;
        lastPointUrl = nextPointUrl;
        currentPointUrl = nextPointUrl;

        if (!styleAcquired) {
          styleAcquired = true;
          acquireStyle(doc);
        }
        if (!body.isConnected) el.append(body);

        const f = formatSurveyReadout(explore ? survey : { ...survey, feature: undefined });
        const hasFeature = explore && f.feature !== undefined;
        featBlock.hidden = !hasFeature;
        if (hasFeature && f.feature) {
          setText(featKind, f.feature.kindLabel);
          setText(featName, f.feature.name);
          featNew.hidden = !f.feature.isNew;
          currentLabel = f.feature.name;
        } else {
          featNew.hidden = true;
          currentLabel = f.title;
        }

        const canMark = resolveMarkInput() !== null;
        markBtn.hidden = !canMark;
        if (canMark && !markBtn.isConnected) headerRow.insertBefore(markBtn, clearBtn);
        else if (!canMark && markBtn.isConnected) markBtn.remove();
        padWatch?.sync();

        setText(title, f.title);
        setText(kindVal, f.kindLabel);
        const summaryTarget = f.feature ? f.feature.name : f.title;
        setText(header.summary, f.distance ? `${summaryTarget} · ${f.distance}` : summaryTarget);

        const orientation =
          capturedYaw !== null && capturedPitch !== null
            ? formatSurveyOrientation(capturedYaw, capturedPitch, survey.kind)
            : null;
        bearingLabel.hidden = orientation === null;
        bearingVal.hidden = orientation === null;
        if (orientation !== null) setText(bearingVal, orientation);

        const hasMat = f.material !== null;
        setText(matLabel, survey.artificial ? 'Status' : 'Surface');
        matLabel.hidden = !hasMat;
        matVal.hidden = !hasMat;
        if (f.material !== null) setText(matVal, f.material);

        const hasDepth = f.depth !== null;
        depthLabel.hidden = !hasDepth;
        depthVal.hidden = !hasDepth;
        if (f.depth !== null) setText(depthVal, f.depth);

        const hasDist = f.distance !== null;
        distLabel.hidden = !hasDist;
        distVal.hidden = !hasDist;
        if (f.distance !== null) setText(distText, f.distance);
        const hint = hasDist ? formatScaleHint(survey.distanceM) : null;
        scaleHint.hidden = hint === null;
        if (hint !== null) setText(scaleHint, hint);

        const canRepair = Boolean(
          api.repairArtificialSegment &&
            survey.artificial &&
            survey.artificial.fault !== 'nominal' &&
            !survey.artificial.repaired,
        );
        repairBtn.hidden = !canRepair;
        copyBtn.hidden = currentPointUrl === null;
        actionsRow.hidden = currentPointUrl === null && !canRepair;

        if (survey.kind !== 'sky') {
          if (surveyChanged || pins[0]?.survey !== survey) {
            pins = pushSurveyPin(
              pins,
              {
                survey,
                label: currentLabel,
                distance: f.distance,
                pos: resolvedPos,
                localPos: capturedLocalPos,
              },
              MAX_SURVEY_PINS,
            );
            compareIndex = 1;
          } else if (pins[0]) {
            pins[0].label = currentLabel;
            pins[0].pos = resolvedPos;
          }
        }
        renderHistory();

        setText(live, f.announcement);
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        doc.removeEventListener('keydown', onKeyDown, true);
        padWatch?.destroy();
        if (styleAcquired) {
          styleAcquired = false;
          releaseStyle(doc);
        }
      },
    };
  },
};

export default panel;
