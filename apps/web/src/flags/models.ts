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
  bootPorts: [
    { worker: 'render', token: MODELS_PORT_TOKEN },
    { worker: 'sim', token: '__arcwardWingPort' },
  ],
  hub: {
    label: '3D Models',
    milestone: 'm2-craft-audio',
    description: 'Instanced 3D ruins, stations, props & craft airframe models.',
  },
  turnsOn: 'Instanced 3D ruins, stations, props, and craft models (when combined with craft)',
  apply(app) {
    const renderPort = claimBootPort(app, MODELS_PORT_TOKEN);
    const port = claimBootPort(app, '__arcwardWingPort');
    // The address bar canonicalises query extras before lazy flags mount,
    // but preserves fragments on reload and ring switches.
    const inspectSuit = globalThis.location?.hash === '#wing-view';
    // Only opt-in thermal flight or explicit inspection pays for polling.
    const wingPort =
      app.spec && (inspectSuit || app.address?.flags?.includes('ring-thermals')) ? port : null;
    if (!wingPort) closeBootPortQuietly(port);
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
          closeBootPortQuietly(wingPort);
          return;
        }
        controller = attachModels(app, {
          renderPort,
          wingPort,
          inspectSuit,
          renderWater: app.flags.includes('render-water'),
        });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
          closeBootPortQuietly(wingPort);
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
        closeBootPortQuietly(wingPort);
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
