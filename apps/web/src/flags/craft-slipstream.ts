// ?flags=craft-slipstream (Refs #736):
// Enables curved wingtip slipstream ribbons & pulse-boost Mach shock rings for Flycycle and Ship
// behind a lazy import so bare `/` boots incur zero bundle/GPU cost (Alt+Shift+S).
import { obs } from '@arcward/obs';
import type { CraftSlipstreamController } from '../craft-slipstream/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const CRAFT_SLIPSTREAM_FLAG = 'craft-slipstream';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardCraftSlipstreamPort' }],
} as const;

const flag: FeatureFlag = {
  name: CRAFT_SLIPSTREAM_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Craft Slipstream',
    milestone: 'other',
    description:
      'Aerodynamic wingtip & fuselage slipstream ribbons trailing high-speed flight craft.',
  },
  turnsOn:
    'Wingtip slipstream ribbons & pulse-boost Mach shock rings for Flycycle & Personal Ship (Alt+Shift+S)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardCraftSlipstreamPort');

    let stopped = false;
    let controller: CraftSlipstreamController | undefined;

    void import('../craft-slipstream/boot.ts')
      .then(({ attachCraftSlipstream }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachCraftSlipstream(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.craft-slipstream.boot' });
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
