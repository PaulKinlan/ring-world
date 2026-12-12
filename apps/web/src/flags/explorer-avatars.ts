// ?flags=explorer-avatars (Multiplayer + MCP Phase 2 Render):
// Enables the 3D Instanced Remote Explorer & AI-Agent Avatar Pass (`ExplorerAvatarsPass`,
// order 349) behind a lazy import so bare `/` boots incur zero bundle/GPU cost
// (Alt+Shift+V toggles client-side hideAgents human-sovereignty filter).
import { obs } from '@arcward/obs';
import { defaultWorkers } from '../app.ts';
import type { ExplorerAvatarsController } from '../avatars/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const EXPLORER_AVATARS_FLAG = 'explorer-avatars';

interface PendingAvatarsBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingAvatarsBoot[] = [];

function closePortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

const flag: FeatureFlag = {
  name: EXPLORER_AVATARS_FLAG,
  task: 'render-explorer-avatars',
  hub: {
    label: 'Explorer Avatars',
    milestone: 'other',
    description:
      'Visible 3D explorer & badged AI companion avatars moving live across /w/ shared worlds.',
  },
  turnsOn:
    '3D instanced remote explorer & badged AI-Agent avatars with hideAgents filter (Alt+Shift+V)',
  configure(opts) {
    const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
    const entry: PendingAvatarsBoot = {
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
            worker.postMessage({ __arcwardExplorerAvatarsPort: true, port: entry.port2 }, [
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
    let controller: ExplorerAvatarsController | undefined;

    void import('../avatars/boot.ts')
      .then(({ attachExplorerAvatars }) => {
        if (stopped) {
          closePortQuietly(renderPort);
          return;
        }
        controller = attachExplorerAvatars(app, ...(renderPort ? [{ renderPort }] : []));
      })
      .catch((err) => {
        obs.error(err, { kind: 'flags.explorer-avatars.boot' });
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
