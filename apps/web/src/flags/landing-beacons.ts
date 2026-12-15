// ?flags=landing-beacons (Refs #331, #1115):
// Enables terrain flatness landing-zone beacons, approach glide-slope HUD, and Shift+D
// beacon lock behind a lazy import so default bare `/` boots incur zero bundle/GPU cost.
import type { LandingBeaconsController } from '../landing-beacons/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const LANDING_BEACONS_FLAG = 'landing-beacons';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardLandingBeaconsPort' }],
} as const;

const flag: FeatureFlag = {
  name: LANDING_BEACONS_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Landing Beacons',
    milestone: 'other',
    description:
      'Illuminated ground & harbour landing beacons guiding dusk and night flight approaches.',
  },
  turnsOn:
    'Terrain flatness landing-zone beacons, approach glide-slope HUD, and sky-visible pad pillars (Shift+D)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardLandingBeaconsPort');

    let stopped = false;
    let controller: LandingBeaconsController | undefined;

    void import('../landing-beacons/boot.ts')
      .then(({ attachLandingBeacons }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachLandingBeacons(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch(() => {
        closeBootPortQuietly(renderPort);
      });

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
