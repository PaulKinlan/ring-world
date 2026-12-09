// ?flags=digging (task m2-digging-mesh, #516): lazily enables live M2 interactive terrain
// digging, OPFS per-ring edit-log persistence, and zero-`@arcward/core` MessagePort chunk sync
// into `DiggingPass` via a dynamic `import()` so bare `/` startup pays 0 B and 0 CPU.
import { type App, defaultWorkers } from '../app.ts';
import type { DiggingController } from '../digging/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

/** Canonical query flag gating live M2 interactive terrain digging. */
export const DIGGING_FLAG = 'digging';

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
  name: DIGGING_FLAG,
  task: 'm2-digging-mesh',
  turnsOn:
    'Live M2 interactive terrain digging, OPFS edit-log persistence, and DiggingPass mesh sync (Q carve/apply, Shift+Q HUD)',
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
          worker.postMessage({ __arcwardDiggingRenderPort: true, port: entry.port2 }, [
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
    let controller: DiggingController | undefined;

    void import('../digging/boot.ts').then(
      ({ attachDiggingBridge }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        controller = attachDiggingBridge(app, { renderPort });
      },
      () => {
        if (renderPort) closePortQuietly(renderPort);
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
