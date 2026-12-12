// ?flags=caves-lighting (tasks render-caves-lighting #1312 & web-caves-lighting-flag #1421):
// Lazily wires cave entrance/starwell skylight shafts, SDF skylight probing, guarded Shift+C
// suit-headlamp toggle, and MessagePort delivery into `CavesLightingPass` only when active so
// default `/` pages pay zero bundle bytes, zero CPU cost, and zero GPU cost.
import { type App, defaultWorkers } from '../app.ts';
import type { CavesLightingBootHandle } from '../caves-lighting/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const CAVES_LIGHTING_FLAG = 'caves-lighting';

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
  name: CAVES_LIGHTING_FLAG,
  defaults: { group: 'living-ring', order: 6 },
  task: 'web-caves-lighting-flag',
  hub: {
    label: 'Caves Lighting',
    milestone: 'm4-transit-lore-building',
    description: 'Starwell skylight shafts, Caves Depth/Flood HUD & suit headlamp (Shift+C).',
    implies: ['underground-caves'],
  },
  turnsOn:
    'Skylight/starwell shafts, subterranean SDF enclosure lighting, and suit headlamp (Shift+C) inside caves',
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
          worker.postMessage({ __arcwardCavesLightingPort: true, port: entry.port2 }, [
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
    let handle: CavesLightingBootHandle | undefined;

    mountLazyFlag(
      () => import('../caves-lighting/boot.ts'),
      ({ attachCavesLightingBoot }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        handle = attachCavesLightingBoot(app, { renderPort });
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
