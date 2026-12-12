// ?flags=craft-sonic-cone (Refs #2787):
// Enables procedural 3D Mach vapor condensation cones & glowing afterburner shock diamonds
// (`CraftSonicConePass`, order 347) driven by live craft telemetry behind a lazy import so
// bare `/` boots incur zero extra cold-boot JS or GPU cost.
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { CraftSonicConeController } from '../craft-sonic-cone/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CRAFT_SONIC_CONE_FLAG = 'craft-sonic-cone';

interface PendingSonicConeBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingSonicConeBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: CRAFT_SONIC_CONE_FLAG,
  task: 'feat-render-craft-sonic-cone',
  hub: {
    label: 'Craft Sonic Cone',
    milestone: 'other',
    description:
      'Transonic vapor condensation cone & shock shimmer forming around craft approaching Mach 1.',
  },
  turnsOn:
    'Procedural 3D Mach vapor condensation cones & glowing afterburner shock diamonds on boosting craft',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingSonicConeBoot = {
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
            worker.postMessage({ __arcwardCraftSonicConePort: true, port: entry.port2 }, [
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
    let controller: CraftSonicConeController | undefined;

    void import('../craft-sonic-cone/boot.ts')
      .then(({ attachCraftSonicCone }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachCraftSonicCone(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.craft-sonic-cone.boot' });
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
