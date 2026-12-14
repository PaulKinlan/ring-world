// ?flags=building (task web-building-flag, Wave M4-C, #1382, render bridge #1717):
// Modular snap-grid building & shelter persistence plus zero-`@arcward/core` MessagePort
// bridge streaming placed parts into WebGPU `BuildingPass` behind a dynamic `import()`.
import { type App, defaultWorkers } from '../app.ts';
import type { BuildingBridgeController } from '../building/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag gating Wave M4-C modular shelter construction. */
export const BUILDING_FLAG = 'building';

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
  name: BUILDING_FLAG,
  defaults: { group: 'world-objects', order: 7 },
  task: 'web-building-flag',
  hub: {
    label: 'Building',
    milestone: 'm4-transit-lore-building',
    description: '5-part modular snap-grid shelter construction & weather enclosure (Shift+B).',
  },
  turnsOn:
    'Modular snap-grid shelter construction, enclosed shelter detection, and live GPU BuildingPass sync (Shift+B)',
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
          worker.postMessage({ __arcwardBuildingRenderPort: true, port: entry.port2 }, [
            entry.port2,
          ]);
        } catch {
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.port2Transferred) closePortQuietly(entry.port2);
    };
  },
  apply(app: App) {
    if (!app.spec) return undefined;
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    let stopped = false;
    let controller: BuildingBridgeController | undefined;

    mountLazyFlag(
      () => import('../building/boot.ts'),
      ({ attachBuildingBridge }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        controller = attachBuildingBridge(app, { renderPort });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          if (renderPort) closePortQuietly(renderPort);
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
