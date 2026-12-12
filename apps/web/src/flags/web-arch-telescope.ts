// ?flags=arch-telescope (task web-arch-telescope, #4932, design 54): raise a telescope, point
// it at the arch and zoom from 4 to 200 times; a readout names the place, one press pins it
// as a waypoint and, where quick jump is switched on, another goes there. The same flag name
// switches on the `arch-telescope` render pass in the render worker; this file hands that
// worker a private MessagePort for the aim and the far-ground picture. Heavy code stays
// behind a dynamic import.
import { defaultWorkers } from '../app.ts';
import type { ArchTelescopeController } from '../arch-telescope/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const ARCH_TELESCOPE_FLAG = 'arch-telescope';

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
  name: ARCH_TELESCOPE_FLAG,
  stage: 'opt-in',
  task: 'web-arch-telescope',
  hub: {
    label: 'Arch Telescope',
    milestone: 'm3-living-ring',
    description:
      'Raise a 4x-200x telescope (.) to inspect distant terrain & arch structures and pin waypoints.',
  },
  turnsOn:
    'Arch telescope: press . to raise it, zoom on the arch with the wheel or a pinch, read the place, pin it as a waypoint (travel needs quick-jump)',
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
            worker.postMessage({ __arcwardArchTelescopePort: true, port: entry.port2 }, [
              entry.port2,
            ]);
          } catch {
            // A test double that cannot take a port: the readout still works, nothing is drawn.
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
    let controller: ArchTelescopeController | undefined;
    void import('../arch-telescope/boot.ts').then(
      ({ attachArchTelescope }) => {
        if (stopped) {
          closeQuietly(renderPort);
          return;
        }
        controller = attachArchTelescope(app, { renderPort });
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
