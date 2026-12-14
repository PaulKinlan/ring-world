// `?flags=pump-basin` (experimental prototype, #5988, design 55):
// deterministic bounded pumping-station & dry-channel catchment basin repair prototype.
// Bare `/` pays 0 B and 0 CPU until explicitly enabled via URL flag.
import { obs } from '@arcward/obs';
import { type App, defaultWorkers } from '../app.ts';
import type { PumpBasinHandle } from '../pump-basin/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const PUMP_BASIN_FLAG = 'pump-basin';

interface PendingPumpPorts {
  readonly renderPort1: MessagePort;
  readonly renderPort2: MessagePort;
  renderPort2Transferred: boolean;
  readonly simPort1: MessagePort;
  readonly simPort2: MessagePort;
  simPort2Transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingPumpPorts[] = [];

function closeQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: PUMP_BASIN_FLAG,
  stage: 'experimental',
  ownerIssue: 5988,
  reviewBy: '2027-03-01',
  task: 'feat-5988-ring-repairs-pump-basin',
  turnsOn:
    'Pump basin repair prototype: repairable headworks, rising dry-channel shoreline & wading/swimming basin (#5988)',
  configure(boot) {
    if (typeof MessageChannel !== 'function') return undefined;
    const baseWorkers = boot.workers ?? defaultWorkers;
    const renderChannel = new MessageChannel();
    const simChannel = new MessageChannel();
    const entry: PendingPumpPorts = {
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
          worker.postMessage({ __arcwardPumpBasinPort: true, port: entry.renderPort2 }, [
            entry.renderPort2,
          ]);
        } catch {
          closeQuietly(entry.renderPort2);
        }
      } else if (kind === 'sim' && !entry.simPort2Transferred) {
        entry.simPort2Transferred = true;
        try {
          worker.postMessage({ __arcwardPumpBasinSimPort: true, port: entry.simPort2 }, [
            entry.simPort2,
          ]);
        } catch {
          closeQuietly(entry.simPort2);
        }
      }
      return worker;
    };

    return () => {
      const idx = pendingPorts.indexOf(entry);
      if (idx >= 0) pendingPorts.splice(idx, 1);
      if (!entry.claimed) {
        closeQuietly(entry.renderPort1);
        closeQuietly(entry.simPort1);
      }
      if (!entry.renderPort2Transferred) closeQuietly(entry.renderPort2);
      if (!entry.simPort2Transferred) closeQuietly(entry.simPort2);
    };
  },
  apply(app: App) {
    const pending = pendingPorts.shift();
    let renderPort: MessagePort | null = null;
    let simPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.renderPort1;
      simPort = pending.simPort1;
    }

    let stopped = false;
    let handle: PumpBasinHandle | undefined;

    void import('../pump-basin/boot.ts')
      .then(({ attachPumpBasin }) => {
        if (stopped) {
          if (renderPort) closeQuietly(renderPort);
          if (simPort) closeQuietly(simPort);
          return;
        }
        handle = attachPumpBasin(app, { renderPort, simPort });
      })
      .catch((err: unknown) => {
        if (renderPort) closeQuietly(renderPort);
        if (simPort) closeQuietly(simPort);
        obs.error(err, { source: 'pump-basin-flag' });
      });

    return () => {
      stopped = true;
      if (handle) {
        handle.stop();
        handle = undefined;
      } else {
        if (renderPort) closeQuietly(renderPort);
        if (simPort) closeQuietly(simPort);
      }
    };
  },
};

export default flag;
