// ?flags=system-space (docs/tasks/web-system-space-flag.md, #1411):
// Enables Wave M6-A/B "Beyond the Ring" rim-wall launch ports, whole-ring reveal orbital view,
// and discovered Universe Star Chart + Builders' Gate jumps behind a dynamic import so default
// pages pay zero bundle bytes and zero runtime cost.
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { SystemSpaceController } from '../system-space/boot.ts';

export const SYSTEM_SPACE_FLAG = 'system-space';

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
  name: SYSTEM_SPACE_FLAG,
  defaults: { group: 'docked-tools', order: 3 },
  task: 'web-system-space-flag',
  hub: {
    label: 'System Space',
    milestone: 'm6-beyond-ring',
    description: 'Rim-wall launch ports, star-centered whole-ring reveal & jump chart (Shift+U).',
  },
  turnsOn:
    'Rim-wall launch ports, whole-ring reveal orbital view, and Universe Star Chart (Shift+U)',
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
          worker.postMessage({ __arcwardSystemSpacePort: true, port: entry.port2 }, [entry.port2]);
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
    if (!app.spec) return undefined;
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    let stopped = false;
    let controller: SystemSpaceController | undefined;

    void import('../system-space/boot.ts').then(
      ({ attachSystemSpace }) => {
        if (stopped) {
          if (renderPort) closePortQuietly(renderPort);
          return;
        }
        controller = attachSystemSpace(app, { renderPort });
      },
      (err: unknown) => {
        if (renderPort) closePortQuietly(renderPort);
        obs.error(err, { source: 'system-space-flag' });
      },
    );

    return () => {
      stopped = true;
      if (!controller && renderPort) closePortQuietly(renderPort);
      controller?.stop();
      controller = undefined;
    };
  },
};

export default flag;
