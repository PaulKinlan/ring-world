// Digging hotkey guard shared by lazy `bare-launchers.ts` and `digging/boot.ts` (`#6403`).
// Separated from `bare-launcher-flags.ts` so `wire.ts` keeps `keyboard-guards.ts` off `boot-shell`.
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

/** Primary conflict-free digging hotkey: unshifted carves at gaze; Shift+Q toggles HUD panel. */
export const DIG_HOTKEY_CODE = 'KeyQ';

/**
 * Guards `KeyQ` / `Shift+Q` against modifiers (`Ctrl`/`Meta`/`Alt`), key-repeat, editable text
 * controls, open modal `<dialog>`s, and `.aw-clean` screenshot/presentation mode.
 */
export function shouldIgnoreDiggingHotkey(e: KeyboardEvent, doc: Document): boolean {
  if (e.defaultPrevented || e.repeat || e.isComposing || e.keyCode === 229) return true;
  if (e.ctrlKey || e.metaKey || e.altKey) return true;
  if (e.code !== DIG_HOTKEY_CODE) return true;
  let pathTarget: EventTarget | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0] ?? undefined;
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target) || isEditableKeyTarget(doc?.activeElement)) {
    return true;
  }
  if (hasOpenModalDialog(doc)) return true;
  if (
    doc?.documentElement?.classList?.contains('aw-clean') ||
    doc?.body?.classList?.contains('aw-clean')
  ) {
    return true;
  }
  if (typeof doc?.querySelector === 'function') {
    try {
      if (
        doc.querySelector('[aria-modal="true"]:not([hidden])') !== null ||
        doc.querySelector('.aw-ui.aw-clean') !== null
      ) {
        return true;
      }
    } catch {
      return false;
    }
  }
  return false;
}
