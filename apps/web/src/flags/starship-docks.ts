// ?flags=starship-docks (Refs #2827):
// Enables procedural coastal & highland starship landing pads & holographic approach funnels
// (`StarshipDocksPass`, order 232) with live `prefers-reduced-motion` and config bridging
// behind a lazy import so bare `/` boots incur zero extra cold-boot JS or GPU cost.
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import type { StarshipDocksController } from '../starship-docks/boot.ts';

export const STARSHIP_DOCKS_FLAG = 'starship-docks';

interface PendingStarshipDocksBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingStarshipDocksBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: STARSHIP_DOCKS_FLAG,
  task: 'feat-render-starship-docks',
  hub: {
    label: 'Starship Docks',
    milestone: 'other',
    description:
      'Illuminated orbital starship dock silhouettes and beacon pylons poised above ring ports.',
  },
  turnsOn:
    'Grounded octagonal starship landing pads with holographic approach funnels on coastal promontories and plateaus',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingStarshipDocksBoot = {
      port1: channel ? channel.port1 : null,
      port2: channel ? channel.port2 : null,
      port2Transferred: false,
      claimed: false,
    };
    pendingBoots.push(entry);

    if (channel) {
      const baseWorkers = opts.workers ?? defaultWorkers;
      opts.workers = (kind, index) => {
        const worker = baseWorkers(kind, index);
        if (kind === 'render' && !entry.port2Transferred && entry.port2) {
          entry.port2Transferred = true;
          try {
            worker.postMessage({ __arcwardStarshipDocksPort: true, port: entry.port2 }, [
              entry.port2,
            ]);
          } catch {
            closePortQuietly(entry.port2);
          }
        }
        return worker;
      };
    }

    return () => {
      const idx = pendingBoots.indexOf(entry);
      if (idx >= 0) pendingBoots.splice(idx, 1);
      if (!entry.claimed) closePortQuietly(entry.port1);
      if (!entry.port2Transferred) closePortQuietly(entry.port2);
    };
  },
  apply(app) {
    const pending = pendingBoots.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }

    let stopped = false;
    let controller: StarshipDocksController | undefined;

    void import('../starship-docks/boot.ts')
      .then(({ attachStarshipDocks }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachStarshipDocks(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.starship-docks.boot' });
        closePortQuietly(renderPort);
      });

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closePortQuietly(renderPort);
      }
    };
  },
};

export default flag;
