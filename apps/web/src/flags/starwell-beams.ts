// ?flags=starwell-beams (Refs #736):
// Enables volumetric azure-cyan Starwell optical skylight & bioluminescent vent beams
// and the accessible Alt+Shift+W pill HUD behind a lazy import (0 bytes/GPU on bare /).
import { obs } from '@arcward/obs';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { StarwellBeamsController } from '../starwell-beams/boot.ts';

export const STARWELL_BEAMS_FLAG = 'starwell-beams';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardStarwellBeamsPort' }],
} as const;

const flag: FeatureFlag = {
  name: STARWELL_BEAMS_FLAG,
  task: 'feat-render-starwell-beams',
  hub: {
    label: 'Starwell Beams',
    milestone: 'other',
    description:
      'Volumetric sunlit starwell crepuscular rays shining across distant orbital arches.',
  },
  turnsOn:
    'Volumetric azure-cyan Starwell skylight & bioluminescent vent optical beams (Alt+Shift+W)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardStarwellBeamsPort');

    let stopped = false;
    let controller: StarwellBeamsController | undefined;

    void import('../starwell-beams/boot.ts')
      .then(({ attachStarwellBeams }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachStarwellBeams(app, { renderPort });
      })
      .catch((err) => {
        closeBootPortQuietly(renderPort);
        obs.error(err, { kind: 'starwell-beams.boot' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      closeBootPortQuietly(renderPort);
    };
  },
};

export default flag;
