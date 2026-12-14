// ?flags=shared-world-sync (docs/design/22-multiplayer.md Phase-1; auto-enabled on /w/ by shared-worlds):
// Syncs shared `/w/<ring>` Signal Cairns, Echo-Stones, World Markings, and Craft Ghosts
// against the collector's `/_/w/:ringKey/{region,ops}` endpoints using exact Level-5
// (2,048 m) region keys, idempotent `clientOpId` retries, and `hideAgents` filtering.
// Stays 100% silent (zero network requests) on `/r/` untouched worlds.
// #4765: Explicit `?flags=shared-world-sync` or `/w/<ring>` loads eagerly; bare `/` (/r/) loads
// a tiny gate keeping `boot.ts` and the `net` worker host unloaded unless `/w/<ring>` opens.
import type { SharedWorldSyncController } from '../shared-world/boot.ts';
import { isSharedWorldPath, resolveWindowPathname } from '../shared-world/pathname.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Matches `SHARED_WORLD_SYNC_FLAG` in `shared-world/types.ts` (inlined for cold-boot diet, Refs #4765). */
export const SHARED_WORLD_SYNC_FLAG = 'shared-world-sync';

const flag: FeatureFlag = {
  name: SHARED_WORLD_SYNC_FLAG,
  task: 'multiplayer-phase1-sync',
  turnsOn:
    'Phase-1 shared-world async sync (/w/<ring>) for Cairns, Echo-Stones, World Markings, and Craft Ghosts with hideAgents toggle (silent on /r/)',
  apply(app) {
    if (!app.spec) return undefined;

    let stopped = false;
    let controller: SharedWorldSyncController | undefined;
    let stopStub: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(SHARED_WORLD_SYNC_FLAG);
    const onSharedPath = app.address?.shared === true || isSharedWorldPath(resolveWindowPathname());

    if (explicit || onSharedPath) {
      void import('../shared-world/boot.ts').then(
        ({ attachSharedWorldSync }) => {
          if (stopped) return;
          controller = attachSharedWorldSync(app);
        },
        () => {
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      );
    } else {
      void import('../shared-world/stub.ts').then(
        ({ attachSharedWorldSyncStub }) => {
          if (stopped) return;
          stopStub = attachSharedWorldSyncStub(app);
        },
        () => {
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      );
    }

    return () => {
      stopped = true;
      stopStub?.();
      stopStub = undefined;
      if (controller) {
        controller.stop();
        controller = undefined;
      }
    };
  },
};

export default flag;
