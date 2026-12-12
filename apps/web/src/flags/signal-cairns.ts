// ?flags=signal-cairns (task sim-signal-cairns, #171):
// Enables player-placed Trail Cairns (20 km) and Signal Beacons (500 km) with Tier 1
// zero-moderation composable phrase-wheel messages, private per-ring OPFS/IDB persistence,
// exact @arcward/address permalinks, one-click waypoint tracking, and live SignalCairnsPass
// rendering over a dedicated MessagePort bridge (#1868).
// Heavy code stays behind a dynamic import so default pages add zero bytes and zero CPU.
import { defaultWorkers } from '../app.ts';
import type { SignalCairnsController } from '../cairns/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const SIGNAL_CAIRNS_FLAG = 'signal-cairns';

interface PendingSignalCairnsBoot {
  readonly search: string | undefined;
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingSignalCairnsBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: SIGNAL_CAIRNS_FLAG,
  defaults: { group: 'world-objects', order: 1 },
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
    const search = (opts.location ?? globalThis.location)?.search;
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingSignalCairnsBoot = {
      search,
      port1: channel ? channel.port1 : null,
      port2: channel ? channel.port2 : null,
      port2Transferred: false,
      claimed: false,
    };
    pendingBoots.push(entry);

    if (channel) {
      const baseWorkers = opts.workers ?? defaultWorkers;
      opts.workers = (kind, index) => {
        const worker = baseWorkers(kind, index);
        if (kind === 'render' && !entry.port2Transferred && entry.port2) {
          entry.port2Transferred = true;
          try {
            worker.postMessage({ __arcwardSignalCairnsPort: true, port: entry.port2 }, [
              entry.port2,
            ]);
          } catch {
            // Fallback cleanly if a test double worker does not support transferables.
            closePortQuietly(entry.port2);
          }
        }
        return worker;
      };
    }

    return () => {
      const idx = pendingBoots.indexOf(entry);
      if (idx >= 0) pendingBoots.splice(idx, 1);
      if (!entry.claimed) {
        closePortQuietly(entry.port1);
      }
      if (!entry.port2Transferred) {
        closePortQuietly(entry.port2);
      }
    };
  },
  apply(app) {
    const pending = pendingBoots.shift();
    let capturedSearch: string | undefined;
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      capturedSearch = pending.search;
      renderPort = pending.port1;
    }

    if (!app.spec) {
      closePortQuietly(renderPort);
      if (pending && !pending.port2Transferred) {
        closePortQuietly(pending.port2);
      }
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
          closePortQuietly(renderPort);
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
          closePortQuietly(renderPort);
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
        closePortQuietly(renderPort);
      }
    };
  },
};

export default flag;
