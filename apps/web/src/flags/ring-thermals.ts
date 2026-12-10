// ?flags=ring-thermals (task sim-ring-thermals, Refs #173):
// Enables ringworld-native thermal physics (terminator penumbra surfing, builder spire
// uplifts, rim-cascade & waterfall mist plumes) and the dormant lift-variometer HUD pill
// (KeyL toggle) behind a lazy dynamic import so default page startup pays zero bundle bytes
// and zero CPU cost.
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { RingThermalsController } from '../thermals/boot.ts';

export const RING_THERMALS_FLAG = 'ring-thermals';

const flag: FeatureFlag = {
  name: RING_THERMALS_FLAG,
  task: 'sim-ring-thermals',
  defaultEnabled: true,
  turnsOn:
    'Ringworld thermal physics (terminator surfing, spire uplifts, rim cascades) and lift-variometer HUD (KeyL)',
  apply(app) {
    if (!app.spec) return undefined;
    let stopped = false;
    let controller: RingThermalsController | undefined;

    void import('../thermals/boot.ts').then(
      ({ attachRingThermals }) => {
        if (stopped) return;
        controller = attachRingThermals(app, { progressiveInit: true });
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
