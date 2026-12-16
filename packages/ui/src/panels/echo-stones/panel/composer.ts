// Accessible `<dialog>` Echo-Stone composer (`KeyN`) with closed timbre, cadence, and Tier 1 phrase controls.
import { h, setAttr, setText, uid } from '../../../dom.ts';
import { formatLength } from '../../../format.ts';
import {
  cadenceLabel,
  DEFAULT_UI_CAIRN_PHRASE,
  DEFAULT_UI_ECHO_CADENCE,
  DEFAULT_UI_ECHO_TIMBRE,
  directionLabel,
  distanceLabel,
  type EchoStonesActionDetail,
  type EchoStonesStatusMessage,
  formatEchoMotif,
  formatUiCairnPhrase,
  glyphLabel,
  isValidUiCairnPhrase,
  isValidUiEchoCadence,
  isValidUiEchoTimbre,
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
  type UiEchoStoneItem,
  type UiEchoTimbre,
} from '../types.ts';

/** Focused element, descending into open shadow roots so focus restore targets the real control. */
export function deepActiveElement(doc: Document): HTMLElement | null {
  let active: Element | null = doc.activeElement;
  for (let depth = 0; depth < 16 && active?.shadowRoot?.activeElement; depth++) {
    active = active.shadowRoot.activeElement;
  }
  return active instanceof HTMLElement ? active : null;
}

export interface EchoComposerDialog {
  readonly dialogEl: HTMLDialogElement;
  isOpen: () => boolean;
  updateControls: (nearest: UiEchoStoneItem | null) => void;
  applyStatus: (statusMessage: EchoStonesStatusMessage | null | undefined) => void;
  open: (nearest: UiEchoStoneItem | null) => void;
  close: () => void;
  clearFocusTarget: () => void;
}

/** Builds the `<dialog>` Echo-Stone composer with Escape focus restoration and closed vocabulary inputs. */
export function createEchoComposerDialog(opts: {
  doc: Document;
  isDestroyed: () => boolean;
  getNearest: () => UiEchoStoneItem | null;
  getFallbackFocus: () => HTMLElement | null;
  dispatchAction: (detail: EchoStonesActionDetail) => void;
  onWillOpen: () => void;
  onVisibilityChange: () => void;
}): EchoComposerDialog {
  const {
    doc,
    isDestroyed,
    getNearest,
    getFallbackFocus,
    dispatchAction,
    onWillOpen,
    onVisibilityChange,
  } = opts;

  let selectedTimbre: UiEchoTimbre = DEFAULT_UI_ECHO_TIMBRE;
  let selectedCadence: UiEchoCadence = DEFAULT_UI_ECHO_CADENCE;
  let phrase: UiCairnPhrase = { ...DEFAULT_UI_CAIRN_PHRASE };
  let returnFocusTo: HTMLElement | null = null;
  let lastStatusNonce = -1;

  const timbreBtns = new Map<UiEchoTimbre, HTMLButtonElement>();
  const cadenceBtns = new Map<UiEchoCadence, HTMLButtonElement>();

  const titleId = uid('echo-dialog-title');
  const closeXBtn = h(
    'button',
    { type: 'button', class: 'aw-echo-secondary', 'aria-label': 'Close Echo-Stone composer' },
    'Close',
  );

  const previewOutEl = h('output', { class: 'aw-echo-preview-out', 'aria-live': 'polite' });
  const statusEl = h('div', {
    class: 'aw-echo-status',
    role: 'status',
    'aria-live': 'polite',
  });
  const removeNearestBtn = h(
    'button',
    {
      type: 'button',
      class: 'aw-echo-secondary',
      'data-action': 'remove-nearest',
      disabled: true,
    },
    'Remove Nearest',
  );

  const updateControls = (nearest: UiEchoStoneItem | null): void => {
    for (const [timbre, btn] of timbreBtns) {
      setAttr(btn, 'aria-pressed', String(timbre === selectedTimbre));
    }
    for (const [cadence, btn] of cadenceBtns) {
      setAttr(btn, 'aria-pressed', String(cadence === selectedCadence));
    }
    setText(
      previewOutEl,
      `${formatEchoMotif(selectedTimbre, selectedCadence)} — ${formatUiCairnPhrase(phrase)}`,
    );
    removeNearestBtn.disabled = nearest === null;
    setText(
      removeNearestBtn,
      nearest && Number.isFinite(nearest.distanceM)
        ? `Remove Nearest (${formatLength(nearest.distanceM)})`
        : 'Remove Nearest',
    );
  };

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
      if (isDestroyed()) return;
      selectedTimbre = timbre;
      updateControls(getNearest());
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
      if (isDestroyed()) return;
      selectedCadence = cadence;
      updateControls(getNearest());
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
    if (isDestroyed()) return;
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

  const dirSelect = h(
    'select',
    { id: dirId, name: 'direction' },
    ...UI_CAIRN_DIRECTIONS.map((d) =>
      h('option', { value: d, selected: d === phrase.direction }, directionLabel(d)),
    ),
  );
  const subjSelect = h(
    'select',
    { id: subjId, name: 'subject' },
    ...UI_CAIRN_SUBJECTS.map((s) =>
      h('option', { value: s, selected: s === phrase.subject }, subjectLabel(s)),
    ),
  );
  const distSelect = h(
    'select',
    { id: distId, name: 'distance' },
    ...UI_CAIRN_DISTANCES.map((d) =>
      h('option', { value: d, selected: d === phrase.distance }, distanceLabel(d)),
    ),
  );
  const glyphSelect = h(
    'select',
    { id: glyphId, name: 'glyph' },
    ...UI_CAIRN_GLYPHS.map((g) =>
      h('option', { value: g, selected: g === phrase.glyph }, glyphLabel(g)),
    ),
  );

  const syncPhraseFromSelects = (): void => {
    if (isDestroyed()) return;
    const candidate: UiCairnPhrase = {
      direction: (dirSelect.value || DEFAULT_UI_CAIRN_PHRASE.direction) as UiCairnDirection,
      subject: (subjSelect.value || DEFAULT_UI_CAIRN_PHRASE.subject) as UiCairnSubject,
      distance: (distSelect.value || DEFAULT_UI_CAIRN_PHRASE.distance) as UiCairnDistance,
      glyph: (glyphSelect.value || DEFAULT_UI_CAIRN_PHRASE.glyph) as UiCairnGlyph,
    };
    if (isValidUiCairnPhrase(candidate)) {
      phrase = candidate;
      updateControls(getNearest());
    }
  };

  dirSelect.addEventListener('change', syncPhraseFromSelects);
  subjSelect.addEventListener('change', syncPhraseFromSelects);
  distSelect.addEventListener('change', syncPhraseFromSelects);
  glyphSelect.addEventListener('change', syncPhraseFromSelects);

  removeNearestBtn.addEventListener('click', () => {
    const nearest = getNearest();
    if (isDestroyed() || !nearest) return;
    dispatchAction({ type: 'remove', id: nearest.id });
  });

  const cancelBtn = h(
    'button',
    { type: 'button', class: 'aw-echo-secondary', 'data-action': 'cancel' },
    'Cancel',
  );
  const submitBtn = h(
    'button',
    { type: 'submit', class: 'aw-echo-submit', 'data-action': 'place' },
    'Place Echo-Stone',
  );

  const form = h(
    'form',
    { class: 'aw-echo-form' },
    h('fieldset', { class: 'aw-echo-section' }, h('legend', {}, 'Resonator Timbre'), timbreGrid),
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
        h('div', { class: 'aw-echo-field' }, h('label', { for: dirId }, 'Direction'), dirSelect),
        h('div', { class: 'aw-echo-field' }, h('label', { for: subjId }, 'Subject'), subjSelect),
        h('div', { class: 'aw-echo-field' }, h('label', { for: distId }, 'Distance'), distSelect),
        h('div', { class: 'aw-echo-field' }, h('label', { for: glyphId }, 'Glyph'), glyphSelect),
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
    if (isDestroyed()) return;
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

  const dialogEl = h(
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

  const restoreFocus = (): void => {
    const target = returnFocusTo;
    returnFocusTo = null;
    if (!isDestroyed() && target?.isConnected && typeof target.focus === 'function') {
      target.focus();
    }
    onVisibilityChange();
  };

  const close = (): void => {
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

  closeXBtn.addEventListener('click', () => {
    if (!isDestroyed()) close();
  });
  cancelBtn.addEventListener('click', () => {
    if (!isDestroyed()) close();
  });
  dialogEl.addEventListener('close', () => {
    dialogEl.removeAttribute('aria-modal');
    restoreFocus();
  });

  return {
    dialogEl,
    isOpen: () => Boolean(dialogEl.open || dialogEl.hasAttribute('open')),
    updateControls,
    applyStatus(statusMessage) {
      if (statusMessage) {
        const nonce = statusMessage.nonce ?? -1;
        if (nonce === -1 || nonce !== lastStatusNonce) {
          lastStatusNonce = nonce;
          setAttr(statusEl, 'data-kind', statusMessage.kind);
          setText(statusEl, statusMessage.text);
        }
      } else if (statusMessage === null) {
        setAttr(statusEl, 'data-kind', '');
        setText(statusEl, '');
      }
    },
    open(nearest) {
      if (isDestroyed() || dialogEl.open) return;
      onWillOpen();
      returnFocusTo = deepActiveElement(doc) ?? getFallbackFocus();
      updateControls(nearest);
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
    },
    close,
    clearFocusTarget() {
      returnFocusTo = null;
    },
  };
}
