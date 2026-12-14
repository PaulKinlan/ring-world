// ?flags=world-screens (task web-world-screen-atlas, #4899, design 44: Screens in the world):
// Lazily raises the live `ring-atlas` HTML in front of the camera as a hand-held tablet when
// HTML-in-canvas is supported, streams textures/poses over a private Render Worker MessagePort,
// or preserves the ordinary atlas panel fallback cleanly.
// Zero eager `@arcward/ui` or `@arcward/render` imports on bare `/`.
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';
import type { WorldScreensBootHandle } from '../world-screens/boot.ts';

/** Canonical query flag enabling hand-held and world-space HTML-in-canvas screens (W4). */
export const WORLD_SCREENS_FLAG = 'world-screens';

interface PendingPort {
  readonly port1: MessagePort;
  readonly port2: MessagePort;
  transferred: boolean;
  claimed: boolean;
}

const pendingPorts: PendingPort[] = [];

function closePortQuietly(port: MessagePort): void {
  try {
    port.close();
  } catch {
    // Ignore closed/transferred ports.
  }
}

const flag: FeatureFlag = {
  name: WORLD_SCREENS_FLAG,
  defaults: { group: 'world-objects', order: 5 },
  stage: 'core',
  task: 'web-world-screen-atlas',
  hub: {
    label: '3D World Screens',
    milestone: 'm4-transit-lore-building',
    description:
      'Hand-held 3D world atlas tablet, transit station departures boards (with Transit) & Flycycle/Ship cockpit panels via HTML-in-Canvas when supported (accessible DOM fallback elsewhere).',
  },
  turnsOn:
    'Hand-held 3D world atlas tablet, transit station departures boards (require ?flags=transit as well), and Flycycle/Ship cockpit panels (HTML-in-canvas when supported, falling back to plain panels cleanly)',
  configure(boot) {
    if (typeof MessageChannel !== 'function') return undefined;
    const baseWorkers = boot.workers ?? defaultWorkers;
    const channel = new MessageChannel();
    const entry: PendingPort = {
      port1: channel.port1,
      port2: channel.port2,
      transferred: false,
      claimed: false,
    };
    pendingPorts.push(entry);

    boot.workers = (kind, index) => {
      const worker = baseWorkers(kind, index);
      if (kind === 'render' && !entry.transferred) {
        entry.transferred = true;
        try {
          worker.postMessage({ __arcwardWorldScreensPort: true, port: entry.port2 }, [entry.port2]);
        } catch {
          closePortQuietly(entry.port2);
        }
      }
      return worker;
    };
    return undefined;
  },
  apply(app) {
    let stopped = false;
    let handle: WorldScreensBootHandle | null = null;
    const pending = pendingPorts.find((p) => !p.claimed) ?? null;
    if (pending) pending.claimed = true;

    mountLazyFlag(
      () => import('../world-screens/boot.ts'),
      ({ attachWorldScreens }) => {
        if (stopped) {
          if (pending) closePortQuietly(pending.port1);
          return;
        }
        handle = attachWorldScreens(app, {
          renderPort: pending?.port1 ?? null,
          deferHeavyInit: true,
        });
      },
      {
        isStopped: () => stopped,
        onError: (err) => {
          if (!stopped) obs.error(err, { source: 'world-screens-flag' });
        },
      },
    );

    return () => {
      stopped = true;
      handle?.stop();
      handle = null;
      if (pending) {
        const idx = pendingPorts.indexOf(pending);
        if (idx >= 0) pendingPorts.splice(idx, 1);
        closePortQuietly(pending.port1);
        if (!pending.transferred) closePortQuietly(pending.port2);
      }
    };
  },
};

export default flag;
