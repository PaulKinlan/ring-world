// ?flags=thermal-plumes (Refs #331, #736):
// Enables translucent rising spiral thermal updraft columns, MessageChannel render streaming,
// and the accessible Shift+S pill HUD behind a lazy import so bare `/` pays zero cost.
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { ThermalPlumesController } from '../thermal-plumes/boot.ts';

export const THERMAL_PLUMES_FLAG = 'thermal-plumes';

interface PendingPlumeBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingPlumeBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: THERMAL_PLUMES_FLAG,
  task: 'ui-craft',
  hub: {
    label: 'Thermal Plumes',
    milestone: 'other',
    description: 'Diegetic sunlit mist & pollen rising thermal updraft ribbons for soaring flight.',
  },
  turnsOn:
    'Translucent rising spiral thermal updraft columns & lift wisps streamed to WebGPU (Shift+S)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingPlumeBoot = {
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
            worker.postMessage({ __arcwardThermalPlumesPort: true, port: entry.port2 }, [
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
    let controller: ThermalPlumesController | undefined;

    void import('../thermal-plumes/boot.ts')
      .then(({ attachThermalPlumes }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachThermalPlumes(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch(() => {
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
