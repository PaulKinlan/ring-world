// ?flags=arch-sunbeams (Refs #736):
// Enables volumetric crepuscular light shafts angling from the Ringworld star vector and the
// accessible Alt+Shift+B pill HUD behind a lazy import (0 bundle/GPU cost on bare /).
import { obs } from '@arcward/obs';
import type { ArchSunbeamsController } from '../arch-sunbeams/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const ARCH_SUNBEAMS_FLAG = 'arch-sunbeams';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardArchSunbeamsPort' }],
} as const;

const flag: FeatureFlag = {
  name: ARCH_SUNBEAMS_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Arch Sunbeams',
    milestone: 'other',
    description:
      'High-altitude orbital arch sunbeams piercing cloud layers along the spinward horizon.',
  },
  turnsOn:
    'Volumetric crepuscular sunbeams & terminator light shafts along the Ringworld star vector (Alt+Shift+B)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardArchSunbeamsPort');

    let stopped = false;
    let controller: ArchSunbeamsController | undefined;

    void import('../arch-sunbeams/boot.ts')
      .then(({ attachArchSunbeams }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachArchSunbeams(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.arch-sunbeams.boot' });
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
