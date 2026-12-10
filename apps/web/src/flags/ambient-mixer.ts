// ?flags=ambient-mixer (#2330, docs/tasks/feat-ringworld-exploration-pack.md):
// Lazy-loaded 5-stem environmental gain mixer (Wind/Water/Fauna/Chimes/Glider) with Solo/Mute (Alt+Shift+]).
// Zero bytes loaded on bare `/`; zero edits to shared registry files.
import { obs } from '@arcward/obs';
import type { AmbientMixerController } from '../ambient-mixer/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const AMBIENT_MIXER_FLAG = 'ambient-mixer';

const flag: FeatureFlag = {
  name: AMBIENT_MIXER_FLAG,
  task: 'feat-ringworld-exploration-pack',
  turnsOn:
    'Live 5-stem environmental audio mixer (Wind, Water, Fauna, Chimes, Glider) with gain sliders, Solo/Mute & Reset (Alt+Shift+])',
  apply(app) {
    let stopped = false;
    let controller: AmbientMixerController | undefined;

    void import('../ambient-mixer/boot.ts')
      .then(({ attachAmbientMixer }) => {
        if (stopped) return;
        const mounted = attachAmbientMixer(app);
        if (stopped) {
          mounted.stop();
          return;
        }
        controller = mounted;
      })
      .catch((err: unknown) => {
        if (!stopped) {
          obs.error(err, { kind: 'flags.ambient-mixer.boot' });
        }
      });

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
