// ?flags=explorer-avatars (Multiplayer + MCP Phase 2 Render; auto-enabled on /w/ by shared-worlds):
// Enables the 3D Instanced Remote Explorer & AI-Agent Avatar Pass (`ExplorerAvatarsPass`,
// order 349) behind a lazy import so bare `/` boots incur zero bundle/GPU cost
// (Alt+Shift+V toggles client-side hideAgents human-sovereignty filter).
import { obs } from '@arcward/obs';
import { type App, type AppOptions, defaultWorkers } from '../app.ts';
import type { ExplorerAvatarsController } from '../avatars/boot.ts';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const EXPLORER_AVATARS_FLAG = 'explorer-avatars';

export interface PendingAvatarsBoot {
  readonly port1: MessagePort | null;
  readonly port2: MessagePort | null;
  port2Transferred: boolean;
  claimed: boolean;
}

const pendingBoots: PendingAvatarsBoot[] = [];

export function closeAvatarsPortQuietly(port: MessagePort | null): void {
  if (!port) return;
  try {
    port.close();
  } catch {
    // Ignore already-closed or transferred ports.
  }
}

/**
 * Sets up the `MessageChannel` bridge to the render worker for `ExplorerAvatarsPass`
 * (`__arcwardExplorerAvatarsPort`) and registers a cleanup callback. Shared by both
 * `?flags=explorer-avatars` and the `/w/` `shared-worlds` umbrella flag.
 */
export function setupExplorerAvatarsPort(
  opts: AppOptions,
  queue: PendingAvatarsBoot[] = pendingBoots,
): () => void {
  const channel = typeof MessageChannel === 'function' ? new MessageChannel() : null;
  const entry: PendingAvatarsBoot = {
    port1: channel ? channel.port1 : null,
    port2: channel ? channel.port2 : null,
    port2Transferred: false,
    claimed: false,
  };
  queue.push(entry);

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
          closeAvatarsPortQuietly(entry.port2);
        }
      }
      return worker;
    };
  }

  return () => {
    const idx = queue.indexOf(entry);
    if (idx >= 0) queue.splice(idx, 1);
    if (!entry.claimed) closeAvatarsPortQuietly(entry.port1);
    if (!entry.port2Transferred) closeAvatarsPortQuietly(entry.port2);
  };
}

/** Attaches `explorer-avatars` lazily using an optional pre-configured render `MessagePort`. */
export function applyExplorerAvatarsFlag(
  app: App,
  renderPort: MessagePort | null = null,
): () => void {
  let stopped = false;
  let controller: ExplorerAvatarsController | undefined;

  void import('../avatars/boot.ts')
    .then(({ attachExplorerAvatars }) => {
      if (stopped) {
        closeAvatarsPortQuietly(renderPort);
        return;
      }
      controller = attachExplorerAvatars(app, ...(renderPort ? [{ renderPort }] : []));
    })
    .catch((err) => {
      obs.error(err, { kind: 'flags.explorer-avatars.boot' });
      closeAvatarsPortQuietly(renderPort);
    });

  return () => {
    stopped = true;
    if (controller) {
      controller.stop();
      controller = undefined;
    } else {
      closeAvatarsPortQuietly(renderPort);
    }
  };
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
    return setupExplorerAvatarsPort(opts, pendingBoots);
  },
  apply(app) {
    const pending = pendingBoots.shift();
    let renderPort: MessagePort | null = null;
    if (pending) {
      pending.claimed = true;
      renderPort = pending.port1;
    }
    return applyExplorerAvatarsFlag(app, renderPort);
  },
};

export default flag;
