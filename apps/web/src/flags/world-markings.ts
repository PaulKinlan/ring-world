// ?flags=world-markings (task world-markings, #172):
// Enables discoverable surface markings & cave paintings using the zero-moderation Stamp & Stencil
// Kit (16 closed motifs, 6 natural mineral pigments including bioluminescent cave spore-ink),
// depth-projected WebGPU decals via a dedicated MessagePort bridge, and private per-ring
// OPFS/IndexedDB persistence. Heavy code stays behind a dynamic `import()` so default pages
// pay zero bundle, CPU, and GPU cost.
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { WorldMarkingsController } from '../world-markings/boot.ts';

export const WORLD_MARKINGS_FLAG = 'world-markings';

const WORLD_MARKINGS_PORT_TOKEN = '__arcwardWorldMarkingsPort';

const flag: FeatureFlag = {
  name: WORLD_MARKINGS_FLAG,
  defaults: { group: 'bare-root-lazy', order: 2 },
  task: 'world-markings',
  bootPorts: [{ worker: 'render', token: WORLD_MARKINGS_PORT_TOKEN }],
  hub: {
    label: 'World Markings',
    milestone: 'm4-transit-lore-building',
    description: 'Discoverable markings, Stamp & Stencil Kit (KeyX) & projected WebGPU decals.',
  },
  turnsOn:
    'Discoverable surface markings, Stamp & Stencil Kit (KeyX), projected WebGPU decals, and private OPFS persistence',
  apply(app) {
    const renderPort = claimBootPort(app, WORLD_MARKINGS_PORT_TOKEN);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: WorldMarkingsController | undefined;

    mountLazyFlag(
      () => import('../world-markings/boot.ts'),
      ({ attachWorldMarkings }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachWorldMarkings(app, { renderPort });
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
