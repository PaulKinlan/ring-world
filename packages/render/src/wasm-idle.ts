// Shared bounded idle-instance disposal helper for @arcward/render WASM runtimes (#5374, #6419).

export const RENDER_WASM_TIER1_IDLE_MS = 1000;
export const RENDER_WASM_TIER1B_IDLE_MS = 2000;

export interface WasmIdleController {
  touch(): void;
  dispose(): void;
  clear(): void;
}

/**
 * Tracks idle time for a cached WASM instance using `.unref?.()` timers so Node / worker
 * event loops are never held open solely by idle cleanup.
 */
export function createWasmIdleController(
  onDispose: () => void,
  idleMs: number = RENDER_WASM_TIER1_IDLE_MS,
): WasmIdleController {
  let timer: ReturnType<typeof setTimeout> | null = null;

  const clear = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const dispose = (): void => {
    clear();
    onDispose();
  };

  const touch = (): void => {
    clear();
    if (typeof setTimeout !== 'function') return;
    const next = setTimeout(() => {
      timer = null;
      onDispose();
    }, idleMs);
    if (typeof next === 'object' && next !== null && 'unref' in next) {
      (next as { unref?: () => void }).unref?.();
    }
    timer = next;
  };

  return { touch, dispose, clear };
}
