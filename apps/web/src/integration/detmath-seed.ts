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
  stopImmediatePropagation?(): void;
}

export interface SeedWorkerScope {
  addEventListener(type: 'message', listener: (ev: SeedListenerEvent) => void): void;
  removeEventListener(type: 'message', listener: (ev: SeedListenerEvent) => void): void;
}

let cachedModules: DetmathWasmModules | null = null;

function isWasmModule(value: unknown): value is WebAssembly.Module {
  return typeof WebAssembly !== 'undefined' && value instanceof WebAssembly.Module;
}

/** Type guard for the private pre-init @arcward/detmath module seed message. */
export function isDetmathSeedMessage(value: unknown): value is DetmathSeedMessage {
  if (typeof value !== 'object' || value === null) return false;
  const rec = value as Record<string, unknown>;
  if (rec.__arcwardDetmathSeed !== true) return false;
  const mods = rec.modules;
  if (typeof mods !== 'object' || mods === null) return false;
  const m = mods as Record<string, unknown>;
  return (
    isWasmModule(m.elem) && isWasmModule(m.pow) && isWasmModule(m.rempio2) && isWasmModule(m.trig)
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
 * Installs a one-shot `message` listener that must be registered before the worker's own
 * protocol handler. If the first message carries pre-compiled @arcward/detmath modules, they
 * are installed via `seedDetmathWasmModules` and propagation stops; otherwise the event passes
 * through untouched and the listener detaches immediately.
 */
export function installDetmathSeedListener(
  scope: SeedWorkerScope = self as unknown as SeedWorkerScope,
): () => void {
  const onMessage = (ev: SeedListenerEvent) => {
    scope.removeEventListener('message', onMessage);
    if (!isDetmathSeedMessage(ev.data)) return;
    seedDetmathWasmModules(ev.data.modules);
    ev.stopImmediatePropagation?.();
  };
  scope.addEventListener('message', onMessage);
  return () => scope.removeEventListener('message', onMessage);
}
