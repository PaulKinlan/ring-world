// ?flags=space-tethers (Refs #736):
// Enables towering orbital space-elevator tethers & ascending/descending climber light-pods
// (`SpaceTethersPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SpaceTethersController } from '../space-tethers/boot.ts';

export const SPACE_TETHERS_FLAG = 'space-tethers';

interface PendingSpaceTethersBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingSpaceTethersBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: SPACE_TETHERS_FLAG,
  task: 'feat-render-space-tethers',
  hub: {
    label: 'Space Tethers',
    milestone: 'other',
    description:
      'Orbital elevator cables & illuminated space-tether ribbons anchoring habitat rims toward zenith.',
  },
  turnsOn:
    'Orbital space-elevator tether ribbons & climbing cargo light-pods anchored on highland stations',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingSpaceTethersBoot = {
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
            worker.postMessage({ __arcwardSpaceTethersPort: true, port: entry.port2 }, [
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
    let controller: SpaceTethersController | undefined;

    void import('../space-tethers/boot.ts')
      .then(({ attachSpaceTethers }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachSpaceTethers(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.space-tethers.boot' });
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
