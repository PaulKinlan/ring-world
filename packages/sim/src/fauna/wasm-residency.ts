// Per-world WASM SoA residency tracking and lazy ground-cache synchronization
// so steady-state ticks keep creature, herd, and terrain cache buffers resident in WASM
// linear memory without cross-ring or cross-world leakage (#6152, #6076, #1445).

export interface FaunaWasmResidency {
  bufGen: number;
  cacheGen: number;
  herdGen: number;
  cacheInWasm: boolean;
  flushCacheFromWasm: (() => void) | null;
}

const activeEvictors = new Set<() => void>();

/** Registers a module-level evictor run when WASM fallback is toggled on in tests. */
export function registerFaunaWasmEvictor(evict: () => void): void {
  activeEvictors.add(evict);
}

/** Flushes all active WASM-resident state back to JS before falling back to pure TS. */
export function evictAllFaunaWasmResidency(): void {
  for (const evict of activeEvictors) {
    evict();
  }
}

export function createFaunaWasmResidency(): FaunaWasmResidency {
  return {
    bufGen: 1,
    cacheGen: 1,
    herdGen: 1,
    cacheInWasm: false,
    flushCacheFromWasm: null,
  };
}

/** Synchronizes `FaunaGroundCache` arrays from WASM linear memory if WASM holds newer state. */
export function flushFaunaGroundCacheIfResident(residency?: FaunaWasmResidency | null): void {
  if (!residency?.cacheInWasm) return;
  const flush = residency.flushCacheFromWasm;
  residency.cacheInWasm = false;
  residency.flushCacheFromWasm = null;
  if (flush) flush();
}

export function markFaunaCreaturesMutated(
  residency?: FaunaWasmResidency | null,
  cacheMutated = false,
): void {
  if (!residency) return;
  residency.bufGen = (residency.bufGen + 1) | 0;
  if (cacheMutated) {
    residency.cacheGen = (residency.cacheGen + 1) | 0;
  }
}

export function markFaunaHerdsMutated(residency?: FaunaWasmResidency | null): void {
  if (!residency) return;
  residency.herdGen = (residency.herdGen + 1) | 0;
}

export function resetFaunaWasmResidency(residency?: FaunaWasmResidency | null): void {
  if (!residency) return;
  residency.cacheInWasm = false;
  residency.flushCacheFromWasm = null;
  residency.bufGen = (residency.bufGen + 1) | 0;
  residency.cacheGen = (residency.cacheGen + 1) | 0;
  residency.herdGen = (residency.herdGen + 1) | 0;
}
