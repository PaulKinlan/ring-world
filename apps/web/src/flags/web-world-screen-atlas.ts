// ?flags=world-screens (task web-world-screen-atlas, #4899, design 44: Screens in the world):
// Lazily raises the live `ring-atlas` HTML in front of the camera as a hand-held tablet when
// HTML-in-canvas is supported, or preserves the ordinary atlas panel fallback cleanly.
// Zero eager `@arcward/ui` or `@arcward/render` imports on bare `/`.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { WorldScreensBootHandle } from '../world-screens/boot.ts';

/** Canonical query flag enabling hand-held and world-space HTML-in-canvas screens (W4). */
export const WORLD_SCREENS_FLAG = 'world-screens';

const flag: FeatureFlag = {
  name: WORLD_SCREENS_FLAG,
  task: 'web-world-screen-atlas',
  defaultEnabled: false,
  turnsOn:
    'Hand-held 3D world atlas tablet (HTML-in-canvas when supported, falling back to the atlas panel cleanly)',
  apply(app) {
    let stopped = false;
    let handle: WorldScreensBootHandle | null = null;

    mountLazyFlag(
      () => import('../world-screens/boot.ts'),
      ({ attachWorldScreens }) => {
        if (stopped) return;
        handle = attachWorldScreens(app);
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) obs.error(err, { source: 'world-screens-flag' });
        },
      },
    );

    return () => {
      stopped = true;
      handle?.stop();
      handle = null;
    };
  },
};

export default flag;
