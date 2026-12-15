// ?flags=rim-spires (Refs #736):
// Enables Great Ring 1,600 km rim-wall containment buttresses, jagged spill-mountain
// spires & stratospheric cloud-shelf caps (`RimSpiresPass`) behind a lazy import (0 cost on bare `/`).
import { obs } from '@arcward/obs';
import type { RimSpiresController } from '../rim-spires/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const RIM_SPIRES_FLAG = 'rim-spires';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardRimSpiresPort' }],
} as const;

const flag: FeatureFlag = {
  name: RIM_SPIRES_FLAG,
  task: 'feat-render-rim-spires',
  hub: {
    label: 'Rim Spires',
    milestone: 'other',
    description:
      'Colossal rim-wall structural spires & atmospheric tether towers rising along distant horizon flanks.',
  },
  turnsOn:
    'Great Ring 1,600 km rim-wall containment buttresses, dredged spill-mountain spires & cloud caps',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardRimSpiresPort');

    let stopped = false;
    let controller: RimSpiresController | undefined;

    void import('../rim-spires/boot.ts')
      .then(({ attachRimSpires }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachRimSpires(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.rim-spires.boot' });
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
