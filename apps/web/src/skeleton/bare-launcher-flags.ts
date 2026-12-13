// Lightweight constant & type definitions for bare-`/` lazy feature launchers so `wire.ts`
// keeps `bare-launchers.ts` (14.6 kB min) off the initial HTML preload graph (#5374).
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { DEFAULT_FLAGS_BY_GROUP } from './default-flags.ts';

/**
 * Worker-side flags enabled on bare `/` (when HUD is active and not opted out via `no-<flag>` /
 * `-<flag>`) so lazy-launched Dig, Draw, Build, and Craft have live 0-draw idle worker passes
 * ready the instant the user clicks a launcher, while loading zero main-thread feature JS at boot.
 */
export const BARE_ROOT_LAZY_WORKER_FLAGS: readonly string[] =
  DEFAULT_FLAGS_BY_GROUP['bare-root-lazy'];

export const BARE_LAUNCHER_IDS = [
  'flight-autopilot',
  'craft',
  'digging',
  'world-markings',
  'building',
] as const;

export type BareLauncherId = (typeof BARE_LAUNCHER_IDS)[number];

export type BareAutopilotQuickMode =
  | 'panel'
  | 'cruise'
  | 'tour'
  | 'terrain-follow'
  | 'orbital-climb';

export type BareRenderPortToken =
  | '__arcwardDiggingRenderPort'
  | '__arcwardWorldMarkingsPort'
  | '__arcwardBuildingRenderPort'
  | '__arcwardModelsPort';

export type BareSimPortToken = '__arcwardDiggingSimPort';

/** Primary conflict-free digging hotkey: unshifted carves at gaze; Shift+Q toggles HUD panel. */
export const DIG_HOTKEY_CODE = 'KeyQ';

/**
 * Guards `KeyQ` / `Shift+Q` against modifiers (`Ctrl`/`Meta`/`Alt`), key-repeat, editable text
 * controls, open modal `<dialog>`s, and `.aw-clean` screenshot/presentation mode.
 * Lives in `boot-shell` so bare `/` and lazy `digging/boot.ts` share it without pulling `lazy-shared`.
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
