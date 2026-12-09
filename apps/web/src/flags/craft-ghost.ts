// ?flags=craft-ghost (Refs #331, #1115):
// Enables Flycycle / Ship 10 Hz flight trajectory recording, Personal-Best / Ring-Champion
// ghost replay, live +/- split-delta pill, and holographic CraftGhostPass rendering behind a
// lazy import so default bare `/` boots incur zero bundle cost and zero GPU overhead.
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { CraftGhostController } from '../craft-ghost/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const CRAFT_GHOST_FLAG = 'craft-ghost';

interface PendingGhostBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingGhostBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: CRAFT_GHOST_FLAG,
  task: 'ui-craft',
  turnsOn:
    'Personal-Best & Ring-Champion ghost telemetry replay with live split-delta HUD and holographic wake beacon (Shift+R)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingGhostBoot = {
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
            worker.postMessage({ __arcwardCraftGhostPort: true, port: entry.port2 }, [entry.port2]);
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
    let controller: CraftGhostController | undefined;

    void import('../craft-ghost/boot.ts')
      .then(({ attachCraftGhost }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachCraftGhost(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        try {
          obs.error(err, { kind: 'craft_ghost.load' });
        } catch {
          // Isolate telemetry errors during flag load failure.
        }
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
