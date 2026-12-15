// ?flags=sky-riders (Refs #2786):
// Enables procedural Ring-Crested Sky-Rider flycycle patrols
// (`SkyRidersPass`, order 236) with live `prefers-reduced-motion` and config bridging
// behind a lazy import so bare `/` boots incur zero extra cold-boot JS or GPU cost.
import { obs } from '@arcward/obs';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { SkyRidersController } from '../sky-riders/boot.ts';

export const SKY_RIDERS_FLAG = 'sky-riders';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardSkyRidersPort' }],
} as const;

const flag: FeatureFlag = {
  name: SKY_RIDERS_FLAG,
  task: 'feat-render-sky-riders',
  hub: {
    label: 'Sky Riders',
    milestone: 'other',
    description:
      'Distant high-altitude patrol gliders and orbital skiffs cruising along sunlit ring corridors.',
  },
  turnsOn: 'Ring-Crested Sky-Rider flycycle patrols banking across habitable skies',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardSkyRidersPort');

    let stopped = false;
    let controller: SkyRidersController | undefined;

    void import('../sky-riders/boot.ts')
      .then(({ attachSkyRiders }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachSkyRiders(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.sky-riders.boot' });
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
