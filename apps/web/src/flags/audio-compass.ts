// ?flags=audio-compass (`docs/design/30-accessibility.md`):
// Spatial Audio Compass cardinal ear-cons, stereo-panned "Ping Nearest Landmark" bell,
// and WCAG-calm airborne glide variometer behind collision-free `Alt+Shift+8`.
// Cold-boot-diet safe: zero static value imports of heavy workspace packages.
import type { AudioCompassController } from '../audio-compass/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const AUDIO_COMPASS_FLAG = 'audio-compass';

const flag: FeatureFlag = {
  name: AUDIO_COMPASS_FLAG,
  task: 'audio-compass',
  hub: {
    label: 'Audio Compass',
    milestone: 'other',
    description:
      'Audio Compass v7: directional spatial sound radar, 26+-generator soundscape profiles & Copy Acoustic Snapshot (Alt+Shift+8).',
  },
  turnsOn:
    'Spatial Audio Compass cardinal ear-cons, stereo landmark ping bell & airborne glide variometer (Alt+Shift+8)',
  apply(app) {
    let stopped = false;
    let controller: AudioCompassController | undefined;

    void import('../audio-compass/boot.ts').then(
      ({ attachAudioCompass }) => {
        if (stopped) return;
        controller = attachAudioCompass(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      }
    };
  },
};

export default flag;
