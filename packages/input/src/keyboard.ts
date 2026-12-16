export const isMetaEvent = (e: KeyboardEvent): boolean =>
  e.key === 'Meta' || e.code === 'MetaLeft' || e.code === 'MetaRight';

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
