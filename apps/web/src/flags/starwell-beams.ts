// ?flags=starwell-beams (Refs #736):
// Enables volumetric azure-cyan Starwell optical skylight & bioluminescent vent beams
// and the accessible Alt+Shift+W pill HUD behind a lazy import (0 bytes/GPU on bare /).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { StarwellBeamsController } from '../starwell-beams/boot.ts';

export const STARWELL_BEAMS_FLAG = 'starwell-beams';

interface PendingStarwellBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingStarwellBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: STARWELL_BEAMS_FLAG,
  task: 'feat-render-starwell-beams',
  hub: {
    label: 'Starwell Beams',
    milestone: 'other',
    description:
      'Volumetric sunlit starwell crepuscular rays shining across distant orbital arches.',
  },
  turnsOn:
    'Volumetric azure-cyan Starwell skylight & bioluminescent vent optical beams (Alt+Shift+W)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingStarwellBoot = {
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
            worker.postMessage({ __arcwardStarwellBeamsPort: true, port: entry.port2 }, [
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
    let controller: StarwellBeamsController | undefined;

    void import('../starwell-beams/boot.ts')
      .then(({ attachStarwellBeams }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachStarwellBeams(app, { renderPort });
      })
      .catch((err) => {
        closePortQuietly(renderPort);
        obs.error(err, { kind: 'starwell-beams.boot' });
      });

    return () => {
      stopped = true;
      controller?.stop();
      closePortQuietly(renderPort);
    };
  },
};

export default flag;
