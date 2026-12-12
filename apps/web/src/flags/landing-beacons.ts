// ?flags=landing-beacons (Refs #331, #1115):
// Enables terrain flatness landing-zone beacons, approach glide-slope HUD, and Shift+D
// beacon lock behind a lazy import so default bare `/` boots incur zero bundle/GPU cost.
import { defaultWorkers } from '../app.ts';
import type { LandingBeaconsController } from '../landing-beacons/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const LANDING_BEACONS_FLAG = 'landing-beacons';

interface PendingBeaconBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingBeaconBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: LANDING_BEACONS_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Landing Beacons',
    milestone: 'other',
    description:
      'Illuminated ground & harbour landing beacons guiding dusk and night flight approaches.',
  },
  turnsOn:
    'Terrain flatness landing-zone beacons, approach glide-slope HUD, and sky-visible pad pillars (Shift+D)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingBeaconBoot = {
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
            worker.postMessage({ __arcwardLandingBeaconsPort: true, port: entry.port2 }, [
              entry.port2,
            ]);
          } catch {
            closePortQuietly(entry.port2);
          }
        }
        return worker;
      };
    }

    return () => {
      const idx = pendingBoots.indexOf(entry);
      if (idx >= 0) pendingBoots.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.port2Transferred) closePortQuietly(entry.port2);
    };
  },
  apply(app) {
    const pending = pendingBoots.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    let stopped = false;
    let controller: LandingBeaconsController | undefined;

    void import('../landing-beacons/boot.ts')
      .then(({ attachLandingBeacons }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachLandingBeacons(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch(() => {
        closePortQuietly(renderPort);
      });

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
