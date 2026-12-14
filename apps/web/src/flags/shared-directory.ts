// ?flags=shared-directory (auto-enabled on /w/ by shared-worlds) — Shared-Worlds Active Directory & 1-Click Join Modal.
// Cold-boot-diet safe: zero static value imports of heavy workspace packages; auto-discovered
// by `#2328` Flag Hub and loads lazily only when `/w/` opens (via `shared-worlds`) or `?flags=shared-directory` is enabled.
import type { SharedDirectoryController } from '../shared-directory/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SHARED_DIRECTORY_FLAG = 'shared-directory';

const flag: FeatureFlag = {
  name: SHARED_DIRECTORY_FLAG,
  task: 'shared-worlds-directory',
  hub: {
    label: 'Shared Directory',
    milestone: 'other',
    description:
      'Shared Worlds Directory v3: browse active /w/ worlds with habitat/generator filters, live counts & MCP join CLI copy (Alt+Shift+7).',
  },
  turnsOn:
    'Privacy-first active /w/ shared-worlds directory modal, AI Explorers badges & 1-click Join World (Alt+Shift+7)',
  apply(app) {
    if (!app.spec) return undefined;

    let stopped = false;
    let controller: SharedDirectoryController | undefined;

    void import('../shared-directory/boot.ts').then(
      ({ attachSharedDirectory }) => {
        if (stopped) return;
        controller = attachSharedDirectory(app);
      },
      () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      }
    };
  },
};

export default flag;
