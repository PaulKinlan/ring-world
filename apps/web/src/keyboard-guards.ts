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

const EDITABLE_ARIA_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
const MAX_SHADOW_ACTIVE_DEPTH = 8;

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
  readonly body?: {
    readonly classList?: { contains?(token: string): boolean } | null;
  } | null;
  querySelector?(selectors: string): unknown;
}

function isEditableContentMode(value: string): boolean {
  const mode = value.trim().toLowerCase();
  return mode === 'true' || mode === '' || mode === 'plaintext-only';
}

function isContentEditableLike(el: TargetLike): boolean {
  if (el.isContentEditable === true) return true;
  if (el.isContentEditable === false) return false;
  if (typeof el.contentEditable === 'string') {
    return isEditableContentMode(el.contentEditable);
  }
  if (typeof el.getAttribute === 'function') {
    try {
      const attr = el.getAttribute('contenteditable');
      if (typeof attr === 'string') return isEditableContentMode(attr);
    } catch {
      // Restricted or synthetic targets may reject getAttribute.
    }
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
  if (!target || typeof target !== 'object' || Array.isArray(target)) return false;
  try {
    const raw = target as TargetLike;
    const el =
      raw.nodeType === 3 &&
      raw.parentElement &&
      typeof raw.parentElement === 'object' &&
      !Array.isArray(raw.parentElement)
        ? (raw.parentElement as TargetLike)
        : raw;
    if (isContentEditableLike(el)) return true;
    if (hasEditableAriaRole(el)) return true;
    if (typeof el.tagName !== 'string') return false;
    const tag = el.tagName.toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
    if (tag !== 'INPUT') return false;
    let rawType: string | null = typeof el.type === 'string' ? el.type : null;
    if (rawType === null && typeof el.getAttribute === 'function') {
      try {
        const attrType = el.getAttribute('type');
        if (typeof attrType === 'string') rawType = attrType;
      } catch {
        // Ignore restricted attribute lookup.
      }
    }
    const inputType = rawType !== null ? rawType.trim().toLowerCase() : 'text';
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  } catch {
    return false;
  }
}

function hasEditableActiveElement(root: KeyboardGuardDocumentLike): boolean {
  try {
    let active: unknown = root.activeElement;
    for (let depth = 0; depth < MAX_SHADOW_ACTIVE_DEPTH && active; depth++) {
      if (isEditableElement(active)) return true;
      if (typeof active !== 'object' || Array.isArray(active)) break;
      const shadow = (
        active as { readonly shadowRoot?: { readonly activeElement?: unknown } | null }
      ).shadowRoot;
      if (!shadow || typeof shadow !== 'object' || Array.isArray(shadow)) break;
      const next = shadow.activeElement;
      if (!next || next === active) break;
      active = next;
    }
  } catch {
    // Ignore restricted or throwing document.activeElement / shadowRoot stubs.
  }
  return false;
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
  if (targetOrEvent && typeof targetOrEvent === 'object' && !Array.isArray(targetOrEvent)) {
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
  if (root && typeof root === 'object' && !Array.isArray(root)) {
    if (hasEditableActiveElement(root)) return true;
  }
  return false;
}

/** True when any modal `<dialog open>` or visible `[aria-modal="true"]:not([hidden])` is displayed in `doc`. */
export function hasOpenModalDialog(doc?: KeyboardGuardDocumentLike | null): boolean {
  const root = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!root || typeof root !== 'object' || Array.isArray(root)) return false;
  if (typeof root.querySelector !== 'function') return false;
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

/** True when Clean View is active via `html.aw-clean`, `body.aw-clean`, `.aw-ui.aw-clean`, or `.aw-clean`. */
export function isCleanViewActive(doc?: KeyboardGuardDocumentLike | null): boolean {
  const root = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (!root || typeof root !== 'object' || Array.isArray(root)) return false;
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
  try {
    if (
      typeof root.body?.classList?.contains === 'function' &&
      root.body.classList.contains('aw-clean')
    ) {
      return true;
    }
  } catch {
    // Ignore body.classList lookup failures on incomplete test document stubs.
  }
  if (typeof root.querySelector !== 'function') return false;
  try {
    if (root.querySelector('.aw-ui.aw-clean') != null) return true;
  } catch {
    // Continue checking generic .aw-clean selector if compound selector throws on a stub.
  }
  try {
    return root.querySelector('.aw-clean') != null;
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
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return false;
  try {
    if (ev.defaultPrevented || ev.repeat || ev.isComposing || ev.keyCode === 229) return false;
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return false;
    if (ev.key !== 'Escape' && ev.code !== 'Escape') return false;
  } catch {
    return false;
  }
  if (isEditableKeyTarget(ev, doc)) return false;
  if (hasOpenModalDialog(doc)) return false;
  if (isCleanViewActive(doc)) return false;
  return true;
}

const MAC_KEY_PLATFORM_RE = /mac|iphone|ipad|ipod|darwin/i;

export interface ShortcutNavigatorLike {
  readonly platform?: string;
  readonly userAgent?: string;
  readonly userAgentData?: { readonly platform?: string } | null;
}

/** Returns `true` when the active device uses an Apple keyboard (`Option ⌥` / `Command ⌘`). */
export function isAppleKeyboardPlatform(nav?: ShortcutNavigatorLike | null): boolean {
  const target =
    nav !== undefined
      ? nav
      : typeof navigator !== 'undefined'
        ? (navigator as unknown as ShortcutNavigatorLike)
        : null;
  if (!target || typeof target !== 'object') return false;
  try {
    const chPlatform = target.userAgentData?.platform;
    if (typeof chPlatform === 'string' && chPlatform.length > 0) {
      return MAC_KEY_PLATFORM_RE.test(chPlatform);
    }
  } catch {
    // Ignore restricted userAgentData getters.
  }
  try {
    if (typeof target.platform === 'string' && MAC_KEY_PLATFORM_RE.test(target.platform)) {
      return true;
    }
  } catch {
    // Ignore restricted platform getters.
  }
  try {
    if (typeof target.userAgent === 'string' && MAC_KEY_PLATFORM_RE.test(target.userAgent)) {
      return true;
    }
  } catch {
    // Ignore restricted userAgent getters.
  }
  return false;
}

/**
 * Localizes modifier labels inside visible shortcut strings for the active keyboard platform
 * (`Alt+Shift+D` -> `⌥ Option+Shift+D` on macOS; unchanged on Windows/Linux).
 * Keep `aria-keyshortcuts` canonical per WAI-ARIA 1.2 and use this helper for visible labels/titles.
 */
export function localizeShortcutLabel(
  shortcut: string,
  nav?: ShortcutNavigatorLike | null,
): string {
  if (typeof shortcut !== 'string' || shortcut.length === 0) return '';
  if (!isAppleKeyboardPlatform(nav)) return shortcut;
  return shortcut
    .split(' · ')
    .map((seg) =>
      seg
        .split('+')
        .map((part) => {
          const t = part.trim();
          if (t === 'Alt') return '⌥ Option';
          if (t === 'Ctrl' || t === 'Control') return '⌃ Control';
          if (t === 'Meta' || t === 'Cmd' || t === 'Command') return '⌘ Command';
          return part;
        })
        .join('+'),
    )
    .join(' · ');
}
