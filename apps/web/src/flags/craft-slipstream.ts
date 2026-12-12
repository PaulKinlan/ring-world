// ?flags=craft-slipstream (Refs #736):
// Enables curved wingtip slipstream ribbons & pulse-boost Mach shock rings for Flycycle and Ship
// behind a lazy import so bare `/` boots incur zero bundle/GPU cost (Alt+Shift+S).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { CraftSlipstreamController } from '../craft-slipstream/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CRAFT_SLIPSTREAM_FLAG = 'craft-slipstream';

interface PendingSlipstreamBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingSlipstreamBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: CRAFT_SLIPSTREAM_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Craft Slipstream',
    milestone: 'other',
    description:
      'Aerodynamic wingtip & fuselage slipstream ribbons trailing high-speed flight craft.',
  },
  turnsOn:
    'Wingtip slipstream ribbons & pulse-boost Mach shock rings for Flycycle & Personal Ship (Alt+Shift+S)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingSlipstreamBoot = {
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
            worker.postMessage({ __arcwardCraftSlipstreamPort: true, port: entry.port2 }, [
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
    let controller: CraftSlipstreamController | undefined;

    void import('../craft-slipstream/boot.ts')
      .then(({ attachCraftSlipstream }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachCraftSlipstream(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.craft-slipstream.boot' });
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
