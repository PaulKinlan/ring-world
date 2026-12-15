// ?flags=rim-aurora (Refs #736):
// Enables Ringworld magnetospheric rim-aurora curtains, eclipse/twilight geomagnetic activity,
// and the accessible Alt+Shift+A pill HUD behind a lazy import (0 bytes/GPU on bare /).
import { obs } from '@arcward/obs';
import type { RimAuroraController } from '../rim-aurora/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const RIM_AURORA_FLAG = 'rim-aurora';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardRimAuroraPort' }],
} as const;

const flag: FeatureFlag = {
  name: RIM_AURORA_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Rim Aurora',
    milestone: 'other',
    description:
      'Nocturnal orbital rim aurora curtains & geomagnetic glow across high-latitude night skies.',
  },
  turnsOn:
    'High-altitude magnetospheric aurora curtains arcing above Ringworld rimwalls (Alt+Shift+A)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardRimAuroraPort');

    let stopped = false;
    let controller: RimAuroraController | undefined;

    void import('../rim-aurora/boot.ts')
      .then(({ attachRimAurora }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachRimAurora(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.rim-aurora.boot' });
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
