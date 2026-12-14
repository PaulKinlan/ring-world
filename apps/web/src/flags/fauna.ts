// ?flags=fauna (docs/tasks/web-fauna-flag.md, #1356):
// Enables Wave M3-B procedural ring-native fauna (local < 400 m steering, vertex-animated
// instanced rendering via a private MessagePort bridge, and gesture-gated stereo wildlife
// audio + accessibility cues). Heavy modules stay behind a lazy dynamic import so bare `/`
// pays zero bundle bytes, zero worker overhead, and zero CPU cost.
import type { FaunaController } from '../fauna/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const FAUNA_FLAG = 'fauna';
const FAUNA_PORT_FLAG = '__arcwardFaunaPort';

const flag: FeatureFlag = {
  name: FAUNA_FLAG,
  defaults: { group: 'living-ring', order: 0 },
  task: 'web-fauna-flag',
  bootPorts: [{ worker: 'render', token: FAUNA_PORT_FLAG }],
  hub: {
    label: 'Fauna',
    milestone: 'm3-living-ring',
    description: 'Boid herds, Creature Field Guide HUD (Shift+K), and directional animal calls.',
  },
  turnsOn:
    'Procedural ring-native fauna steering (< 400 m), instanced wildlife rendering, and spatial calls',
  apply(app) {
    let renderPort = claimBootPort(app, FAUNA_PORT_FLAG);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: FaunaController | undefined;

    const explicit = Array.isArray(app.address?.flags) && app.address.flags.includes(FAUNA_FLAG);

    mountLazyFlag(
      () => import('../fauna/boot.ts'),
      ({ attachFaunaExperience }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachFaunaExperience(app, { renderPort, showGuideTrigger: explicit });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
        },
      },
    );

    return () => {
      stopped = true;
      const hadController = controller !== undefined;
      controller?.stop();
      controller = undefined;
      if (!hadController) {
        closeBootPortQuietly(renderPort);
      }
      renderPort = null;
    };
  },
};

export default flag;
