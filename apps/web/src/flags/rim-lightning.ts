// ?flags=rim-lightning (Refs #2331):
// Enables rimwall atmospheric sheet-lightning & calm squall swells and the Alt+Shift+E pill HUD
// behind a lazy import (0 bundle/GPU cost on bare /). Strict WCAG 2.3.1 pulse <= 0.22 Hz.
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { RimLightningController } from '../rim-lightning/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RIM_LIGHTNING_FLAG = 'rim-lightning';

interface PendingLightningBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingLightningBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: RIM_LIGHTNING_FLAG,
  task: 'render-sky',
  turnsOn:
    'Rimwall atmospheric sheet-lightning & calm storm swells behind WCAG 2.3.1 rate ceiling (Alt+Shift+E)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingLightningBoot = {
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
            worker.postMessage({ __arcwardRimLightningPort: true, port: entry.port2 }, [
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
    let controller: RimLightningController | undefined;

    void import('../rim-lightning/boot.ts')
      .then(({ attachRimLightning }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachRimLightning(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.rim-lightning.boot' });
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
