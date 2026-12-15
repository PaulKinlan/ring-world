// ?flags=signal-cairns (task sim-signal-cairns, #171):
// Enables player-placed Trail Cairns (20 km) and Signal Beacons (500 km) with Tier 1
// zero-moderation composable phrase-wheel messages, private per-ring OPFS/IDB persistence,
// exact @arcward/address permalinks, one-click waypoint tracking, and live SignalCairnsPass
// rendering over a dedicated MessagePort bridge (#1868).
// Heavy code stays behind a dynamic import so default pages add zero bytes and zero CPU.
import type { SignalCairnsController } from '../cairns/boot.ts';
import {
  claimBootPort,
  closeBootPortQuietly,
  configureDeclarativeBoot,
  type FeatureFlag,
} from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const SIGNAL_CAIRNS_FLAG = 'signal-cairns';
const SIGNAL_CAIRNS_PORT_TOKEN = '__arcwardSignalCairnsPort';
const SIGNAL_CAIRNS_BOOT = {
  bootPorts: [{ worker: 'render', token: SIGNAL_CAIRNS_PORT_TOKEN }],
} as const;

let initialSearch: string | undefined;

const flag: FeatureFlag = {
  name: SIGNAL_CAIRNS_FLAG,
  task: 'sim-signal-cairns',
  hub: {
    label: 'Signal Cairns',
    milestone: 'm4-transit-lore-building',
    description: 'GPU-rendered Trail Cairns with beacon plumes, phrase wheel & tracking (KeyB).',
  },
  turnsOn:
    'Player-placed Trail Cairns and Signal Beacons with Tier 1 phrase wheel, OPFS persistence, waypoint tracking (KeyB), and live SignalCairnsPass rendering',
  configure(opts) {
    // Capture query string before startApp() URL-sync replaceState strips non-address params like ?cairn=.
    initialSearch = (opts.location ?? globalThis.location)?.search;
    return configureDeclarativeBoot(SIGNAL_CAIRNS_BOOT, opts);
  },
  apply(app) {
    const capturedSearch = initialSearch;
    initialSearch = undefined;
    const renderPort = claimBootPort(app, SIGNAL_CAIRNS_PORT_TOKEN);

    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: SignalCairnsController | undefined;
    const explicit =
      Array.isArray(app.address?.flags) && app.address.flags.includes(SIGNAL_CAIRNS_FLAG);

    mountLazyFlag(
      () => import('../cairns/boot.ts'),
      ({ attachSignalCairns }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachSignalCairns(app, {
          ...(capturedSearch !== undefined ? { search: capturedSearch } : {}),
          ...(renderPort ? { renderPort } : {}),
          showTrigger: explicit,
        });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
