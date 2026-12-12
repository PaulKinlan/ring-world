// ?flags=arch-sunbeams (Refs #736):
// Enables volumetric crepuscular light shafts angling from the Ringworld star vector and the
// accessible Alt+Shift+B pill HUD behind a lazy import (0 bundle/GPU cost on bare /).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { ArchSunbeamsController } from '../arch-sunbeams/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const ARCH_SUNBEAMS_FLAG = 'arch-sunbeams';

interface PendingSunbeamBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingSunbeamBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: ARCH_SUNBEAMS_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Arch Sunbeams',
    milestone: 'other',
    description:
      'High-altitude orbital arch sunbeams piercing cloud layers along the spinward horizon.',
  },
  turnsOn:
    'Volumetric crepuscular sunbeams & terminator light shafts along the Ringworld star vector (Alt+Shift+B)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingSunbeamBoot = {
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
            worker.postMessage({ __arcwardArchSunbeamsPort: true, port: entry.port2 }, [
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
    let controller: ArchSunbeamsController | undefined;

    void import('../arch-sunbeams/boot.ts')
      .then(({ attachArchSunbeams }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachArchSunbeams(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.arch-sunbeams.boot' });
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
