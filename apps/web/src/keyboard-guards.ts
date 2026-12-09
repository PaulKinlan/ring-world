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
  readonly isContentEditable?: unknown;
  readonly contentEditable?: unknown;
  readonly tagName?: unknown;
  readonly type?: unknown;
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

/** True when `target` is a text-entry control or `contentEditable` region. */
export function isEditableKeyTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const raw = target as TargetLike;
  const el =
    raw.nodeType === 3 && raw.parentElement && typeof raw.parentElement === 'object'
      ? (raw.parentElement as TargetLike)
      : raw;
  if (isContentEditableLike(el)) return true;
  if (typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const inputType = typeof el.type === 'string' ? el.type.trim().toLowerCase() : 'text';
  return !NON_TEXT_INPUT_TYPES.has(inputType);
}

/** True when any modal `<dialog open>` is currently displayed in `doc`. */
export function hasOpenModalDialog(doc?: Pick<Document, 'querySelector'> | null): boolean {
  const root = doc ?? (typeof document !== 'undefined' ? document : undefined);
  if (typeof root?.querySelector !== 'function') return false;
  try {
    return root.querySelector('dialog[open]') != null;
  } catch {
    return false;
  }
}
