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

function closePortQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const gearFlag: FeatureFlag = {
  name: GEAR_WEB_FLAG,
  defaults: { group: 'docked-tools', order: 2 },
  task: 'web-gear-flag',
  hub: {
    label: 'Field Gear',
    milestone: 'm5-survival-inventory',
    description:
      'Opt-in Field Gear kit, Survey Lens Visor (Shift+V), beacon (G) & relay (H) (Shift+G).',
  },
  turnsOn:
    'Survey lenses (Shift+V), pressurized rim suits, shelter beacons & relay repairs (Wave M5-C gear HUD)',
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
          worker.postMessage({ [GEAR_PORT_FLAG]: true, port: entry.port2 }, [entry.port2]);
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
  apply(app) {
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    let stopped = false;
    let stopBridge: (() => void) | undefined;

    void import('../gear/index.ts').then(
      ({ startGearBridge }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        const handle = startGearBridge(app, { renderPort });
        stopBridge = () => handle.stop();
      },
      () => {
        if (renderPort) closePortQuietly(renderPort);
        // Non-fatal fallback if dynamic chunk fails to load.
      },
    );

    return () => {
      stopped = true;
      if (!stopBridge && renderPort) closePortQuietly(renderPort);
      stopBridge?.();
      stopBridge = undefined;
    };
  },
};

export default gearFlag;
