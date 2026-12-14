// ?flags=world-markings (task world-markings, #172):
// Enables discoverable surface markings & cave paintings using the zero-moderation Stamp & Stencil
// Kit (16 closed motifs, 6 natural mineral pigments including bioluminescent cave spore-ink),
// depth-projected WebGPU decals via a dedicated MessagePort bridge, and private per-ring
// OPFS/IndexedDB persistence. Heavy code stays behind a dynamic `import()` so default pages
// pay zero bundle, CPU, and GPU cost.
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { WorldMarkingsController } from '../world-markings/boot.ts';

export const WORLD_MARKINGS_FLAG = 'world-markings';

interface PendingRenderPort {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingRenderPort[] = [];

function closePortQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: WORLD_MARKINGS_FLAG,
  defaults: { group: 'bare-root-lazy', order: 2 },
  task: 'world-markings',
  hub: {
    label: 'World Markings',
    milestone: 'm4-transit-lore-building',
    description: 'Discoverable markings, Stamp & Stencil Kit (KeyX) & projected WebGPU decals.',
  },
  turnsOn:
    'Discoverable surface markings, Stamp & Stencil Kit (KeyX), projected WebGPU decals, and private OPFS persistence',
  configure(boot) {
    if (typeof MessageChannel !== 'function') return undefined;
    const baseWorkers = boot.workers ?? defaultWorkers;
    const channel = new MessageChannel();
    const entry: PendingRenderPort = {
      port1: channel.port1,
      port2: channel.port2,
      port2Transferred: false,
      claimed: false,
    };
    pendingPorts.push(entry);

    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      if (kind === 'render' && !entry.port2Transferred) {
        entry.port2Transferred = true;
        try {
          worker.postMessage({ __arcwardWorldMarkingsPort: true, port: entry.port2 }, [
            entry.port2,
          ]);
        } catch {
          // Fallback cleanly if a test double worker does not support transferables.
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) {
        closePortQuietly(entry.port1);
      }
      if (!entry.port2Transferred) {
        closePortQuietly(entry.port2);
      }
    };
  },
  apply(app) {
    if (!app.spec) return undefined;
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    let stopped = false;
    let controller: WorldMarkingsController | undefined;

    mountLazyFlag(
      () => import('../world-markings/boot.ts'),
      ({ attachWorldMarkings }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        controller = attachWorldMarkings(app, { renderPort });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          if (renderPort) closePortQuietly(renderPort);
          // Optional feature flag: dynamic load failure never blocks the game.
        },
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else if (renderPort) {
        closePortQuietly(renderPort);
      }
    };
  },
};

export default flag;
