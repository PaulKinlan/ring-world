// ?flags=space-tethers (Refs #736):
// Enables towering orbital space-elevator tethers & ascending/descending climber light-pods
// (`SpaceTethersPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { SpaceTethersController } from '../space-tethers/boot.ts';

export const SPACE_TETHERS_FLAG = 'space-tethers';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardSpaceTethersPort' }],
} as const;

const flag: FeatureFlag = {
  name: SPACE_TETHERS_FLAG,
  task: 'feat-render-space-tethers',
  hub: {
    label: 'Space Tethers',
    milestone: 'other',
    description:
      'Orbital elevator cables & illuminated space-tether ribbons anchoring habitat rims toward zenith.',
  },
  turnsOn:
    'Orbital space-elevator tether ribbons & climbing cargo light-pods anchored on highland stations',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardSpaceTethersPort');

    let stopped = false;
    let controller: SpaceTethersController | undefined;

    void import('../space-tethers/boot.ts')
      .then(({ attachSpaceTethers }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachSpaceTethers(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.space-tethers.boot' });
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
