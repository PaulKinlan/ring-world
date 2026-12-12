// ?flags=rim-aurora (Refs #736):
// Enables Ringworld magnetospheric rim-aurora curtains, eclipse/twilight geomagnetic activity,
// and the accessible Alt+Shift+A pill HUD behind a lazy import (0 bytes/GPU on bare /).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { RimAuroraController } from '../rim-aurora/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RIM_AURORA_FLAG = 'rim-aurora';

interface PendingAuroraBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingAuroraBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: RIM_AURORA_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Rim Aurora',
    milestone: 'other',
    description:
      'Nocturnal orbital rim aurora curtains & geomagnetic glow across high-latitude night skies.',
  },
  turnsOn:
    'High-altitude magnetospheric aurora curtains arcing above Ringworld rimwalls (Alt+Shift+A)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingAuroraBoot = {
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
            worker.postMessage({ __arcwardRimAuroraPort: true, port: entry.port2 }, [entry.port2]);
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
    let controller: RimAuroraController | undefined;

    void import('../rim-aurora/boot.ts')
      .then(({ attachRimAurora }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachRimAurora(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.rim-aurora.boot' });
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
