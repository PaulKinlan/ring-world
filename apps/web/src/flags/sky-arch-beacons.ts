// ?flags=sky-arch-beacons (task sky-arch-beacons, #170):
// Enables subtle ring-wide player presence beacons, sky-arch constellations, opt-in privacy
// controls (defaulting to 'stealth'), and Explore-mode jump-to-sector behind a lazy dynamic
// import so default page startup adds zero bundle bytes and zero CPU cost.
import type { SkyArchBeaconsController } from '../presence/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SKY_ARCH_BEACONS_FLAG = 'sky-arch-beacons';

const flag: FeatureFlag = {
  name: SKY_ARCH_BEACONS_FLAG,
  task: 'sky-arch-beacons',
  defaultEnabled: true,
  turnsOn:
    'Ring-wide player presence beacons, sky-arch constellations, and opt-in privacy controls (KeyU)',
  apply(app) {
    if (!app.spec) return;
    let stopped = false;
    let controller: SkyArchBeaconsController | undefined;

    void import('../presence/boot.ts').then(
      ({ attachSkyArchBeacons }) => {
        if (stopped) return;
        controller = attachSkyArchBeacons(app);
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
