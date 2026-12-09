// ?flags=sky-trails (Refs #736):
// Enables high-altitude orbital cargo contrails & Kzinti glider vapor arcs curving along
// the Arch behind a lazy import so bare `/` boots incur zero bundle/GPU cost (Alt+Shift+L).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SkyTrailsController } from '../sky-trails/boot.ts';

export const SKY_TRAILS_FLAG = 'sky-trails';

interface PendingSkyTrailsBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingSkyTrailsBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: SKY_TRAILS_FLAG,
  task: 'ui-craft',
  turnsOn:
    'Orbital cargo contrails & Kzinti glider vapor arcs curving along the Arch (Alt+Shift+L)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingSkyTrailsBoot = {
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
            worker.postMessage({ __arcwardSkyTrailsPort: true, port: entry.port2 }, [entry.port2]);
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
    let controller: SkyTrailsController | undefined;

    void import('../sky-trails/boot.ts')
      .then(({ attachSkyTrails }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachSkyTrails(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.sky-trails.boot' });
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
