// ?flags=ambient-mixer — deprecated compatibility alias for `?flags=sound-mixer` (#2330, #6568).
// Cold-boot-diet safe: zero static value imports from heavy packages; lazy-loads `sound-mixer` only.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SoundMixerController } from '../sound-mixer/boot.ts';
import { SOUND_MIXER_FLAG } from './sound-mixer.ts';

/** Deprecated query flag alias retained for existing `?flags=ambient-mixer` links. */
export const AMBIENT_MIXER_FLAG = 'ambient-mixer';

function hasSoundMixerFlag(app: Parameters<NonNullable<FeatureFlag['apply']>>[0]): boolean {
  return (
    (Array.isArray(app.flags) && app.flags.includes(SOUND_MIXER_FLAG)) ||
    (Array.isArray(app.address?.flags) && app.address.flags.includes(SOUND_MIXER_FLAG))
  );
}

const flag: FeatureFlag = {
  name: AMBIENT_MIXER_FLAG,
  task: 'feat-web-sound-mixer',
  stage: 'deprecated',
  ownerIssue: 6568,
  turnsOn:
    'Deprecated alias for sound-mixer (interactive live soundscape & acoustic mixer, Alt+Shift+4)',
  apply(app) {
    if (hasSoundMixerFlag(app)) return undefined;
    let stopped = false;
    let controller: SoundMixerController | null = null;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(AMBIENT_MIXER_FLAG);

    void import('../sound-mixer/boot.ts')
      .then(({ attachSoundMixer }) => {
        if (stopped || hasSoundMixerFlag(app)) return;
        const mounted = attachSoundMixer(app, { mountTrigger: explicit });
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        if (!stopped) {
          try {
            obs.error(err, { kind: 'flags.ambient-mixer.boot' });
          } catch {
            // Telemetry errors must never break flag teardown.
          }
        }
      });

    return () => {
      if (stopped) return;
      stopped = true;
      const active = controller;
      controller = null;
      try {
        active?.stop();
      } catch {
        // Isolate teardown errors.
      }
    };
  },
};

export default flag;
