// ?flags=orbital-relays (Refs #1394, Refs #2219):
// Enables the M6 Orbital Relay Constellation, High-Orbit Traffic Lanes & Solar-Mirror Glints
// render pass (`OrbitalRelaysPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { OrbitalRelaysController } from '../orbital-relays/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const ORBITAL_RELAYS_FLAG = 'orbital-relays';

interface PendingOrbitalRelaysBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingOrbitalRelaysBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: ORBITAL_RELAYS_FLAG,
  task: 'feat-render-orbital-relays',
  turnsOn: 'M6 Orbital Relay Constellation, high-orbit traffic lanes & solar-mirror glints',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingOrbitalRelaysBoot = {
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
            worker.postMessage({ __arcwardOrbitalRelaysPort: true, port: entry.port2 }, [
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
    let controller: OrbitalRelaysController | undefined;

    void import('../orbital-relays/boot.ts')
      .then(({ attachOrbitalRelays }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachOrbitalRelays(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.orbital-relays.boot' });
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
