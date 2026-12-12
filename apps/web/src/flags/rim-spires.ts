// ?flags=rim-spires (Refs #736):
// Enables Great Ring 1,600 km rim-wall containment buttresses, jagged spill-mountain
// spires & stratospheric cloud-shelf caps (`RimSpiresPass`) behind a lazy import (0 cost on bare `/`).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { RimSpiresController } from '../rim-spires/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RIM_SPIRES_FLAG = 'rim-spires';

interface PendingRimSpiresBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingRimSpiresBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: RIM_SPIRES_FLAG,
  task: 'feat-render-rim-spires',
  hub: {
    label: 'Rim Spires',
    milestone: 'other',
    description:
      'Colossal rim-wall structural spires & atmospheric tether towers rising along distant horizon flanks.',
  },
  turnsOn:
    'Great Ring 1,600 km rim-wall containment buttresses, dredged spill-mountain spires & cloud caps',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingRimSpiresBoot = {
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
            worker.postMessage({ __arcwardRimSpiresPort: true, port: entry.port2 }, [entry.port2]);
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
    let controller: RimSpiresController | undefined;

    void import('../rim-spires/boot.ts')
      .then(({ attachRimSpires }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachRimSpires(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.rim-spires.boot' });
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
