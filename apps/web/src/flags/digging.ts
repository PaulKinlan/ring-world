// ?flags=digging (task m2-digging-mesh, #516): lazily enables live M2 interactive terrain
// digging, OPFS per-ring edit-log persistence, and zero-`@arcward/core` MessagePort chunk sync
// into `DiggingPass` via a dynamic `import()` so bare `/` startup pays 0 B and 0 CPU.
import { type App, defaultWorkers } from '../app.ts';
import type { DiggingController } from '../digging/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

/** Canonical query flag gating live M2 interactive terrain digging. */
export const DIGGING_FLAG = 'digging';

interface PendingDiggingPorts {
  readonly renderPort1: MessagePort;
  readonly renderPort2: MessagePort;
  renderPort2Transferred: boolean;
  readonly simPort1: MessagePort;
  readonly simPort2: MessagePort;
  simPort2Transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingDiggingPorts[] = [];

function closePortQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: DIGGING_FLAG,
  defaults: { group: 'bare-root-lazy', order: 1 },
  task: 'm2-digging-mesh',
  hub: {
    label: 'Digging',
    milestone: 'm2-craft-audio',
    description:
      'Smooth Surface Nets terrain excavation, core sampling & OPFS edit persistence (Q carve/apply, Shift+Q HUD).',
  },
  turnsOn:
    'Live M2 interactive terrain digging, OPFS edit-log persistence, and DiggingPass mesh sync (Q carve/apply, Shift+Q HUD)',
  configure(boot) {
    if (typeof MessageChannel !== 'function') return undefined;
    const baseWorkers = boot.workers ?? defaultWorkers;
    const renderChannel = new MessageChannel();
    const simChannel = new MessageChannel();
    const entry: PendingDiggingPorts = {
      renderPort1: renderChannel.port1,
      renderPort2: renderChannel.port2,
      renderPort2Transferred: false,
      simPort1: simChannel.port1,
      simPort2: simChannel.port2,
      simPort2Transferred: false,
      claimed: false,
    };
    pendingPorts.push(entry);

    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      if (kind === 'render' && !entry.renderPort2Transferred) {
        entry.renderPort2Transferred = true;
        try {
          worker.postMessage({ __arcwardDiggingRenderPort: true, port: entry.renderPort2 }, [
            entry.renderPort2,
          ]);
        } catch {
          closePortQuietly(entry.renderPort2);
        }
      } else if (kind === 'sim' && !entry.simPort2Transferred) {
        entry.simPort2Transferred = true;
        try {
          worker.postMessage({ __arcwardDiggingSimPort: true, port: entry.simPort2 }, [
            entry.simPort2,
          ]);
        } catch {
          closePortQuietly(entry.simPort2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) {
        closePortQuietly(entry.renderPort1);
        closePortQuietly(entry.simPort1);
      }
      if (!entry.renderPort2Transferred) closePortQuietly(entry.renderPort2);
      if (!entry.simPort2Transferred) closePortQuietly(entry.simPort2);
    };
  },
  apply(app: App) {
    if (!app.spec) return undefined;
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    let simPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.renderPort1;
      simPort = pending.simPort1;
    }

    let stopped = false;
    let controller: DiggingController | undefined;

    mountLazyFlag(
      () => import('../digging/boot.ts'),
      ({ attachDiggingBridge }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          if (simPort) closePortQuietly(simPort);
          return;
        }
        controller = attachDiggingBridge(app, { renderPort, simPort });
      },
      {
        isStopped: () => stopped,
        onError: () => {
          if (renderPort) closePortQuietly(renderPort);
          if (simPort) closePortQuietly(simPort);
        },
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        if (renderPort) closePortQuietly(renderPort);
        if (simPort) closePortQuietly(simPort);
      }
    };
  },
};

export default flag;
