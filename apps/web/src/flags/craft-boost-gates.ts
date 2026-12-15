// ?flags=craft-boost-gates (docs/tasks/feat-craft-boost-gates.md):
// Enables procedural airborne valley slalom boost rings (`CraftBoostGatesPass` + split HUD)
// behind a lazy import so default bare `/` boots add zero bytes and zero GPU/CPU cost.
import type { CraftBoostGatesController } from '../craft-boost-gates/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';

export const CRAFT_BOOST_GATES_FLAG = 'craft-boost-gates';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardCraftBoostGatesPort' }],
} as const;

const flag: FeatureFlag = {
  name: CRAFT_BOOST_GATES_FLAG,
  task: 'feat-craft-boost-gates',
  hub: {
    label: 'Craft Boost Gates',
    milestone: 'other',
    description:
      'Aerial slipstream boost gates & luminous flight rings along high-speed soaring corridors.',
  },
  turnsOn:
    'Procedural airborne Flycycle & Ship valley boost-ring courses with live splits and CraftBoostGatesPass rendering',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardCraftBoostGatesPort');

    let stopped = false;
    let controller: CraftBoostGatesController | undefined;

    void import('../craft-boost-gates/boot.ts')
      .then(({ attachCraftBoostGates }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachCraftBoostGates(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch(() => {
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
