// ?flags=building (task web-building-flag, Wave M4-C, #1382, render bridge #1717):
// Modular snap-grid building & shelter persistence plus zero-`@arcward/core` MessagePort
// bridge streaming placed parts into WebGPU `BuildingPass` behind a dynamic `import()`.
import { type App, defaultWorkers } from '../app.ts';
import type { BuildingBridgeController } from '../building/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag gating Wave M4-C modular shelter construction. */
export const BUILDING_FLAG = 'building';

interface PendingRenderPort {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingRenderPort[] = [];

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function closePortQuietly(port: MessagePort | null | undefined): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: BUILDING_FLAG,
  task: 'web-building-flag',
  turnsOn:
    'Modular snap-grid shelter construction, enclosed shelter detection, and live GPU BuildingPass sync (Shift+B)',
  configure(boot) {
    if (!isPlainRecord(boot) || typeof MessageChannel !== 'function') return undefined;
    let channel: MessageChannel;
    try {
      channel = new MessageChannel();
    } catch {
      return undefined;
    }
    const baseWorkers = typeof boot.workers === 'function' ? boot.workers : defaultWorkers;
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
        if (worker && typeof worker.postMessage === 'function') {
          try {
            worker.postMessage({ __arcwardBuildingRenderPort: true, port: entry.port2 }, [
              entry.port2,
            ]);
          } catch {
            closePortQuietly(entry.port2);
          }
        } else {
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.port2Transferred) closePortQuietly(entry.port2);
    };
  },
  apply(app: App) {
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    if (!isPlainRecord(app) || !isPlainRecord(app.spec)) {
      closePortQuietly(renderPort);
      if (pending && !pending.port2Transferred) {
        closePortQuietly(pending.port2);
      }
      return undefined;
    }

    let stopped = false;
    let controller: BuildingBridgeController | undefined;

    void import('../building/boot.ts').then(
      ({ attachBuildingBridge }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          renderPort = null;
          return;
        }
        try {
          controller = attachBuildingBridge(app, { renderPort });
        } catch {
          closePortQuietly(renderPort);
          renderPort = null;
          return;
        }
        if (stopped && controller) {
          const active = controller;
          controller = undefined;
          const port = renderPort;
          renderPort = null;
          try {
            active.stop();
          } catch {
            closePortQuietly(port);
          }
        }
      },
      () => {
        closePortQuietly(renderPort);
        renderPort = null;
      },
    );

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      stopped = true;
      const active = controller;
      controller = undefined;
      const port = renderPort;
      renderPort = null;
      if (active) {
        try {
          active.stop();
        } catch {
          closePortQuietly(port);
        }
      } else {
        closePortQuietly(port);
      }
    };
  },
};

export default flag;
