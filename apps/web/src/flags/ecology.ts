// ?flags=ecology (follow-up integration for `worldgen-ecology-grid` & `render-ecology`, #537 / #1261 / #1807):
// Activates the whole-ring coarse ecology simulation, transfers a dedicated MessagePort into
// `workers/render.ts` to drive `EcologyPass`, and lazy-loads the collapsible Ecological Field
// Readout HUD (Shift+E) so default pages pay zero bundle bytes, zero worker overhead, and zero GPU draws.
import { defaultWorkers } from '../app.ts';
import type { EcologyHudController } from '../ecology/boot.ts';
import { isExplicitFlag } from '../skeleton/explicit-flag.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical flag name matching `ECOLOGY_FLAG` in `@arcward/worldgen`. */
export const ECOLOGY_FLAG = 'ecology';
/** Matches `ECOLOGY_PORT_FLAG` in `../ecology/render-bridge.ts` (inlined to keep the render bridge lazy). */
const ECOLOGY_PORT_FLAG = '__arcwardEcologyPort';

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
  name: ECOLOGY_FLAG,
  defaults: { group: 'living-ring', order: 1 },
  task: 'worldgen-ecology-grid',
  hub: {
    label: 'Ecology',
    milestone: 'm3-living-ring',
    description:
      'Whole-ring seasonal vitality render bridge, pollen haze & Field Readout (Shift+E).',
  },
  turnsOn:
    'Whole-ring seasonal ecology simulation, GPU pollen/spore field pass, and Field Readout HUD (Shift+E)',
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
          worker.postMessage({ [ECOLOGY_PORT_FLAG]: true, port: entry.port2 }, [entry.port2]);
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
    let controller: EcologyHudController | undefined;

    mountLazyFlag(
      () => import('../ecology/boot.ts'),
      ({ attachEcologyHud }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        controller = attachEcologyHud(app, {
          renderPort,
          // On by default since 2026-12-11: the panel stays closed until its hotkey
          // unless the link names the flag.
          initialVisible: isExplicitFlag(app, flag.name),
        });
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
