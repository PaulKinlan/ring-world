// ?flags=live-presence (docs/design/37-mcp-webmcp-and-shared-worlds.md Phase-2):
// Browser live-presence client connecting `/w/<ring>` tabs to `RingPresenceDO` + Level-5
// (2,048 m) `RegionShardDO` + up to 3 read-only border-neighbor shards over 44-byte binary
// pose packets, defaulting to `'stealth'`, enforcing `/r/` zero-network silence, and feeding
// decoded human + AI-agent poses directly to `ExplorerAvatarsPass` (`arcward:explorer-avatars`).
// Cold-boot-diet safe: zero static value imports of heavy workspace packages.
import type { LivePresenceController } from '../live-presence/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const LIVE_PRESENCE_FLAG = 'live-presence';

const flag: FeatureFlag = {
  name: LIVE_PRESENCE_FLAG,
  task: 'multiplayer-phase2-live-presence',
  defaultEnabled: true,
  turnsOn:
    'Phase-2 live presence (/w/<ring>) via RingPresenceDO + Level-5 RegionShardDO 44 B binary poses, stealth default & AI Explorer toggle (Alt+Shift+P)',
  apply(app) {
    if (!app.spec) return undefined;

    let stopped = false;
    let controller: LivePresenceController | undefined;

    void import('../live-presence/boot.ts').then(
      ({ attachLivePresence }) => {
        if (stopped) return;
        controller = attachLivePresence(app);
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
