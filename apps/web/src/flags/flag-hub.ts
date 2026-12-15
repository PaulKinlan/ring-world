// ?flags=flag-hub (task web-flag-hub-flag, Wave-23, #1413):
// Lazy Feature & Milestone Flag Explorer bridge preserving `/r/<ring>` path, coords, and query params.
// #6564: Explicit `?flags=flag-hub` loads `boot.ts` eagerly; bare `/` keeps only `stub.ts`
// listening for `Shift+F` and `arcward:open-flag-hub` until the user opens the panel.
import type { FlagHubController } from '../flag-hub/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import { reportLazyImportError } from '../skeleton/stale-chunk.ts';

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
    let stopStub: (() => void) | undefined;
    const explicit = Array.isArray(app.address?.flags) && app.address.flags.includes(FLAG_HUB_FLAG);
    const mountOpts = {
      isStopped: () => stopped,
      onError: (err: unknown) => {
        if (!stopped) reportLazyImportError(err, 'flag-hub-flag');
      },
      ...(explicit ? { priority: 'high' as const } : {}),
    };

    if (explicit) {
      mountLazyFlag(
        () => import('../flag-hub/boot.ts'),
        ({ attachFlagHub }) => {
          if (stopped) return;
          controller = attachFlagHub(app, { showTrigger: true });
        },
        mountOpts,
      );
    } else {
      mountLazyFlag(
        () => import('../flag-hub/stub.ts'),
        ({ attachFlagHubStub }) => {
          if (stopped) return;
          stopStub = attachFlagHubStub(app);
        },
        mountOpts,
      );
    }

    return () => {
      stopped = true;
      stopStub?.();
      stopStub = undefined;
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
