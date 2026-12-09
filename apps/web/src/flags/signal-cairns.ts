// ?flags=signal-cairns (task sim-signal-cairns, #171):
// Enables player-placed Trail Cairns (20 km) and Signal Beacons (500 km) with Tier 1
// zero-moderation composable phrase-wheel messages, private per-ring OPFS/IDB persistence,
// exact @arcward/address permalinks, and one-click waypoint tracking.
// Heavy code stays behind a dynamic import so default pages add zero bytes and zero CPU.
import type { SignalCairnsController } from '../cairns/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SIGNAL_CAIRNS_FLAG = 'signal-cairns';

let initialSearch: string | undefined;

const flag: FeatureFlag = {
  name: SIGNAL_CAIRNS_FLAG,
  task: 'sim-signal-cairns',
  turnsOn:
    'Player-placed Trail Cairns and Signal Beacons with Tier 1 phrase wheel, OPFS persistence, and waypoint tracking (KeyB)',
  configure(opts) {
    // Capture query string before startApp() URL-sync replaceState strips non-address params like ?cairn=.
    initialSearch = (opts.location ?? globalThis.location)?.search;
  },
  apply(app) {
    const capturedSearch = initialSearch;
    initialSearch = undefined;
    if (!app.spec) return;
    let stopped = false;
    let controller: SignalCairnsController | undefined;

    void import('../cairns/boot.ts').then(
      ({ attachSignalCairns }) => {
        if (stopped) return;
        controller = attachSignalCairns(
          app,
          capturedSearch !== undefined ? { search: capturedSearch } : undefined,
        );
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
