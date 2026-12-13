// Collision-free `Alt+Shift+X` and `Escape` keyboard / Clean View guards for shared edits.

/** Collision-free hotkey (`Alt+Shift+X`) toggling the Shared World Edits drawer. */
export const SHARED_EDITS_TOGGLE_KEY = 'KeyX';

export interface KeyLikeEvent {
  readonly code?: string;
  readonly key?: string;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly defaultPrevented?: boolean;
  readonly target?: unknown;
  composedPath?: () => unknown[];
}

export interface DocGuardLike {
  readonly querySelector?: (selectors: string) => unknown;
  readonly documentElement?: {
    readonly classList?: { contains?: (token: string) => boolean };
  } | null;
  readonly body?: unknown;
  readonly activeElement?: unknown;
}

function isEditableNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const el = node as {
    nodeType?: unknown;
    parentElement?: unknown;
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (name: string) => string | null;
  };
  if (el.nodeType === 3 && el.parentElement && typeof el.parentElement === 'object') {
    return isEditableNode(el.parentElement);
  }
  if (el.isContentEditable) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (typeof el.getAttribute === 'function') {
    try {
      const role = el.getAttribute('role');
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
      const ce = el.getAttribute('contenteditable');
      if (ce !== null && ce !== 'false') return true;
    } catch {
      return false;
    }
  }
  return false;
}

function isSharedEditsEditableTarget(ev: KeyLikeEvent, doc?: DocGuardLike | null): boolean {
  if (isEditableNode(ev.target)) return true;
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      for (let i = 0; i < path.length; i++) {
        if (isEditableNode(path[i])) return true;
      }
    } catch {
      // Ignore synthetic event path failures.
    }
  }
  if (doc) {
    try {
      if (isEditableNode(doc.activeElement)) return true;
    } catch {
      // Ignore inaccessible activeElement in synthetic documents.
    }
  }
  return false;
}

/** True when Clean View is active via `html.aw-clean`, `body.aw-clean`, or `.aw-ui.aw-clean`. */
export function isSharedEditsCleanViewActive(doc?: DocGuardLike | null): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore classList errors on minimal stubs.
  }
  try {
    const bodyClassList = (
      doc.body as { readonly classList?: { contains?: (token: string) => boolean } } | null
    )?.classList;
    if (bodyClassList?.contains?.('aw-clean')) return true;
  } catch {
    // Ignore body.classList errors on minimal stubs.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null || doc.querySelector('.aw-clean') != null) {
        return true;
      }
    } catch {
      // Ignore querySelector errors on minimal stubs.
    }
  }
  return false;
}

function hasSharedEditsOpenModal(doc?: DocGuardLike | null): boolean {
  if (!doc || typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') != null;
  } catch {
    return false;
  }
}

/**
 * Guards collision-free `Alt+Shift+X` toggle against bare `KeyX` (`world-markings`),
 * Ctrl/Meta combos, IME composition, key repeat, editable controls (including Shadow DOM
 * and `doc.activeElement`), open modal dialogs (native & ARIA), and Clean View.
 */
export function shouldToggleSharedEditsHud(ev: KeyLikeEvent, doc?: DocGuardLike | null): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) {
    return false;
  }
  if (ev.code !== SHARED_EDITS_TOGGLE_KEY) return false;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (isSharedEditsEditableTarget(ev, doc)) return false;
  if (isSharedEditsCleanViewActive(doc)) return false;
  if (hasSharedEditsOpenModal(doc)) return false;
  return true;
}

/**
 * Guards capture-phase `Escape` closing the Shared World Edits drawer so it never steals
 * `Escape` from open native/ARIA modals, IME composition, key repeat, modified combos,
 * editable controls, or Clean View.
 */
export function shouldHandleSharedEditsEscape(
  ev: KeyLikeEvent,
  doc?: DocGuardLike | null,
): boolean {
  if (ev?.code !== 'Escape' && ev?.key !== 'Escape') return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.shiftKey || ev.ctrlKey || ev.metaKey) return false;
  if (isSharedEditsEditableTarget(ev, doc)) return false;
  if (isSharedEditsCleanViewActive(doc)) return false;
  if (hasSharedEditsOpenModal(doc)) return false;
  return true;
}
