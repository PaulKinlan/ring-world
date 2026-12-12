// Lightweight constants and keyboard/clean-view guards for `panels/options` (#5374).
// Kept separate from `types.ts` so eager `panel.ts` avoids bundling quick launchers and settings tables.
export const OPTIONS_PANEL_ID = 'options';
export const OPTIONS_STYLE_ID = 'aw-options-panel-style';
export const OPTIONS_STORAGE_KEY = 'arcward.options.v1';
export const OPTIONS_OPEN_EVENT = 'arcward:options-open';
export const OPTIONS_CHANGE_EVENT = 'arcward:options-change';
export const OPTIONS_AUDIO_GLOBAL_KEY = '__arcwardAudioDirector';
export const OPTIONS_PERF_HUD_EVENT = 'arcward:perf-hud-change';

export interface OptionsPerfHudEventDetail {
  readonly active: boolean;
  readonly source: 'option' | 'hotkey' | 'flag';
}

/** Sentinel used on destroy() so detached panels never intercept Escape. */
export const OPTIONS_NO_ACTIVE_DOC: unique symbol = Symbol('aw-options-no-active-doc');

function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    closest?: (sel: string) => unknown;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.closest === 'function') {
    return Boolean(el.closest('input, textarea, select, [contenteditable="true"]'));
  }
  return false;
}

export function isCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (doc.body?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector === 'function' && doc.querySelector('.aw-ui.aw-clean, .aw-clean')) {
    return true;
  }
  return false;
}

function hasOtherOpenModal(
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined,
): boolean {
  if (!doc) return false;
  const selector = 'dialog[open], [aria-modal="true"]:not([hidden])';
  if (typeof doc.querySelectorAll === 'function') {
    const modals = doc.querySelectorAll(selector);
    if (modals.length === 0) return false;
    if (ownDialog && modals.length > 0 && modals[modals.length - 1] !== ownDialog) return true;
    for (let i = 0; i < modals.length; i += 1) {
      if (modals[i] !== ownDialog) return true;
    }
    return false;
  }
  if (typeof doc.querySelector === 'function') {
    const openModal = doc.querySelector(selector);
    return Boolean(openModal && openModal !== ownDialog);
  }
  return false;
}

/** Guarded `,` (`Comma`) hotkey toggling the bare-`/` Options modal. */
export function shouldHandleOptionsHotkey(
  ev: {
    readonly key?: string;
    readonly code?: string;
    readonly keyCode?: number;
    readonly isComposing?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly shiftKey?: boolean;
    readonly repeat?: boolean;
    readonly defaultPrevented?: boolean;
    readonly target?: EventTarget | null;
  },
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return false;
  if (ev.isComposing || ev.keyCode === 229) return false;
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return false;
  if (ev.code !== 'Comma' && ev.key !== ',') return false;
  if (isEditableTarget(ev.target ?? null)) return false;
  if (isEditableTarget(doc?.activeElement ?? null)) return false;
  if (isCleanViewActive(doc)) return false;
  if (hasOtherOpenModal(doc, ownDialog)) return false;
  return true;
}

export function shouldCloseOptionsOnEscape(
  ev: {
    readonly key?: string;
    readonly code?: string;
    readonly keyCode?: number;
    readonly isComposing?: boolean;
    readonly ctrlKey?: boolean;
    readonly metaKey?: boolean;
    readonly altKey?: boolean;
    readonly shiftKey?: boolean;
    readonly repeat?: boolean;
    readonly defaultPrevented?: boolean;
  },
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined,
  ownerDoc: unknown,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return false;
  if (ev.isComposing || ev.keyCode === 229) return false;
  if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return false;
  if (ev.key !== 'Escape' && ev.code !== 'Escape') return false;
  if (!doc || ownerDoc === OPTIONS_NO_ACTIVE_DOC || ownerDoc !== doc) return false;
  if (isCleanViewActive(doc)) return false;
  if (!ownDialog?.open) return false;
  if (hasOtherOpenModal(doc, ownDialog)) return false;
  return true;
}
