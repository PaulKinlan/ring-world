// ?flags=live-presence (docs/design/37-mcp-webmcp-and-shared-worlds.md Phase-2):
// Browser live-presence client connecting `/w/<ring>` tabs to `RingPresenceDO` + Level-5
// (2,048 m) `RegionShardDO` + up to 3 read-only border-neighbor shards over 44-byte binary
// pose packets, visible by default on `/w/`, enforcing `/r/` zero-network silence, and feeding
// decoded human + AI-agent poses directly to `ExplorerAvatarsPass` (`arcward:explorer-avatars`).
// #4765: Shared routes and explicit `?flags=live-presence` load directly; solo loads a stub until
// Alt+Shift+P or navigating to `/w/<ring>`.
import type { LivePresenceController } from '../live-presence/boot.ts';
import type { SharedMomentsController } from '../shared-moments/boot.ts';
import { isSharedWorldPath, resolveWindowPathname } from '../shared-world/pathname.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const LIVE_PRESENCE_FLAG = 'live-presence';

const flag: FeatureFlag = {
  name: LIVE_PRESENCE_FLAG,
  task: 'multiplayer-phase2-live-presence',
  hub: {
    label: 'Live Presence',
    milestone: 'other',
    description:
      'Live Presence v2: /r/ <-> /w/ mode toggle, Human+AI co-explorer roster drawer, 1-click /w/ invite & remembered visibility (public by default) (Alt+Shift+P).',
  },
  defaultEnabled: true,
  turnsOn:
    'Phase-2 live presence (/w/<ring>) via RingPresenceDO + Level-5 RegionShardDO 44 B binary poses, visible by default (hide with one click) & AI Explorer toggle (Alt+Shift+P)',
  apply(app) {
    if (!app.spec) return undefined;

    let stopped = false;
    let controller: LivePresenceController | undefined;
    let moments: SharedMomentsController | undefined;
    let stopStub: (() => void) | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(LIVE_PRESENCE_FLAG);

    const eager = explicit || isSharedWorldPath(resolveWindowPathname());
    const mountOpts = {
      isStopped: () => stopped,
      onError: () => {
        // Optional feature flag: dynamic load failure never blocks the game.
      },
      ...(eager ? { priority: 'high' as const } : {}),
    };

    const startMoments = (presence: LivePresenceController): void => {
      void import('../shared-moments/boot.ts')
        .then(({ attachSharedMoments }) => {
          if (!stopped) moments = attachSharedMoments(app, presence);
        })
        .catch(() => {
          // Waving is optional: presence works without it.
        });
    };

    if (eager) {
      mountLazyFlag(
        () => import('../live-presence/boot.ts'),
        ({ attachLivePresence }) => {
          if (stopped) return;
          controller = attachLivePresence(app, { mountTrigger: explicit });
          if (isSharedWorldPath(resolveWindowPathname())) startMoments(controller);
        },
        mountOpts,
      );
    } else {
      mountLazyFlag(
        () => import('../live-presence/stub.ts'),
        ({ attachLivePresenceStub }) => {
          if (stopped) return;
          stopStub = attachLivePresenceStub(app, { mountTrigger: false });
        },
        mountOpts,
      );
    }

    return () => {
      stopped = true;
      stopStub?.();
      stopStub = undefined;
      moments?.stop();
      moments = undefined;
      if (controller) {
        controller.stop();
        controller = undefined;
      }
    };
  },
};

export default flag;
