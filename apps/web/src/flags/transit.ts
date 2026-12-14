// Lazy ?flags=transit feature flag (`web-transit-flag`, #1355):
// Wires under-floor tube & rim-wall transit discovery, compressed 8-22 s ring rides,
// GPU ride speed-line MessagePort bridge, and the dormant Transit Network HUD (KeyZ) only when
// `?flags=transit` is active so default `/` page loads pay zero bundle/DOM/CPU/GPU cost.
import { type App, defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { TransitBootHandle } from '../transit/boot.ts';

export const TRANSIT_FLAG = 'transit';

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
  name: TRANSIT_FLAG,
  defaults: { group: 'world-objects', order: 6 },
  task: 'web-transit-flag',
  hub: {
    label: 'Transit',
    milestone: 'm4-transit-lore-building',
    description: 'Rim express tubes, maglev AudioWorklet hum, station chimes & HUD (KeyZ).',
  },
  turnsOn:
    'Under-floor tube & rim-wall transit selector (KeyZ), compressed 8-22 s journeys, and WCAG-safe shadow flicker HUD',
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
          worker.postMessage({ __arcwardTransitRidePort: true, port: entry.port2 }, [entry.port2]);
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
    let handle: TransitBootHandle | undefined;

    mountLazyFlag(
      () => import('../transit/boot.ts'),
      ({ attachTransitBoot }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        handle = attachTransitBoot(app, { renderPort, progressiveTrunkScan: true });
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
      if (handle) {
        handle.stop();
        handle = undefined;
      } else if (renderPort) {
        closePortQuietly(renderPort);
      }
    };
  },
};

export default flag;
