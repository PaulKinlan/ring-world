// ?flags=rim-launch-plumes (Refs #1394, Refs #2219):
// Enables M6 Rim-Port Spinward Launch Plumes & Orbital Ascent Contrails
// (`RimLaunchPlumesPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import type { RimLaunchPlumesController } from '../rim-launch-plumes/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const RIM_LAUNCH_PLUMES_FLAG = 'rim-launch-plumes';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardRimLaunchPlumesPort' }],
} as const;

const flag: FeatureFlag = {
  name: RIM_LAUNCH_PLUMES_FLAG,
  task: 'feat-render-rim-launch-plumes',
  turnsOn: 'M6 Rim-Port spinward spacecraft launch plumes & high-altitude orbital ascent contrails',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardRimLaunchPlumesPort');

    let stopped = false;
    let controller: RimLaunchPlumesController | undefined;

    void import('../rim-launch-plumes/boot.ts')
      .then(({ attachRimLaunchPlumes }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachRimLaunchPlumes(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.rim-launch-plumes.boot' });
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
