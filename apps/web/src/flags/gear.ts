// Lazy feature flag `?flags=gear` for Wave M5-C Gear Progression, Survey Lens Visor & Station Repair (#1472, #1808).
// Dynamic import inside `apply(app)` ensures zero extra bytes on bare `/` when off.
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const GEAR_WEB_FLAG = 'gear';
const GEAR_PORT_FLAG = '__arcwardGearPort';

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

const gearFlag: FeatureFlag = {
  name: GEAR_WEB_FLAG,
  task: 'web-gear-flag',
  turnsOn:
    'Survey lenses (Shift+V), pressurized rim suits, shelter beacons & relay repairs (Wave M5-C gear HUD)',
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
            worker.postMessage({ [GEAR_PORT_FLAG]: true, port: entry.port2 }, [entry.port2]);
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
  apply(app) {
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    if (!isPlainRecord(app)) {
      closePortQuietly(renderPort);
      if (pending && !pending.port2Transferred) {
        closePortQuietly(pending.port2);
      }
      return undefined;
    }

    let stopped = false;
    let stopBridge: (() => void) | undefined;

    void import('../gear/index.ts').then(
      ({ startGearBridge }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          renderPort = null;
          return;
        }
        try {
          const handle = startGearBridge(app, { renderPort });
          stopBridge =
            handle && typeof handle.stop === 'function' ? () => handle.stop() : undefined;
        } catch {
          closePortQuietly(renderPort);
          renderPort = null;
          return;
        }
        if (stopped && stopBridge) {
          const stop = stopBridge;
          stopBridge = undefined;
          const port = renderPort;
          renderPort = null;
          try {
            stop();
          } catch {
            closePortQuietly(port);
          }
        }
      },
      () => {
        closePortQuietly(renderPort);
        renderPort = null;
        // Non-fatal fallback if dynamic chunk fails to load.
      },
    );

    let cleaned = false;
    return () => {
      if (cleaned) return;
      cleaned = true;
      stopped = true;
      const stop = stopBridge;
      stopBridge = undefined;
      const port = renderPort;
      renderPort = null;
      if (stop) {
        try {
          stop();
        } catch {
          closePortQuietly(port);
        }
      } else {
        closePortQuietly(port);
      }
    };
  },
};

export default gearFlag;
