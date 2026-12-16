// ?flags=models (task models-integration, #1116):
// Enables deterministic world-placed 3D models (ruins, stations, props) and mounted
// Flycycle / Personal Ship models (when combined with `?flags=craft`), fed to the render
// worker over a dedicated MessagePort. Heavy code stays behind a dynamic `import()` so
// default pages pay zero bundle, CPU, and GPU cost when the flag is off.
import type { ModelsController } from '../models/boot.ts';
import { claimBootPort, closeBootPortQuietly, type FeatureFlag } from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const MODELS_FLAG = 'models';

const MODELS_PORT_TOKEN = '__arcwardModelsPort';

const flag: FeatureFlag = {
  name: MODELS_FLAG,
  defaults: { group: 'world-objects', order: 0 },
  task: 'models-integration',
  bootPorts: [{ worker: 'render', token: MODELS_PORT_TOKEN }],
  hub: {
    label: '3D Models',
    milestone: 'm2-craft-audio',
    description: 'Instanced 3D ruins, stations, props & craft airframe models.',
  },
  turnsOn: 'Instanced 3D ruins, stations, props, and craft models (when combined with craft)',
  apply(app) {
    const renderPort = claimBootPort(app, MODELS_PORT_TOKEN);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: ModelsController | undefined;

    mountLazyFlag(
      () => import('../models/boot.ts'),
      ({ attachModels }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachModels(app, {
          renderPort,
          renderWater: app.flags.includes('render-water'),
        });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      },
    );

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
