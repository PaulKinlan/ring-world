// ?flags=sound-mixer — Interactive Live Soundscape & Acoustic Mixer.
// Cold-boot-diet safe: zero static value imports from heavy packages; lazy-loads on opt-in only.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SoundMixerController } from '../sound-mixer/boot.ts';

/** Canonical query flag enabling the interactive soundscape & acoustic mixer (`?flags=sound-mixer`). */
export const SOUND_MIXER_FLAG = 'sound-mixer';

const flag: FeatureFlag = {
  name: SOUND_MIXER_FLAG,
  task: 'feat-web-sound-mixer',
  turnsOn:
    'Interactive live soundscape & acoustic mixer with per-bus sliders, mono fold-down, 1-click mute & acoustic environment badge (Alt+Shift+4)',
  apply(app) {
    let stopped = false;
    let ctrl: SoundMixerController | null = null;

    void import('../sound-mixer/boot.ts')
      .then(({ attachSoundMixer }) => {
        if (stopped) return;
        ctrl = attachSoundMixer(app);
      })
      .catch((err: unknown) => {
        obs.error(err, { source: 'sound-mixer-flag' });
      });

    return () => {
      stopped = true;
      ctrl?.stop();
      ctrl = null;
    };
  },
};

export default flag;
