// Shares pre-compiled @arcward/detmath WebAssembly.Module objects from the page thread to
// freshly spawned workers via structured-clone postMessage (#342), avoiding redundant base64
// decode and Wasm compilation across render, sim, worldgen, and start-view worker contexts.
// Does not instantiate unused Wasm modules or alter the @arcward/core message protocol.
import {
  type DetmathWasmModules,
  getDetmathWasmModules,
  seedDetmathWasmModules,
} from '@arcward/detmath';

export interface DetmathSeedMessage {
  readonly __arcwardDetmathSeed: true;
  readonly modules: DetmathWasmModules;
}

interface SeedListenerEvent {
  readonly data: unknown;
  readonly ports?: readonly MessagePort[];
  stopImmediatePropagation?(): void;
}

export interface BootstrapWorkerScope {
  addEventListener(type: 'message', listener: (ev: SeedListenerEvent) => void): void;
  removeEventListener(type: 'message', listener: (ev: SeedListenerEvent) => void): void;
  dispatchEvent(event: Event): boolean;
  start?(): void;
}

export const MAX_SEED_BUFFERED_MESSAGES = 256;

let cachedModules: DetmathWasmModules | null = null;

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

function isWasmModule(value: unknown): value is WebAssembly.Module {
  return typeof WebAssembly !== 'undefined' && value instanceof WebAssembly.Module;
}

/** Type guard for the private pre-init @arcward/detmath module seed message. */
export function isDetmathSeedMessage(value: unknown): value is DetmathSeedMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (ownProp(value, '__arcwardDetmathSeed') !== true) return false;
  const mods = ownProp(value, 'modules');
  if (typeof mods !== 'object' || mods === null || Array.isArray(mods)) return false;
  return (
    isWasmModule(ownProp(mods, 'elem')) &&
    isWasmModule(ownProp(mods, 'pow')) &&
    isWasmModule(ownProp(mods, 'rempio2')) &&
    isWasmModule(ownProp(mods, 'trig'))
  );
}

/**
 * Compiles the four <= 4 KiB @arcward/detmath Wasm modules at most once in the caller realm
 * (without instantiating them) and posts them to `worker` before its protocol `init` message.
 * Failures are swallowed so the worker falls back seamlessly to lazy self-compilation.
 */
export function seedWorkerDetmath<W extends Pick<Worker, 'postMessage'>>(worker: W): W {
  try {
    cachedModules ??= getDetmathWasmModules();
    const msg: DetmathSeedMessage = { __arcwardDetmathSeed: true, modules: cachedModules };
    worker.postMessage(msg);
  } catch {
    // Fall back to each worker's lazy per-module compilation if compiling or structured-cloning
    // WebAssembly.Module is unavailable in this environment.
  }
  return worker;
}

/**
 * Defers dynamically importing a worker's runtime graph until the first message arrives so
 * pre-compiled `@arcward/detmath` modules are installed *before* imported modules evaluate
 * (for example `packages/noise/src/lattice.ts`, which calls `dcos`/`dsin` at module load).
 *
 * If the first message carries valid pre-compiled modules, it is consumed via
 * `seedDetmathWasmModules` prior to calling `loadAndStart`. Every other message — including
 * the first message when a worker is started without seeding, and any messages delivered
 * while `loadAndStart` is awaiting dynamic imports — is buffered and replayed in FIFO order
 * once `loadAndStart` resolves.
 */
export function bootstrapSeededWorker(
  loadAndStart: () => Promise<void>,
  scope: BootstrapWorkerScope = self as unknown as BootstrapWorkerScope,
): () => void {
  const buffered: Array<{ data: unknown; ports: MessagePort[] }> = [];
  let started = false;
  let disposed = false;

  const closePorts = (ports: readonly MessagePort[]) => {
    for (const port of ports) {
      try {
        port.close();
      } catch {
        // Port may already be closed or neutered.
      }
    }
  };

  const closeBufferedPorts = () => {
    for (const entry of buffered) {
      closePorts(entry.ports);
    }
    buffered.length = 0;
  };

  const runStart = async () => {
    try {
      await loadAndStart();
    } catch (err) {
      scope.removeEventListener('message', onEarlyMessage);
      closeBufferedPorts();
      if (!disposed) {
        queueMicrotask(() => {
          throw err;
        });
      }
      return;
    }
    scope.removeEventListener('message', onEarlyMessage);
    if (disposed) {
      closeBufferedPorts();
      return;
    }
    const queued = buffered.splice(0);
    for (let i = 0; i < queued.length; i++) {
      const entry = queued[i] as { data: unknown; ports: MessagePort[] };
      if (disposed) {
        for (let j = i; j < queued.length; j++) {
          const rest = queued[j];
          if (rest) closePorts(rest.ports);
        }
        return;
      }
      scope.dispatchEvent(new MessageEvent('message', { data: entry.data, ports: entry.ports }));
    }
  };

  const enqueue = (ev: SeedListenerEvent) => {
    const ports = Array.isArray(ev.ports) ? [...ev.ports] : [];
    if (buffered.length >= MAX_SEED_BUFFERED_MESSAGES) {
      const dropped = buffered.shift();
      if (dropped) closePorts(dropped.ports);
    }
    buffered.push({ data: ev.data, ports });
  };

  const onEarlyMessage = (ev: SeedListenerEvent) => {
    if (disposed || !ev) return;
    ev.stopImmediatePropagation?.();
    if (!started) {
      started = true;
      if (isDetmathSeedMessage(ev.data)) {
        try {
          seedDetmathWasmModules(ev.data.modules);
        } catch {
          // Fall back to lazy self-compilation if installing pre-compiled modules fails.
        }
        void runStart();
        return;
      }
      enqueue(ev);
      void runStart();
      return;
    }
    if (isDetmathSeedMessage(ev.data)) return;
    enqueue(ev);
  };

  scope.addEventListener('message', onEarlyMessage);
  scope.start?.();
  return () => {
    disposed = true;
    closeBufferedPorts();
    try {
      scope.removeEventListener('message', onEarlyMessage);
    } catch {
      // Isolate teardown listener errors.
    }
  };
}
