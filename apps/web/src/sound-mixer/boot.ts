// Interactive Live Soundscape & Acoustic Mixer (`?flags=sound-mixer`).
// Zero `innerHTML`, WCAG 2.2 AA (>= 4.5:1), `#5106`-clean CSS, right-rail zero-overlap dock
// (`top: 112px; right: 14px`, clearing `.aw-lock-hint` center, Share/Saved, `live-presence`,
// and `ring-minimap`), collision-free `Alt+Shift+4` (`Digit4`), capture-phase `Escape`,
// localStorage persistence, live AudioDirector & a11y-settings sync, and full idempotent `stop()`.
import type { App } from '../app.ts';
import { createSoundMixerController } from './boot/controller.ts';
import type { AttachSoundMixerOptions, SoundMixerController } from './boot/types.ts';

export { SOUND_MIXER_CSS } from './boot/styles.ts';
export type { AttachSoundMixerOptions, SoundMixerController } from './boot/types.ts';

/**
 * Attaches the `?flags=sound-mixer` interactive soundscape & acoustic mixer controller.
 */
export function attachSoundMixer(
  app: App,
  opts: AttachSoundMixerOptions | null = {},
): SoundMixerController {
  return createSoundMixerController(app, opts);
}
