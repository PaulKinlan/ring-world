// ?flags=models (task models-integration, #1116):
// Enables deterministic world-placed 3D models (ruins, stations, props) and mounted
// Flycycle / Personal Ship models (when combined with `?flags=craft`), fed to the render
// worker over a dedicated MessagePort. Heavy code stays behind a dynamic `import()` so
// default pages pay zero bundle, CPU, and GPU cost when the flag is off.
import { defaultWorkers } from '../app.ts';
import type { ModelsController } from '../models/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const MODELS_FLAG = 'models';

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
  name: MODELS_FLAG,
  defaults: { group: 'world-objects', order: 0 },
  task: 'models-integration',
  hub: {
    label: '3D Models',
    milestone: 'm2-craft-audio',
    description: 'Instanced 3D ruins, stations, props & craft airframe models.',
  },
  turnsOn: 'Instanced 3D ruins, stations, props, and craft models (when combined with craft)',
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
          worker.postMessage({ __arcwardModelsPort: true, port: entry.port2 }, [entry.port2]);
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
    let controller: ModelsController | undefined;

    mountLazyFlag(
      () => import('../models/boot.ts'),
      ({ attachModels }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        controller = attachModels(app, { renderPort });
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
