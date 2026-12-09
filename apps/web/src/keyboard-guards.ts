// Shared lightweight DOM keyboard guards reused across web overlays and feature flags
// so shortcuts never fire inside open modal dialogs or editable text controls.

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

interface TargetLike {
  readonly nodeType?: unknown;
  readonly parentElement?: unknown;
  readonly shadowRoot?: unknown;
  readonly isContentEditable?: unknown;
  readonly contentEditable?: unknown;
  readonly tagName?: unknown;
  readonly type?: unknown;
}

const MAX_SHADOW_DEPTH = 8;

function resolveTextElement(node: TargetLike): TargetLike {
  return node.nodeType === 3 && node.parentElement && typeof node.parentElement === 'object'
    ? (node.parentElement as TargetLike)
    : node;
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

/** True when `target` is a text-entry control or `contentEditable` region (piercing open shadow roots). */
export function isEditableKeyTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  let el = resolveTextElement(target as TargetLike);
  for (let depth = 0; depth < MAX_SHADOW_DEPTH; depth++) {
    const shadow = el.shadowRoot;
    if (!shadow || typeof shadow !== 'object') break;
    const inner = (shadow as { activeElement?: unknown }).activeElement;
    if (!inner || typeof inner !== 'object' || inner === el) break;
    el = resolveTextElement(inner as TargetLike);
  }
  if (isContentEditableLike(el)) return true;
  if (typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const inputType = typeof el.type === 'string' ? el.type.trim().toLowerCase() : 'text';
  return !NON_TEXT_INPUT_TYPES.has(inputType);
}

/** True when any modal `<dialog open>` or visible `[aria-modal="true"]` overlay is displayed in `doc`. */
export function hasOpenModalDialog(doc?: Pick<Document, 'querySelector'> | null): boolean {
  const root = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (typeof root?.querySelector !== 'function') return false;
  try {
    if (root.querySelector('dialog[open]') != null) return true;
    return root.querySelector('[aria-modal="true"]:not([hidden])') != null;
  } catch {
    return false;
  }
}

export interface KeyEventLike {
  readonly isComposing?: unknown;
  readonly keyCode?: unknown;
  readonly target?: EventTarget | null;
  composedPath?: () => EventTarget[];
}

/**
 * True when a keyboard event should be ignored by global shortcuts: IME composition
 * (`isComposing` / `keyCode === 229`), editable controls (including Shadow DOM targets via
 * `composedPath()[0]` or retargeted hosts), or an open modal dialog / ARIA modal.
 */
export function shouldIgnoreKeyEvent(
  event: KeyEventLike | null | undefined,
  doc?: (Pick<Document, 'querySelector'> & { readonly activeElement?: EventTarget | null }) | null,
  host?: { contains?: (other: EventTarget | null) => boolean } | null,
): boolean {
  if (!event || typeof event !== 'object') return false;
  if (event.isComposing === true || event.keyCode === 229) return true;
  if (typeof host?.contains === 'function' && host.contains(event.target ?? null)) {
    return false;
  }
  const path = typeof event.composedPath === 'function' ? event.composedPath() : undefined;
  const rawTarget = Array.isArray(path) && path.length > 0 ? path[0] : event.target;
  if (isEditableKeyTarget(rawTarget)) return true;
  if (rawTarget !== event.target && isEditableKeyTarget(event.target)) return true;
  if (doc && typeof doc === 'object' && isEditableKeyTarget(doc.activeElement)) return true;
  return hasOpenModalDialog(doc);
}
