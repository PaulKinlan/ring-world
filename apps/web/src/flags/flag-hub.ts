// ?flags=flag-hub (task web-flag-hub-flag, Wave-23, #1413):
// Lazy Feature & Milestone Flag Explorer bridge preserving `/r/<ring>` path, coords, and query params.
import type { FlagHubController } from '../flag-hub/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag enabling the Milestone Flag Explorer (`?flags=flag-hub`). */
export const FLAG_HUB_FLAG = 'flag-hub';

const flag: FeatureFlag = {
  name: FLAG_HUB_FLAG,
  task: 'web-flag-hub-flag',
  turnsOn: 'Milestone Flag Explorer & URL preset switcher preserving /r/<ring> state (Shift+F)',
  apply(app) {
    let stopped = false;
    let controller: FlagHubController | undefined;

    void import('../flag-hub/boot.ts').then(
      ({ attachFlagHub }) => {
        if (stopped) return;
        controller = attachFlagHub(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    return () => {
      stopped = true;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
