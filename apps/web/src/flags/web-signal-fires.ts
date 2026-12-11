// ?flags=signal-fires (task web-signal-fires, #4926, design 52): light a fire where you
// stand, feed it, and see your own fires in a short list and as warm points on the arch.
// Single-player: fires are saved in this browser only. The same flag name switches on the
// `signal-fires` render pass in the render worker; this file hands that worker a private
// MessagePort for the fires. Heavy code stays behind a dynamic import.
import { defaultWorkers } from '../app.ts';
import type { SignalFiresController } from '../signal-fires/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SIGNAL_FIRES_FLAG = 'signal-fires';

interface PendingBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  transferred: boolean;
  claimed: boolean;
}

const pending: PendingBoot[] = [];

function closeQuietly(port: MessagePort | null | undefined): void {
  try {
    port?.close();
  } catch {
    // Already closed or transferred.
  }
}

const flag: FeatureFlag = {
  name: SIGNAL_FIRES_FLAG,
  task: 'web-signal-fires',
  turnsOn:
    'Signal fires: light a fire where you stand, feed it, and see your fires in a list and as warm points on the arch (saved in this browser)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingBoot = {
      port1: channel?.port1 ?? null,
      port2: channel?.port2 ?? null,
      transferred: false,
      claimed: false,
    };
    pending.push(entry);
    if (entry.port2) {
      const base = opts.workers ?? defaultWorkers;
      opts.workers = (kind, index) => {
        const worker = base(kind, index);
        if (kind === 'render' && !entry.transferred && entry.port2) {
          entry.transferred = true;
          try {
            worker.postMessage({ __arcwardSignalFiresPort: true, port: entry.port2 }, [
              entry.port2,
            ]);
          } catch {
            // A test double that cannot take a port: the panel still works, nothing is drawn.
            closeQuietly(entry.port2);
          }
        }
        return worker;
      };
    }
    return () => {
      const i = pending.indexOf(entry);
      if (i >= 0) pending.splice(i, 1);
      if (!entry.claimed) closeQuietly(entry.port1);
      if (!entry.transferred) closeQuietly(entry.port2);
    };
  },
  apply(app) {
    const entry = pending.shift();
    if (entry) entry.claimed = true;
    const renderPort = entry?.port1 ?? null;
    let stopped = false;
    let controller: SignalFiresController | undefined;
    void import('../signal-fires/boot.ts').then(
      ({ attachSignalFires }) => {
        if (stopped) {
          closeQuietly(renderPort);
          return;
        }
        controller = attachSignalFires(app, { renderPort });
      },
      () => {
        // An optional feature: a failed load never stops the game.
        closeQuietly(renderPort);
      },
    );
    return () => {
      stopped = true;
      if (controller) controller.stop();
      else closeQuietly(renderPort);
      controller = undefined;
    };
  },
};

export default flag;
