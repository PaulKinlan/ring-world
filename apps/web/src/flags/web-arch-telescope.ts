// ?flags=arch-telescope (task web-arch-telescope, #4932, design 54): raise a telescope, point
// it at the arch and zoom from 4 to 200 times; a readout names the place, one press pins it
// as a waypoint and, where quick jump is switched on, another goes there. The same flag name
// switches on the `arch-telescope` render pass in the render worker; this file hands that
// worker a private MessagePort for the aim and the far-ground picture. Heavy code stays
// behind a dynamic import.
import type { ArchTelescopeController } from '../arch-telescope/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const ARCH_TELESCOPE_FLAG = 'arch-telescope';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardArchTelescopePort' }],
} as const;

const flag: FeatureFlag = {
  name: ARCH_TELESCOPE_FLAG,
  stage: 'opt-in',
  task: 'web-arch-telescope',
  hub: {
    label: 'Arch Telescope',
    milestone: 'm3-living-ring',
    description:
      'Raise a 4x-200x telescope (.) to inspect distant terrain & arch structures and pin waypoints.',
  },
  turnsOn:
    'Arch telescope: press . to raise it, zoom on the arch with the wheel or a pinch, read the place, pin it as a waypoint (travel needs quick-jump)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardArchTelescopePort');
    let stopped = false;
    let controller: ArchTelescopeController | undefined;
    void import('../arch-telescope/boot.ts').then(
      ({ attachArchTelescope }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachArchTelescope(app, { renderPort });
      },
      () => {
        // An optional feature: a failed load never stops the game.
        closeBootPortQuietly(renderPort);
      },
    );
    return () => {
      stopped = true;
      if (controller) controller.stop();
      else closeBootPortQuietly(renderPort);
      controller = undefined;
    };
  },
};

export default flag;
