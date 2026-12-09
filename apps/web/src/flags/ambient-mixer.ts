// ?flags=ambient-mixer (Refs #1844):
// Enables the 7-channel Ringworld Soundscape & Ambient Mixer (`Shift+A`, curated presets,
// Mute/Solo routing, private localStorage persistence) behind a lazy dynamic import so bare `/`
// pays zero bundle bytes and zero CPU cost.

import type { AmbientMixerController } from '../ambient-mixer/boot.ts';
import { AMBIENT_MIXER_FLAG } from '../ambient-mixer/state.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export { AMBIENT_MIXER_FLAG };

const flag: FeatureFlag = {
  name: AMBIENT_MIXER_FLAG,
  task: 'feat-ring-ambient-mixer',
  turnsOn:
    '7-channel Ringworld soundscape & ambient mixer with Solo/Mute and acoustic presets (Shift+A)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: AmbientMixerController | undefined;

    void import('../ambient-mixer/boot.ts').then(
      ({ attachAmbientMixer }) => {
        if (stopped) return;
        controller = attachAmbientMixer(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks game boot.
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
