// ?flags=dust-devils (Refs #736):
// Enables tapered helical warm-ochre dust-devil vortices drifting over sunlit Ringworld plains
// and the accessible Alt+Shift+N pill HUD behind a lazy import (0 bytes/GPU on bare /).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { DustDevilsController } from '../dust-devils/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const DUST_DEVILS_FLAG = 'dust-devils';

interface PendingDustDevilBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingDustDevilBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: DUST_DEVILS_FLAG,
  task: 'feat-render-dust-devils',
  turnsOn:
    'Tapered helical warm-ochre dust devils over sunlit Ringworld plains & basins (Alt+Shift+N)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingDustDevilBoot = {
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
            worker.postMessage({ __arcwardDustDevilsPort: true, port: entry.port2 }, [entry.port2]);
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
    let controller: DustDevilsController | undefined;

    void import('../dust-devils/boot.ts')
      .then(({ attachDustDevils }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachDustDevils(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.dust-devils.boot' });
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
