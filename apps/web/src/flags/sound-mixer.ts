// ?flags=sound-mixer — Interactive Live Soundscape & Acoustic Mixer.
// Cold-boot-diet safe: zero static value imports from heavy packages; lazy-loads on opt-in only.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SoundMixerController } from '../sound-mixer/boot.ts';

/** Canonical query flag enabling the interactive soundscape & acoustic mixer (`?flags=sound-mixer`). */
export const SOUND_MIXER_FLAG = 'sound-mixer';

function safeObsError(err: unknown, source: string): void {
  try {
    obs.error(err, { source });
  } catch {
    // Telemetry errors must never break flag teardown.
  }
}

const flag: FeatureFlag = {
  name: SOUND_MIXER_FLAG,
  task: 'feat-web-sound-mixer',
  hub: {
    label: 'Sound Mixer',
    milestone: 'other',
    description:
      'Sound Mixer v3: interactive category mixer, 5 acoustic presets & live habitat/Option B acoustic status (Alt+Shift+4).',
  },
  defaultEnabled: true,
  turnsOn:
    'Interactive live soundscape & acoustic mixer with per-bus sliders, mono fold-down, 1-click mute & acoustic environment badge (Alt+Shift+4)',
  apply(app) {
    let stopped = false;
    let ctrl: SoundMixerController | null = null;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(SOUND_MIXER_FLAG);

    void import('../sound-mixer/boot.ts')
      .then(({ attachSoundMixer }) => {
        if (stopped) return;
        ctrl = attachSoundMixer(app, { mountTrigger: explicit });
      })
      .catch((err: unknown) => {
        if (!stopped) safeObsError(err, 'sound-mixer-flag');
      });

    return () => {
      if (stopped) return;
      stopped = true;
      const active = ctrl;
      ctrl = null;
      try {
        active?.stop();
      } catch {
        // Isolate teardown errors.
      }
    };
  },
};

export default flag;
