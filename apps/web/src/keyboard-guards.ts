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

/** True when `target` is a text-entry control or `contentEditable` region. */
export function isEditableKeyTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    isContentEditable?: unknown;
    tagName?: unknown;
    type?: unknown;
  };
  if (el.isContentEditable === true) return true;
  if (typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag !== 'INPUT') return false;
  const inputType = typeof el.type === 'string' ? el.type.toLowerCase() : 'text';
  return !NON_TEXT_INPUT_TYPES.has(inputType);
}

/** True when any modal `<dialog open>` is currently displayed in `doc`. */
export function hasOpenModalDialog(doc?: Pick<Document, 'querySelector'> | null): boolean {
  const root = doc ?? (typeof document !== 'undefined' ? document : undefined);
  return typeof root?.querySelector === 'function' && root.querySelector('dialog[open]') !== null;
}
