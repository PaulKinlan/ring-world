// ?flags=echo-stones (task audio-echo-stones, #193):
// Enables procedural Resonance Echo-Stones with 4 resonant timbres × 6 harmonic cadences,
// closed Tier 1 builder-phrase captions, strict press-to-play default (opt-in auto-play),
// directional visual cues, private per-ring OPFS/IDB persistence, and KeyN composer modal.
// Heavy code stays behind a dynamic import so default pages add zero bytes and zero CPU.
import type { EchoStonesController } from '../echo-stones/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const ECHO_STONES_FLAG = 'echo-stones';

const flag: FeatureFlag = {
  name: ECHO_STONES_FLAG,
  task: 'audio-echo-stones',
  turnsOn:
    'Procedural Resonance Echo-Stones with harmonic/formant motifs, Tier 1 captions, press-to-play default, and OPFS persistence (KeyN)',
  apply(app) {
    if (!app.spec) return;
    let stopped = false;
    let controller: EchoStonesController | undefined;

    void import('../echo-stones/boot.ts').then(
      ({ attachEchoStones }) => {
        if (stopped) return;
        controller = attachEchoStones(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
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
