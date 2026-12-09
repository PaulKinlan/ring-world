// ?flags=shadow-squares (Refs #736, #2831):
// Enables Niven Ringworld Orbiting Shadow-Square Eclipse Curtain, Tether Filaments & Rim
// Twilight Glow (`ShadowSquaresPass`) behind a lazy import (0 bundle/GPU cost on bare `/`).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { ShadowSquaresController } from '../shadow-squares/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const SHADOW_SQUARES_FLAG = 'shadow-squares';

interface PendingShadowSquaresBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingShadowSquaresBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: SHADOW_SQUARES_FLAG,
  task: 'feat-render-shadow-squares',
  turnsOn:
    'Niven Ringworld orbiting shadow-square eclipse curtain, tether filaments & diamond-ring horizon glow',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingShadowSquaresBoot = {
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
            worker.postMessage({ __arcwardShadowSquaresPort: true, port: entry.port2 }, [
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
    let controller: ShadowSquaresController | undefined;

    void import('../shadow-squares/boot.ts')
      .then(({ attachShadowSquares }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachShadowSquares(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.shadow-squares.boot' });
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
