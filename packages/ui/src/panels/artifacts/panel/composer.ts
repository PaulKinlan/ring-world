// Accessible `<dialog>` Physical Artifacts composer (`KeyY`): River Bottle (closed Tier 1 phrase
// wheel) or Wind Chime (closed scale / material), with status banner and focus restore.
import { h, setAttr, setText, uid } from '../../../dom.ts';
import {
  DEFAULT_UI_CAIRN_PHRASE,
  formatUiCairnPhrase,
  formatUiChimeLabel,
  isValidUiCairnPhrase,
  isValidUiChimeMaterial,
  isValidUiChimeScale,
  type PhysicalArtifactsActionDetail,
  type PhysicalArtifactsCounts,
  type PhysicalArtifactsStatus,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
  UI_CHIME_MATERIALS,
  UI_CHIME_SCALES,
  type UiArtifactKind,
  type UiCairnPhrase,
  type UiChimeMaterial,
  type UiChimeScale,
} from '../types.ts';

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

/** Focused element, descending into open shadow roots so focus restore targets the real control. */
export function deepActiveElement(doc: Document): HTMLElement | null {
  let active: Element | null = doc.activeElement;
  for (let depth = 0; depth < 16 && active?.shadowRoot?.activeElement; depth++) {
    active = active.shadowRoot.activeElement;
  }
  return active instanceof HTMLElement ? active : null;
}

export interface ArtifactComposerDialog {
  readonly dialogEl: HTMLDialogElement;
  isOpen: () => boolean;
  /** Re-renders kind toggles, grids, counts, preview and submit label. */
  sync: () => void;
  /** Re-applies the held phrase / chime state onto the `<select>` controls. */
  resyncSelects: () => void;
  /** Applies a host status (deduped by nonce); `info` statuses toast and close the dialog. */
  applyStatus: (status: PhysicalArtifactsStatus | null | undefined) => void;
  open: (initialKind?: UiArtifactKind) => void;
  close: () => void;
  clearFocusTarget: () => void;
}

/** Builds the Physical Artifacts composer `<dialog>`. */
export function createArtifactComposerDialog(opts: {
  doc: Document;
  isDestroyed: () => boolean;
  getCounts: () => PhysicalArtifactsCounts;
  getFallbackFocus: () => HTMLElement | null;
  dispatchAction: (detail: PhysicalArtifactsActionDetail) => void;
  toast: (text: string) => void;
  onWillOpen: () => void;
  releaseInput: () => void;
  onVisibilityChange: () => void;
}): ArtifactComposerDialog {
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

  let selectedKind: UiArtifactKind = 'bottle';
  let phrase: UiCairnPhrase = { ...DEFAULT_UI_CAIRN_PHRASE };
  let chimeScale: UiChimeScale = 'pentatonic';
  let chimeMaterial: UiChimeMaterial = 'brass';
  let returnFocusTo: HTMLElement | null = null;
  let lastStatusNonce = -1;

  const titleId = uid('artifact-dialog-title');
  const dialogCloseBtn = h(
    'button',
    { type: 'button', class: 'aw-artifact-cancel', 'aria-label': 'Close dialog' },
    'Close',
  );

  const bottleKindSub = h('span', { class: 'aw-artifact-kind-sub' });
  const bottleKindBtn = h(
    'button',
    { type: 'button', class: 'aw-artifact-kind-btn', 'aria-pressed': 'true' },
    h('strong', {}, 'Drop River Bottle'),
    bottleKindSub,
  );
  const chimeKindSub = h('span', { class: 'aw-artifact-kind-sub' });
  const chimeKindBtn = h(
    'button',
    { type: 'button', class: 'aw-artifact-kind-btn', 'aria-pressed': 'false' },
    h('strong', {}, 'Hang Wind Chime'),
    chimeKindSub,
  );

  const previewEl = h('div', {
    class: 'aw-artifact-preview',
    role: 'status',
    'aria-live': 'polite',
  });
  const statusEl = h('div', { class: 'aw-artifact-status', role: 'status', 'aria-live': 'polite' });
  const submitBtn = h(
    'button',
    { type: 'submit', class: 'aw-artifact-submit' },
    'Drop River Bottle',
  );

  let bottleGrid: HTMLDivElement | null = null;
  let chimeGrid: HTMLDivElement | null = null;

  const sync = (): void => {
    const counts = getCounts();
    setAttr(bottleKindBtn, 'aria-pressed', String(selectedKind === 'bottle'));
    setAttr(chimeKindBtn, 'aria-pressed', String(selectedKind === 'chime'));
    if (bottleGrid) bottleGrid.hidden = selectedKind !== 'bottle';
    if (chimeGrid) chimeGrid.hidden = selectedKind !== 'chime';
    setText(bottleKindSub, `${counts.bottle}/${counts.maxBottle} · river / stream`);
    setText(chimeKindSub, `${counts.chime}/${counts.maxChime} · dry overlook`);
    if (selectedKind === 'bottle') {
      setText(previewEl, `Bottle note: ${formatUiCairnPhrase(phrase)}`);
      setText(submitBtn, 'Drop River Bottle');
    } else {
      setText(previewEl, `Chime tuning: ${formatUiChimeLabel(chimeScale, chimeMaterial)}`);
      setText(submitBtn, 'Hang Wind Chime');
    }
  };

  bottleKindBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    selectedKind = 'bottle';
    sync();
  });
  chimeKindBtn.addEventListener('click', () => {
    if (isDestroyed()) return;
    selectedKind = 'chime';
    sync();
  });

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
      if (isDestroyed()) return;
      const candidate = { ...phrase, [key]: select.value as UiCairnPhrase[K] };
      if (!isValidUiCairnPhrase(candidate)) return;
      phrase = candidate;
      sync();
    });
    return {
      wrap: h('div', { class: 'aw-artifact-field' }, h('label', { for: id }, labelText), select),
      select,
    };
  };

  const dField = makePhraseSelect('direction', 'Direction', UI_CAIRN_DIRECTIONS);
  const sField = makePhraseSelect('subject', 'Subject', UI_CAIRN_SUBJECTS);
  const rField = makePhraseSelect('distance', 'Distance', UI_CAIRN_DISTANCES);
  const gField = makePhraseSelect('glyph', 'Glyph', UI_CAIRN_GLYPHS);
  bottleGrid = h(
    'div',
    { class: 'aw-artifact-grid' },
    dField.wrap,
    sField.wrap,
    rField.wrap,
    gField.wrap,
  );

  const scaleId = uid('artifact-chime-scale');
  const scaleSelect = h('select', { id: scaleId });
  for (const s of UI_CHIME_SCALES) scaleSelect.append(h('option', { value: s.id }, s.label));
  scaleSelect.value = chimeScale;
  scaleSelect.addEventListener('change', () => {
    if (isDestroyed()) return;
    const next = scaleSelect.value;
    if (!isValidUiChimeScale(next)) return;
    chimeScale = next;
    sync();
  });

  const matId = uid('artifact-chime-material');
  const materialSelect = h('select', { id: matId });
  for (const m of UI_CHIME_MATERIALS) {
    materialSelect.append(h('option', { value: m.id }, m.label));
  }
  materialSelect.value = chimeMaterial;
  materialSelect.addEventListener('change', () => {
    if (isDestroyed()) return;
    const next = materialSelect.value;
    if (!isValidUiChimeMaterial(next)) return;
    chimeMaterial = next;
    sync();
  });

  chimeGrid = h(
    'div',
    { class: 'aw-artifact-grid', hidden: true },
    h('div', { class: 'aw-artifact-field' }, h('label', { for: scaleId }, 'Scale'), scaleSelect),
    h(
      'div',
      { class: 'aw-artifact-field' },
      h('label', { for: matId }, 'Material'),
      materialSelect,
    ),
  );

  const cancelBtn = h('button', { type: 'button', class: 'aw-artifact-cancel' }, 'Cancel');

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
    if (isDestroyed()) return;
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

  const dialogEl = h(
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

  const close = (): void => {
    if (!dialogEl.open && !dialogEl.hasAttribute('open')) {
      dialogEl.removeAttribute('aria-modal');
      returnFocusTo = null;
      onVisibilityChange();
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
    if (!isDestroyed() && back?.isConnected && typeof back.focus === 'function') back.focus();
    onVisibilityChange();
  };

  dialogCloseBtn.addEventListener('click', () => {
    if (!isDestroyed()) close();
  });
  cancelBtn.addEventListener('click', () => {
    if (!isDestroyed()) close();
  });
  dialogEl.addEventListener('close', () => {
    dialogEl.removeAttribute('aria-modal');
    returnFocusTo = null;
    onVisibilityChange();
  });
  dialogEl.addEventListener('cancel', (e) => {
    e.preventDefault();
    if (!isDestroyed()) close();
  });
  dialogEl.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (isDestroyed() || e.isComposing || e.keyCode === 229) return;
    if (e.code === 'Escape') {
      e.preventDefault();
      close();
    }
  });

  return {
    dialogEl,
    isOpen: () => Boolean(dialogEl.open || dialogEl.hasAttribute('open')),
    sync,
    resyncSelects() {
      dField.select.value = phrase.direction;
      sField.select.value = phrase.subject;
      rField.select.value = phrase.distance;
      gField.select.value = phrase.glyph;
      scaleSelect.value = chimeScale;
      materialSelect.value = chimeMaterial;
    },
    applyStatus(status) {
      if (!status || status.nonce === lastStatusNonce) return;
      lastStatusNonce = status.nonce;
      statusEl.dataset.kind = status.kind;
      setText(statusEl, status.text);
      if (status.kind === 'info') {
        toast(status.text);
        if (dialogEl.open) close();
      }
    },
    open(initialKind) {
      if (isDestroyed()) return;
      if (doc.querySelector('dialog[open]')) return;
      onWillOpen();
      if (initialKind) selectedKind = initialKind;
      returnFocusTo = deepActiveElement(doc) ?? getFallbackFocus();
      releaseInput();
      delete statusEl.dataset.kind;
      setText(statusEl, '');
      sync();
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
      (selectedKind === 'bottle' ? bottleKindBtn : chimeKindBtn).focus();
    },
    close,
    clearFocusTarget() {
      returnFocusTo = null;
    },
  };
}
