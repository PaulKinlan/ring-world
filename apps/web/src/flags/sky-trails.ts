// ?flags=sky-trails (Refs #736):
// Enables high-altitude orbital cargo contrails & Sky-Glider vapor arcs curving along
// the Arch behind a lazy import so bare `/` boots incur zero bundle/GPU cost (Alt+Shift+L).
import { obs } from '@arcward/obs';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { SkyTrailsController } from '../sky-trails/boot.ts';

export const SKY_TRAILS_FLAG = 'sky-trails';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardSkyTrailsPort' }],
} as const;

const flag: FeatureFlag = {
  name: SKY_TRAILS_FLAG,
  task: 'ui-craft',
  turnsOn: 'Orbital cargo contrails & Sky-Glider vapor arcs curving along the Arch (Alt+Shift+L)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardSkyTrailsPort');

    let stopped = false;
    let controller: SkyTrailsController | undefined;

    void import('../sky-trails/boot.ts')
      .then(({ attachSkyTrails }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachSkyTrails(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.sky-trails.boot' });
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
