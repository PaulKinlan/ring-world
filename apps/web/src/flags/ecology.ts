// ?flags=ecology (follow-up integration for `worldgen-ecology-grid` & `render-ecology`, #537 / #1261 / #1807):
// Activates the whole-ring coarse ecology simulation, transfers a dedicated MessagePort into
// `workers/render.ts` to drive `EcologyPass`, and lazy-loads the collapsible Ecological Field
// Readout HUD (Shift+E) so default pages pay zero bundle bytes, zero worker overhead, and zero GPU draws.
import { defaultWorkers } from '../app.ts';
import type { EcologyHudController } from '../ecology/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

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
  name: ECOLOGY_FLAG,
  task: 'worldgen-ecology-grid',
  turnsOn:
    'Whole-ring seasonal ecology simulation, GPU pollen/spore field pass, and Field Readout HUD (Shift+E)',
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
            worker.postMessage({ [ECOLOGY_PORT_FLAG]: true, port: entry.port2 }, [entry.port2]);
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
      if (!entry.claimed) {
        closePortQuietly(entry.port1);
      }
      if (!entry.port2Transferred) {
        closePortQuietly(entry.port2);
      }
    };
  },
  apply(app) {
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
    let controller: EcologyHudController | undefined;

    void import('../ecology/boot.ts').then(
      ({ attachEcologyHud }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          renderPort = null;
          return;
        }
        try {
          controller = attachEcologyHud(app, { renderPort });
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
