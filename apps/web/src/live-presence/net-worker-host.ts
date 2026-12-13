// Singleton ref-counted main-thread host for the dedicated multiplayer Web Worker
// (`apps/web/src/workers/net.ts`). Shared cleanly across `live-presence`, `avatars`,
// `shared-world`, and `shared-edits` so a `/w/<ring>` tab spawns at most ONE multiplayer worker
// and terminates it cleanly when the last subsystem stops (`refCount === 0`).
import { toTrustedScriptUrl } from '../skeleton/trusted-types.ts';
import netWorkerUrl from '../workers/net.ts?worker&url';
import type { NetWorkerInMessage, NetWorkerOutMessage } from './net-protocol.ts';

export interface NetWorkerHost {
  readonly mode: 'worker' | 'port';
  readonly closed: boolean;
  nextClientId(): number;
  post(msg: NetWorkerInMessage, transfer?: Transferable[]): void;
  subscribe(listener: (msg: NetWorkerOutMessage) => void): () => void;
  /** Marks whether an `explorer-avatars` render port is currently owned by this net worker. */
  setAvatarsDirectAttached(attached: boolean): void;
  isAvatarsDirectAttached(): boolean;
  retain(): void;
  release(): void;
}

interface RawWorkerChannel {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (ev: MessageEvent) => void): void;
  start?(): void;
  terminate?(): void;
  close?(): void;
}

let sharedHost: NetWorkerHost | null = null;
let globalClientIdCounter = 1;

function createHostOverChannel(
  channel: RawWorkerChannel,
  mode: 'worker' | 'port',
  onDispose?: () => void,
): NetWorkerHost {
  const listeners = new Set<(msg: NetWorkerOutMessage) => void>();
  let refCount = 1;
  let closed = false;
  let avatarsDirectCount = 0;

  const onMessage = (ev: MessageEvent): void => {
    if (closed) return;
    const data = ev?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return;
    const msg = data as NetWorkerOutMessage;
    for (const fn of [...listeners]) {
      try {
        fn(msg);
      } catch {
        // Isolate subscriber exceptions.
      }
    }
  };

  try {
    channel.addEventListener('message', onMessage);
    channel.start?.();
  } catch {
    // Ignore listener setup errors on stub channels.
  }

  const dispose = (): void => {
    if (closed) return;
    closed = true;
    listeners.clear();
    avatarsDirectCount = 0;
    try {
      channel.removeEventListener('message', onMessage);
    } catch {
      // Ignore teardown errors.
    }
    try {
      if (mode === 'worker') channel.terminate?.();
      else channel.close?.();
    } catch {
      // Ignore already-closed channels.
    }
    onDispose?.();
  };

  return {
    mode,
    get closed() {
      return closed;
    },
    nextClientId(): number {
      return globalClientIdCounter++;
    },
    post(msg, transfer) {
      if (closed) return;
      try {
        if (transfer && transfer.length > 0) {
          channel.postMessage(msg, transfer);
        } else {
          channel.postMessage(msg);
        }
      } catch {
        // Ignore post errors if worker/port is shutting down.
      }
    },
    subscribe(listener) {
      if (closed || typeof listener !== 'function') return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setAvatarsDirectAttached(attached) {
      avatarsDirectCount = Math.max(0, avatarsDirectCount + (attached ? 1 : -1));
    },
    isAvatarsDirectAttached() {
      return !closed && avatarsDirectCount > 0;
    },
    retain() {
      if (closed) return;
      refCount += 1;
    },
    release() {
      if (closed) return;
      refCount -= 1;
      if (refCount <= 0) {
        dispose();
      }
    },
  };
}

/** True when real browser Web Workers are available (false in Node unit tests). */
export function canSpawnNetWorker(): boolean {
  return typeof Worker === 'function' && typeof window !== 'undefined';
}

/**
 * Acquires (retaining a reference to) the shared multiplayer `net` Web Worker host.
 * Returns `null` cleanly when Web Workers are unavailable (Node tests, stub environments)
 * or construction fails, so callers fall back transparently to in-process execution.
 */
export function acquireSharedNetWorkerHost(factory?: () => Worker): NetWorkerHost | null {
  if (sharedHost && !sharedHost.closed) {
    sharedHost.retain();
    return sharedHost;
  }
  if (!factory && !canSpawnNetWorker()) return null;

  let worker: Worker;
  try {
    worker = factory
      ? factory()
      : new Worker(toTrustedScriptUrl(netWorkerUrl) as unknown as string, {
          type: 'module',
          name: 'arcward-net',
        });
  } catch {
    return null;
  }

  const host = createHostOverChannel(worker as unknown as RawWorkerChannel, 'worker', () => {
    if (sharedHost === host) sharedHost = null;
  });
  sharedHost = host;
  return host;
}

/** Returns the currently active shared net worker host without spawning a new one. */
export function peekSharedNetWorkerHost(): NetWorkerHost | null {
  return sharedHost && !sharedHost.closed ? sharedHost : null;
}

/** Wraps a `MessagePort` as a `NetWorkerHost` for deterministic unit and browser tests. */
export function createPortNetWorkerHost(port: MessagePort): NetWorkerHost {
  return createHostOverChannel(port as unknown as RawWorkerChannel, 'port');
}
