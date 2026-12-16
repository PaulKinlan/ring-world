// Keyboard-accessible `<dialog>` Signal Cairns composer: Trail Cairn / Signal Beacon kind toggle,
// the closed 4-part Tier 1 phrase wheel (zero free text), live preview, nonce-deduped status,
// and focus restore on close / Escape / `cancel`.
import { h, setAttr, setText, uid } from '../../../dom.ts';
import {
  DEFAULT_UI_CAIRN_PHRASE,
  directionLabel,
  distanceLabel,
  formatUiCairnPhrase,
  glyphLabel,
  isValidUiCairnPhrase,
  type SignalCairnsActionDetail,
  type SignalCairnsCounts,
  type SignalCairnsStatusMessage,
  subjectLabel,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
  type UiCairnDirection,
  type UiCairnDistance,
  type UiCairnGlyph,
  type UiCairnKind,
  type UiCairnPhrase,
  type UiCairnSubject,
} from '../types.ts';

export interface CairnComposerDialog {
  readonly dialogEl: HTMLDialogElement;
  isOpen: () => boolean;
  /** Re-renders the kind toggles' `aria-pressed` state and per-kind counts. */
  syncKind: () => void;
  /** Applies a host status (deduped by nonce); `info` statuses close the dialog and toast. */
  applyStatus: (msg: SignalCairnsStatusMessage | null) => void;
  open: () => void;
  close: () => void;
}

/** Builds the Signal Cairns composer `<dialog>`. */
export function createCairnComposerDialog(opts: {
  doc: Document;
  isDestroyed: () => boolean;
  getCounts: () => SignalCairnsCounts;
  getFallbackFocus: () => HTMLElement | null;
  dispatchAction: (detail: SignalCairnsActionDetail) => void;
  toast: (text: string) => void;
  /** Unhides the panel host before the dialog opens. */
  onWillOpen: () => void;
  /** Exits pointer lock and releases game input. */
  releaseInput: () => void;
  onVisibilityChange: () => void;
}): CairnComposerDialog {
  const {
    doc,
    isDestroyed,
    getCounts,
    getFallbackFocus,
    dispatchAction,
    toast,
    onWillOpen,
    releaseInput,
    onVisibilityChange,
  } = opts;

  let selectedKind: UiCairnKind = 'trail';
  let phrase: UiCairnPhrase = { ...DEFAULT_UI_CAIRN_PHRASE };
  let returnFocusTo: HTMLElement | null = null;
  let closingComposer = false;
  let lastStatusNonce = -1;

  const dialogTitleId = uid('cairn-title');
  let previewEl: HTMLOutputElement | null = null;

  const updatePreview = (): void => {
    if (!previewEl) return;
    const prefix = selectedKind === 'beacon' ? 'Signal Beacon' : 'Trail Cairn';
    setText(previewEl, `${prefix}: ${formatUiCairnPhrase(phrase)}`);
  };

  const trailKindSub = h('span', { class: 'aw-cairn-kind-sub' }, '20 km · 0/64');
  const trailKindBtn = h(
    'button',
    { type: 'button', class: 'aw-cairn-kind-btn', 'aria-pressed': 'true' },
    h('strong', {}, 'Trail Cairn'),
    trailKindSub,
  );
  const beaconKindSub = h('span', { class: 'aw-cairn-kind-sub' }, '500 km · 0/16');
  const beaconKindBtn = h(
    'button',
    { type: 'button', class: 'aw-cairn-kind-btn', 'aria-pressed': 'false' },
    h('strong', {}, 'Signal Beacon'),
    beaconKindSub,
  );

  const syncKind = (): void => {
    const counts = getCounts();
    setAttr(trailKindBtn, 'aria-pressed', String(selectedKind === 'trail'));
    setAttr(beaconKindBtn, 'aria-pressed', String(selectedKind === 'beacon'));
    setText(trailKindSub, `20 km · ${counts.trail}/${counts.maxTrail}`);
    setText(beaconKindSub, `500 km · ${counts.beacon}/${counts.maxBeacon}`);
  };

  trailKindBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    selectedKind = 'trail';
    syncKind();
    updatePreview();
  });
  beaconKindBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    selectedKind = 'beacon';
    syncKind();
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
      if (isDestroyed()) return;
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
  const subjField = makeSelectField<UiCairnSubject>(
    'Subject',
    UI_CAIRN_SUBJECTS,
    subjectLabel,
    phrase.subject,
    (v) => {
      phrase = { ...phrase, subject: v };
    },
  );
  const distField = makeSelectField<UiCairnDistance>(
    'Distance',
    UI_CAIRN_DISTANCES,
    distanceLabel,
    phrase.distance,
    (v) => {
      phrase = { ...phrase, distance: v };
    },
  );
  const glyphField = makeSelectField<UiCairnGlyph>(
    'Builder Glyph',
    UI_CAIRN_GLYPHS,
    glyphLabel,
    phrase.glyph,
    (v) => {
      phrase = { ...phrase, glyph: v };
    },
  );

  previewEl = h('output', {
    class: 'aw-cairn-preview',
    'aria-live': 'polite',
  });
  const statusEl = h('div', {
    class: 'aw-cairn-status',
    role: 'status',
    'aria-live': 'polite',
  });

  const cancelBtn = h('button', { type: 'button', class: 'aw-cairn-cancel' }, 'Cancel');
  const closeXBtn = h(
    'button',
    { type: 'button', class: 'aw-cairn-cancel', 'aria-label': 'Close composer' },
    '✕',
  );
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
    if (isDestroyed()) return;
    const candidate: UiCairnPhrase = {
      direction: dirField.select.value as UiCairnDirection,
      subject: subjField.select.value as UiCairnSubject,
      distance: distField.select.value as UiCairnDistance,
      glyph: glyphField.select.value as UiCairnGlyph,
    };
    if (!isValidUiCairnPhrase(candidate)) return;
    phrase = candidate;
    dispatchAction({ type: 'place', kind: selectedKind, phrase: candidate });
  });

  const dialogEl = h(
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

  const finishClosedComposer = (): void => {
    dialogEl.removeAttribute('aria-modal');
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

  const open = (): void => {
    if (isDestroyed()) return;
    if (dialogEl.open) return;
    onWillOpen();
    const activeEl = doc.activeElement;
    returnFocusTo =
      activeEl && typeof (activeEl as HTMLElement).focus === 'function'
        ? (activeEl as HTMLElement)
        : getFallbackFocus();
    releaseInput();
    syncKind();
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
    trailKindBtn.focus();
  };

  cancelBtn.addEventListener('click', () => {
    if (!isDestroyed()) close();
  });
  closeXBtn.addEventListener('click', () => {
    if (!isDestroyed()) close();
  });
  dialogEl.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (!isDestroyed()) close();
  });
  dialogEl.addEventListener?.('close', () => {
    if (!closingComposer && !isDestroyed()) finishClosedComposer();
  });

  const applyStatus = (msg: SignalCairnsStatusMessage | null): void => {
    if (msg === null) {
      setText(statusEl, '');
      statusEl.removeAttribute('data-kind');
      return;
    }
    setText(statusEl, msg.text);
    setAttr(statusEl, 'data-kind', msg.kind);
    const nonce = msg.nonce ?? 0;
    if (nonce !== lastStatusNonce) {
      lastStatusNonce = nonce;
      if (msg.kind === 'info' && dialogEl.open) {
        close();
        toast(msg.text);
      }
    }
  };

  syncKind();
  updatePreview();

  return {
    dialogEl,
    isOpen: () => Boolean(dialogEl.open || dialogEl.hasAttribute('open')),
    syncKind,
    applyStatus,
    open,
    close,
  };
}
