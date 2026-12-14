// ?flags=world-screens (task web-world-screen-atlas, #4899, design 44: Screens in the world):
// Lazily raises the live `ring-atlas` HTML in front of the camera as a hand-held tablet when
// HTML-in-canvas is supported, streams textures/poses over a private Render Worker MessagePort,
// or preserves the ordinary atlas panel fallback cleanly.
// Zero eager `@arcward/ui` or `@arcward/render` imports on bare `/`.
import { obs } from '@arcward/obs';
import {
  claimBootPort,
  closeBootPortQuietly,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { WorldScreensBootHandle } from '../world-screens/boot.ts';

/** Canonical query flag enabling hand-held and world-space HTML-in-canvas screens (W4). */
export const WORLD_SCREENS_FLAG = 'world-screens';

const WORLD_SCREENS_PORT_TOKEN = '__arcwardWorldScreensPort';

const flag: FeatureFlag = {
  name: WORLD_SCREENS_FLAG,
  defaults: { group: 'world-objects', order: 5 },
  stage: 'core',
  task: 'web-world-screen-atlas',
  bootPorts: [{ worker: 'render', token: WORLD_SCREENS_PORT_TOKEN }],
  hub: {
    label: '3D World Screens',
    milestone: 'm4-transit-lore-building',
    description:
      'Hand-held 3D world atlas tablet, transit station departures boards (with Transit) & Flycycle/Ship cockpit panels via HTML-in-Canvas when supported (accessible DOM fallback elsewhere).',
  },
  turnsOn:
    'Hand-held 3D world atlas tablet, transit station departures boards (require ?flags=transit as well), and Flycycle/Ship cockpit panels (HTML-in-canvas when supported, falling back to plain panels cleanly)',
  apply(app) {
    let stopped = false;
    let handle: WorldScreensBootHandle | null = null;
    const renderPort = claimBootPort(app, WORLD_SCREENS_PORT_TOKEN);

    mountLazyFlag(
      () => import('../world-screens/boot.ts'),
      ({ attachWorldScreens }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        handle = attachWorldScreens(app, {
          renderPort,
          deferHeavyInit: true,
        });
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          closeBootPortQuietly(renderPort);
          if (!stopped) obs.error(err, { source: 'world-screens-flag' });
        },
      },
    );

    return () => {
      stopped = true;
      handle?.stop();
      handle = null;
      closeBootPortQuietly(renderPort);
    };
  },
};

export default flag;
