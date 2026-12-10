// ?flags=rim-wall-plumes (Refs #2219):
// Enables M4/M6 Rim-Wall Orographic Condensation Plumes & End-Cap Vapor Cascades
// (`RimWallPlumesPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { RimWallPlumesController } from '../rim-wall-plumes/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const RIM_WALL_PLUMES_FLAG = 'rim-wall-plumes';

interface PendingRimWallPlumesBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingRimWallPlumesBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: RIM_WALL_PLUMES_FLAG,
  task: 'feat-render-rim-wall-plumes',
  turnsOn: 'M4/M6 rim-wall orographic condensation plumes & end-cap vapor cascades',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingRimWallPlumesBoot = {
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
            worker.postMessage({ __arcwardRimWallPlumesPort: true, port: entry.port2 }, [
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
    let controller: RimWallPlumesController | undefined;

    void import('../rim-wall-plumes/boot.ts')
      .then(({ attachRimWallPlumes }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachRimWallPlumes(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.rim-wall-plumes.boot' });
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
