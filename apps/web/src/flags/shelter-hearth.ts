// ?flags=shelter-hearth (M5):
// Enables M5 Warm Shelter Hearth Embers, Rising Smoke Plumes & Night-Shelter Beacon Glow
// (`ShelterHearthPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { ShelterHearthController } from '../shelter-hearth/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SHELTER_HEARTH_FLAG = 'shelter-hearth';

interface PendingShelterHearthBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingShelterHearthBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: SHELTER_HEARTH_FLAG,
  task: 'feat-render-shelter-hearth',
  turnsOn: 'M5 warm shelter hearth embers, rising smoke plumes & night-shelter beacon glow',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingShelterHearthBoot = {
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
            worker.postMessage({ __arcwardShelterHearthPort: true, port: entry.port2 }, [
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
    let controller: ShelterHearthController | undefined;

    void import('../shelter-hearth/boot.ts')
      .then(({ attachShelterHearth }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachShelterHearth(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.shelter-hearth.boot' });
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
