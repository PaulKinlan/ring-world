// ?flags=sky-riders (Refs #2786):
// Enables procedural Ring-Crested Sky-Rider flycycle patrols
// (`SkyRidersPass`, order 236) with live `prefers-reduced-motion` and config bridging
// behind a lazy import so bare `/` boots incur zero extra cold-boot JS or GPU cost.
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SkyRidersController } from '../sky-riders/boot.ts';

export const SKY_RIDERS_FLAG = 'sky-riders';

interface PendingSkyRidersBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingSkyRidersBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: SKY_RIDERS_FLAG,
  task: 'feat-render-sky-riders',
  hub: {
    label: 'Sky Riders',
    milestone: 'other',
    description:
      'Distant high-altitude patrol gliders and orbital skiffs cruising along sunlit ring corridors.',
  },
  turnsOn: 'Ring-Crested Sky-Rider flycycle patrols banking across habitable skies',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingSkyRidersBoot = {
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
            worker.postMessage({ __arcwardSkyRidersPort: true, port: entry.port2 }, [entry.port2]);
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
    let controller: SkyRidersController | undefined;

    void import('../sky-riders/boot.ts')
      .then(({ attachSkyRiders }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachSkyRiders(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.sky-riders.boot' });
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
