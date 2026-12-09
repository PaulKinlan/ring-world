// Shared lightweight DOM keyboard guards reused across web overlays and feature flags
// so shortcuts and panel Escape handlers never steal input from modals, IMEs, Clean View,
// or editable text controls.

const NON_TEXT_INPUT_TYPES = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit',
]);

const EDITABLE_ARIA_ROLES = new Set(['textbox', 'searchbox', 'combobox']);

interface TargetLike {
  readonly nodeType?: unknown;
  readonly parentElement?: unknown;
  readonly isContentEditable?: unknown;
  readonly contentEditable?: unknown;
  readonly tagName?: unknown;
  readonly type?: unknown;
  readonly role?: unknown;
  getAttribute?(name: string): string | null;
}

export interface KeyboardEventLike {
  readonly key?: unknown;
  readonly code?: unknown;
  readonly defaultPrevented?: unknown;
  readonly repeat?: unknown;
  readonly isComposing?: unknown;
  readonly keyCode?: unknown;
  readonly altKey?: unknown;
  readonly ctrlKey?: unknown;
  readonly metaKey?: unknown;
  readonly shiftKey?: unknown;
  readonly target?: EventTarget | null;
  composedPath?(): readonly EventTarget[];
}

export interface KeyboardGuardDocumentLike {
  readonly activeElement?: Element | null;
  readonly documentElement?: {
    readonly classList?: { contains?(token: string): boolean } | null;
  } | null;
  querySelector?(selectors: string): unknown;
}

function isContentEditableLike(el: TargetLike): boolean {
  if (el.isContentEditable === true) return true;
  if (el.isContentEditable === false) return false;
  if (typeof el.contentEditable === 'string') {
    const mode = el.contentEditable.trim().toLowerCase();
    return mode === 'true' || mode === '' || mode === 'plaintext-only';
  }
  return false;
}

function hasEditableAriaRole(el: TargetLike): boolean {
  if (typeof el.getAttribute === 'function') {
    try {
      const attr = el.getAttribute('role');
      if (typeof attr === 'string' && EDITABLE_ARIA_ROLES.has(attr.trim().toLowerCase())) {
        return true;
      }
    } catch {
      // Restricted or synthetic targets may reject getAttribute.
    }
  }
  if (typeof el.role === 'string' && EDITABLE_ARIA_ROLES.has(el.role.trim().toLowerCase())) {
    return true;
  }
  return false;
}

function isEditableElement(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  try {
    const raw = target as TargetLike;
    const el =
      raw.nodeType === 3 && raw.parentElement && typeof raw.parentElement === 'object'
        ? (raw.parentElement as TargetLike)
        : raw;
    if (isContentEditableLike(el)) return true;
    if (hasEditableAriaRole(el)) return true;
    if (typeof el.tagName !== 'string') return false;
    const tag = el.tagName.toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    const inputType = typeof el.type === 'string' ? el.type.trim().toLowerCase() : 'text';
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  } catch {
    return false;
  }
}

/**
 * True when `targetOrEvent` (either an `EventTarget` or a `KeyboardEvent` plus optional `doc`)
 * involves a text-entry control, `contentEditable` region, ARIA text/combo role, shadow-DOM
 * `composedPath()`, or `doc.activeElement` (falling back to `globalThis.document`).
 */
export function isEditableKeyTarget(
  targetOrEvent: EventTarget | KeyboardEventLike | null | undefined,
  doc?: KeyboardGuardDocumentLike | null,
): boolean {
  if (targetOrEvent && typeof targetOrEvent === 'object') {
    const ev = targetOrEvent as KeyboardEventLike & {
      readonly nodeType?: unknown;
      readonly tagName?: unknown;
    };
    const looksLikeEvent =
      !('nodeType' in ev) &&
      !('tagName' in ev) &&
      typeof ev.target !== 'string' &&
      ('target' in ev || typeof ev.composedPath === 'function' || 'key' in ev || 'code' in ev);
    if (looksLikeEvent) {
      if (isEditableElement(ev.target)) return true;
      if (typeof ev.composedPath === 'function') {
        try {
          const path = ev.composedPath();
          if (Array.isArray(path)) {
            for (let i = 0; i < path.length; i++) {
              if (isEditableElement(path[i])) return true;
            }
          }
        } catch {
          // Ignore synthetic events whose composedPath throws.
        }
      }
    } else if (isEditableElement(targetOrEvent)) {
      return true;
    }
  }

  const root =
    doc ?? (typeof globalThis.document !== 'undefined' ? globalThis.document : undefined);
  if (root && typeof root === 'object') {
    try {
      if (isEditableElement(root.activeElement)) return true;
    } catch {
      // Ignore restricted or throwing document.activeElement stubs.
    }
  }
  return false;
}

/** True when any modal `<dialog open>` or visible `[aria-modal="true"]:not([hidden])` is displayed in `doc`. */
export function hasOpenModalDialog(doc?: KeyboardGuardDocumentLike | null): boolean {
  const root = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (typeof root?.querySelector !== 'function') return false;
  try {
    if (root.querySelector('dialog[open]') != null) return true;
  } catch {
    // Continue checking non-native ARIA modals if dialog selector fails on a test stub.
  }
  try {
    return root.querySelector('[aria-modal="true"]:not([hidden])') != null;
  } catch {
    return false;
  }
}

/** True when Clean View is active via `html.aw-clean` or `.aw-ui.aw-clean`. */
export function isCleanViewActive(doc?: KeyboardGuardDocumentLike | null): boolean {
  const root = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!root || typeof root !== 'object') return false;
  try {
    if (
      typeof root.documentElement?.classList?.contains === 'function' &&
      root.documentElement.classList.contains('aw-clean')
    ) {
      return true;
    }
  } catch {
    // Ignore classList lookup failures on incomplete test document stubs.
  }
  if (typeof root.querySelector !== 'function') return false;
  try {
    return root.querySelector('.aw-ui.aw-clean') != null;
  } catch {
    return false;
  }
}

/**
 * Shared guard for panel/overlay `Escape` handlers: returns `true` only for unmodified,
 * non-repeat, non-defaultPrevented, non-IME (`!isComposing && keyCode !== 229`) `Escape`
 * when no editable control, modal dialog, or Clean View is active.
 */
export function shouldHandlePanelEscape(
  ev: KeyboardEventLike | null | undefined,
  doc?: KeyboardGuardDocumentLike | null,
): boolean {
  if (!ev || typeof ev !== 'object') return false;
  if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
  if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false;
  if (ev.key !== 'Escape' && ev.code !== 'Escape') return false;
  if (isEditableKeyTarget(ev, doc)) return false;
  if (hasOpenModalDialog(doc)) return false;
  if (isCleanViewActive(doc)) return false;
  return true;
}
