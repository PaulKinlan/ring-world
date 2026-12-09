// audio-ambience (docs/tasks/audio-ambience.md): procedural wind, thin-air fade, shelter and
// submersion muffling, and shoreline water ambience in an AudioWorklet behind
// `?flags=audio-ambience`. Starts strictly on the first user gesture (docs/design/31-onboarding.md)
// and leaves default page audio unchanged when the flag is absent.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { createAudioGestureUnlock } from '../audio/gesture-unlock.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export { computeSlabThicknessM } from '../audio/slab.ts';

const flag: FeatureFlag = {
  name: 'audio-ambience',
  task: 'audio-ambience',
  turnsOn:
    'procedural AudioWorklet wind, thin-air attenuation, submersion muffling, and shoreline water ambience',
  apply(app: App) {
    if (typeof window === 'undefined' || typeof AudioContext === 'undefined') return undefined;

    let stopped = false;
    let teardown: (() => void) | undefined;
    const gesture = createAudioGestureUnlock('flag.audio-ambience');

    void import('../audio/ambience-boot.ts')
      .then(({ attachAudioAmbience }) => {
        if (stopped) return;
        teardown = attachAudioAmbience(app, gesture);
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { where: 'flag.audio-ambience' });
        gesture.dispose();
      });

    return () => {
      if (stopped) return;
      stopped = true;
      const run = teardown;
      teardown = undefined;
      run?.();
      gesture.dispose();
    };
  },
};

export default flag;
