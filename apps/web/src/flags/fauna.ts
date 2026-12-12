// ?flags=fauna (docs/tasks/web-fauna-flag.md, #1356):
// Enables Wave M3-B procedural ring-native fauna (local < 400 m steering, vertex-animated
// instanced rendering via a private MessagePort bridge, and gesture-gated stereo wildlife
// audio + accessibility cues). Heavy modules stay behind a lazy dynamic import so bare `/`
// pays zero bundle bytes, zero worker overhead, and zero CPU cost.
import { defaultWorkers } from '../app.ts';
import type { FaunaController } from '../fauna/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const FAUNA_FLAG = 'fauna';
const FAUNA_PORT_FLAG = '__arcwardFaunaPort';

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
  name: FAUNA_FLAG,
  defaults: { group: 'living-ring', order: 0 },
  task: 'web-fauna-flag',
  hub: {
    label: 'Fauna',
    milestone: 'm3-living-ring',
    description: 'Boid herds, Creature Field Guide HUD (Shift+K), and directional animal calls.',
  },
  turnsOn:
    'Procedural ring-native fauna steering (< 400 m), instanced wildlife rendering, and spatial calls',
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
          worker.postMessage({ [FAUNA_PORT_FLAG]: true, port: entry.port2 }, [entry.port2]);
        } catch {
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
    let controller: FaunaController | undefined;

    const explicit = Array.isArray(app.address?.flags) && app.address.flags.includes(FAUNA_FLAG);

    mountLazyFlag(
      () => import('../fauna/boot.ts'),
      ({ attachFaunaExperience }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        controller = attachFaunaExperience(app, { renderPort, showGuideTrigger: explicit });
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
      const hadController = controller !== undefined;
      controller?.stop();
      controller = undefined;
      if (!hadController && renderPort) {
        closePortQuietly(renderPort);
      }
      renderPort = null;
    };
  },
};

export default flag;
