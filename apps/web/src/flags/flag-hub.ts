// ?flags=flag-hub (task web-flag-hub-flag, Wave-23, #1413):
// Lazy Feature & Milestone Flag Explorer bridge preserving `/r/<ring>` path, coords, and query params.
import type { FlagHubController } from '../flag-hub/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag enabling the Milestone Flag Explorer (`?flags=flag-hub`). */
export const FLAG_HUB_FLAG = 'flag-hub';

const flag: FeatureFlag = {
  name: FLAG_HUB_FLAG,
  task: 'web-flag-hub-flag',
  hub: {
    label: 'Flag Hub Explorer',
    milestone: 'other',
    description: 'Interactive Milestone Flag Explorer & curated preset switcher (Shift+F).',
  },
  turnsOn:
    'Flags panel (Flags button or Shift+F): every flag with its real on/off state, switch any one, bundles, and a short link to share',
  // On for everyone while the game is pre-launch, so any flag can be tried without typing
  // a link (Paul, 2026-12-11). `?flags=no-flag-hub` hides it.
  defaultEnabled: true,
  apply(app) {
    let stopped = false;
    let controller: FlagHubController | undefined;
    const explicit = Array.isArray(app.address?.flags) && app.address.flags.includes(FLAG_HUB_FLAG);

    mountLazyFlag(
      () => import('../flag-hub/boot.ts'),
      ({ attachFlagHub }) => {
        if (stopped) return;
        controller = attachFlagHub(app, { showTrigger: explicit });
      },
      { isStopped: () => stopped },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
