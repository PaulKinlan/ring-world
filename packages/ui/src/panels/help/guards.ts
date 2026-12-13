// Lightweight constants and keyboard/clean-view guards for `panels/help` (#5374).
// Kept separate from `types.ts` so eager `panel.ts` avoids bundling `HELP_CONTROL_SECTIONS`.
export const HELP_PANEL_ID = 'help';
export const HELP_STYLE_ID = 'aw-help-style';

/** Optional CustomEvent allowing other panels or menus to open/close the Help & Controls dialog. */
export const HELP_OPEN_EVENT = 'arcward:open-help';

/** Sentinel document object ensuring Escape handlers never match across unrelated documents. */
export const NO_ACTIVE_DOC: Readonly<Record<string, never>> = Object.freeze({});

/** True when Clean View is active across all 4 canonical Arcward selectors. */
export function isHelpCleanViewActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (typeof doc.querySelector === 'function') {
      if (doc.querySelector('.aw-ui.aw-clean') !== null) return true;
      if (doc.querySelector('.aw-clean') !== null) return true;
    }
  } catch {
    return false;
  }
  return false;
}

function isEditableElement(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    type?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const t = typeof el.type === 'string' ? el.type.toLowerCase() : 'text';
    return t !== 'button' && t !== 'checkbox' && t !== 'radio' && t !== 'range';
  }
  if (typeof el.getAttribute === 'function') {
    const role = el.getAttribute('role');
    if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
  }
  return false;
}

/**
 * Returns `true` when pressing `?` (`key === '?'` or `Shift+Slash`) should toggle the Help modal.
 * Guards against editable inputs, Ctrl/Meta/Alt modifiers, key repeats, IME `229`, Clean View,
 * and foreign open modals (allowing `?` to toggle closed when the Help dialog itself is open).
 */
export function shouldHandleHelpHotkey(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined = null,
): boolean {
  if (!ev || !doc) return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return false;
  const isQuestionKey = ev.key === '?' || (ev.code === 'Slash' && ev.shiftKey);
  if (!isQuestionKey) return false;
  if (isEditableElement(ev.target) || isEditableElement(doc.activeElement)) return false;
  if (isHelpCleanViewActive(doc)) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const modals = doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])');
      for (let i = 0; i < modals.length; i++) {
        if (modals[i] !== ownDialog) return false;
      }
    } catch {
      // Ignore stub document querySelectorAll errors.
    }
  }
  return true;
}

/**
 * Isolated capture-phase Escape check verifying owner document (`NO_ACTIVE_DOC` safe),
 * unmodified non-composing Escape, Clean View guard, and topmost `dialog.aw-help-dialog`.
 */
export function shouldCloseHelpOnEscape(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
  ownDialog: HTMLDialogElement | null | undefined,
  activeDoc: unknown = doc ?? NO_ACTIVE_DOC,
): boolean {
  if (!ev || !doc || !ownDialog?.open) return false;
  if (activeDoc === NO_ACTIVE_DOC || activeDoc !== doc) return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.code !== 'Escape' && ev.key !== 'Escape') return false;
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false;
  if (isHelpCleanViewActive(doc)) return false;
  if (typeof doc.querySelectorAll === 'function') {
    try {
      const modals = Array.from(
        doc.querySelectorAll('dialog[open], [aria-modal="true"]:not([hidden])'),
      );
      if (modals.length > 0 && modals[modals.length - 1] !== ownDialog) return false;
    } catch {
      return false;
    }
  }
  return true;
}
