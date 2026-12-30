interface EditableTargetLike {
  isContentEditable?: unknown;
  tagName?: unknown;
  getAttribute?(name: string): unknown;
}

const EDITABLE_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
const EDITABLE_ROLES = new Set(['textbox', 'searchbox', 'combobox']);

export function isEditable(t: EventTarget | null | undefined): boolean {
  if (!t || typeof t !== 'object') return false;
  const el = t as EditableTargetLike;
  if (el.isContentEditable === true) return true;
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (EDITABLE_TAGS.has(tag)) return true;
  if (typeof el.getAttribute === 'function') {
    try {
      const ce = el.getAttribute('contenteditable');
      if (typeof ce === 'string') {
        const norm = ce.trim().toLowerCase();
        if (norm === '' || norm === 'true' || norm === 'plaintext-only') return true;
      }
      const role = el.getAttribute('role');
      if (typeof role === 'string' && EDITABLE_ROLES.has(role.trim().toLowerCase())) return true;
    } catch {
      return false;
    }
  }
  return false;
}

export const isMetaEvent = (e: KeyboardEvent): boolean =>
  e.key === 'Meta' || e.code === 'MetaLeft' || e.code === 'MetaRight';

/**
 * Shift makes a page shortcut of the survey and fly keys, unless a one-handed layout has claimed the
 * key and its run key is held: then the player is running and surveying (#7565).
 */
export const isShiftChord = (
  e: KeyboardEvent,
  claimed: boolean | undefined,
  running: boolean,
): boolean => e.shiftKey && !(claimed && running);

/** Native chords bypass bindings, including repeats. Observe a bare modifier's
 * binding (temporary unlock or crouch) without cancelling browser defaults. */
export function keyPolicy(e: KeyboardEvent): 'native' | 'observe' | 'bind' {
  // AltGraph can arrive as right Alt or Ctrl+Alt. It must not release the pointer.
  if (e.metaKey || e.key === 'AltGraph' || e.getModifierState?.('AltGraph')) return 'native';
  const alt = e.code === 'AltLeft' || e.code === 'AltRight';
  const ctrl = e.code === 'ControlLeft' || e.code === 'ControlRight';
  if ((e.ctrlKey && !ctrl) || (e.altKey && !alt)) return 'native';
  if (alt || ctrl) return e.repeat || e.shiftKey ? 'native' : 'observe';
  return 'bind';
}
