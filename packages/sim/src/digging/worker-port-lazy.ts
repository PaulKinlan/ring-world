// Zero-worldgen lazy dispatcher for worker `__arcwardDiggingSimPort` and sidekick dig relay (#6362).
import type { RingSpec } from '@arcward/core';
import type { World } from '../core/types.ts';
import type { DiggingSimPortPayload } from '../core/worker-sideband.ts';
import { isFullRingSpec } from '../player/system.ts';

type WorkerPortModule = typeof import('./worker-port.ts');
type WorkerPortSession = InstanceType<WorkerPortModule['DiggingWorkerPortSession']>;

const MAX_DIG_SIM_PENDING = 512;

interface LazyDiggingPortHost {
  handlePayload(msg: DiggingSimPortPayload): void;
  onRingChanged(ring: RingSpec, nextDigKey: string | null): void;
  relayIfNeeded(world: World, sidekickFlag: string): void;
  bindPort(port: MessagePort, onMessage: (ev: MessageEvent) => void): void;
  closePort(onMessage: (ev: MessageEvent) => void): void;
  dispose(onMessage: (ev: MessageEvent) => void): void;
}

let portModPromise: Promise<WorkerPortModule> | null = null;
let cachedPortMod: WorkerPortModule | null = null;

export function loadWorkerPortModule(): Promise<WorkerPortModule> {
  if (cachedPortMod) return Promise.resolve(cachedPortMod);
  portModPromise ??= import('./worker-port.ts').then((mod) => {
    cachedPortMod = mod;
    return mod;
  });
  return portModPromise;
}

/** Creates the worker's lazy digging port host so cold `sim-boot` avoids `worldgen/volume`. */
export function createLazyDiggingPortHost(
  getWorld: () => World | null,
  isDisposed: () => boolean,
): LazyDiggingPortHost {
  let diggingPort: MessagePort | null = null;
  let activeDigRingKey: string | null = null;
  let session: WorkerPortSession | null = null;
  const pending: DiggingSimPortPayload[] = [];
  let queueChain: Promise<void> = Promise.resolve();

  const ensureSession = (mod: WorkerPortModule): WorkerPortSession => {
    session ??= new mod.DiggingWorkerPortSession();
    return session;
  };

  const dispatchWithWorld = (world: World, msg: DiggingSimPortPayload): void => {
    if (cachedPortMod) {
      ensureSession(cachedPortMod).handlePayload(world, msg, diggingPort, activeDigRingKey);
      return;
    }
    const targetRing = world.ring;
    const targetKey = activeDigRingKey;
    queueChain = queueChain.then(async () => {
      const mod = await loadWorkerPortModule();
      if (isDisposed() || getWorld() !== world || world.ring !== targetRing) return;
      ensureSession(mod).handlePayload(world, msg, diggingPort, targetKey);
    });
  };

  const closePort = (onMessage: (ev: MessageEvent) => void): void => {
    if (!diggingPort) return;
    const prev = diggingPort;
    diggingPort = null;
    try {
      prev.removeEventListener('message', onMessage);
    } catch {
      // Ignore stale listener removal errors.
    }
    try {
      prev.close();
    } catch {
      // Ignore already-closed ports.
    }
  };

  return {
    handlePayload(msg) {
      if (isDisposed()) return;
      const world = getWorld();
      if (!world?.ring || !isFullRingSpec(world.ring)) {
        if (pending.length >= MAX_DIG_SIM_PENDING) pending.shift();
        pending.push(msg);
        return;
      }
      dispatchWithWorld(world, msg);
    },

    onRingChanged(ring, nextDigKey) {
      if (nextDigKey !== activeDigRingKey) {
        session?.resetRelay();
      }
      activeDigRingKey = nextDigKey;
      const world = getWorld();
      if (pending.length > 0 && world && isFullRingSpec(ring)) {
        for (const item of pending.splice(0)) {
          if (item) dispatchWithWorld(world, item);
        }
      }
    },

    relayIfNeeded(world, sidekickFlag) {
      if (!diggingPort || !activeDigRingKey || !world.flags.has(sidekickFlag)) return;
      if (cachedPortMod) {
        ensureSession(cachedPortMod).relay(world, diggingPort, activeDigRingKey);
        return;
      }
      const targetKey = activeDigRingKey;
      queueChain = queueChain.then(async () => {
        const mod = await loadWorkerPortModule();
        if (isDisposed() || getWorld() !== world || activeDigRingKey !== targetKey) return;
        ensureSession(mod).relay(world, diggingPort, targetKey);
      });
    },

    bindPort(port, onMessage) {
      if (isDisposed()) {
        try {
          port.close();
        } catch {
          // Ignore already-closed ports.
        }
        return;
      }
      if (diggingPort === port) return;
      closePort(onMessage);
      diggingPort = port;
      try {
        port.addEventListener('message', onMessage);
        port.start?.();
      } catch {
        // Isolate stubbed or closed port errors.
      }
    },

    closePort,

    dispose(onMessage) {
      pending.length = 0;
      session = null;
      closePort(onMessage);
    },
  };
}
