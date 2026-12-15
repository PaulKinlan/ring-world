// ?flags=thermal-plumes (Refs #331, #736):
// Enables translucent rising spiral thermal updraft columns, MessageChannel render streaming,
// and the accessible Shift+S pill HUD behind a lazy import so bare `/` pays zero cost.
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import type { ThermalPlumesController } from '../thermal-plumes/boot.ts';

export const THERMAL_PLUMES_FLAG = 'thermal-plumes';

const RENDER_PORT_BOOT = {
  bootPorts: [{ worker: 'render', token: '__arcwardThermalPlumesPort' }],
} as const;

const flag: FeatureFlag = {
  name: THERMAL_PLUMES_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Thermal Plumes',
    milestone: 'other',
    description: 'Diegetic sunlit mist & pollen rising thermal updraft ribbons for soaring flight.',
  },
  turnsOn:
    'Translucent rising spiral thermal updraft columns & lift wisps streamed to WebGPU (Shift+S)',
  configure: (boot) => configureDeclarativeBoot(RENDER_PORT_BOOT, boot),
  apply(app) {
    const renderPort = claimBootPort(app, '__arcwardThermalPlumesPort');

    let stopped = false;
    let controller: ThermalPlumesController | undefined;

    void import('../thermal-plumes/boot.ts')
      .then(({ attachThermalPlumes }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachThermalPlumes(app, ...(renderPort ? [{ renderPort }] : []));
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
