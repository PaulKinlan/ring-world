// Per-world WASM SoA residency tracking and lazy ground-cache synchronization
// so steady-state ticks keep creature, herd, and terrain cache buffers resident in WASM
// linear memory without cross-ring or cross-world leakage (#6152, #6076, #1445).

export interface FaunaWasmResidency {
  bufGen: number;
  cacheGen: number;
  herdGen: number;
  deferFlush: boolean;
  cacheInWasm: boolean;
  flushCacheFromWasm: (() => void) | null;
  creaturesInWasm: boolean;
  flushCreaturesFromWasm: (() => void) | null;
  herdsInWasm: boolean;
  flushHerdsFromWasm: (() => void) | null;
  residentHerdTs0: Float64Array | null;
  residentHerdS: Float32Array | null;
  residentHerdU: Float64Array | null;
  residentHerdFlee: Float32Array | null;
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

export function createFaunaWasmResidency(deferFlush = false): FaunaWasmResidency {
  return {
    bufGen: 1,
    cacheGen: 1,
    herdGen: 1,
    deferFlush,
    cacheInWasm: false,
    flushCacheFromWasm: null,
    creaturesInWasm: false,
    flushCreaturesFromWasm: null,
    herdsInWasm: false,
    flushHerdsFromWasm: null,
    residentHerdTs0: null,
    residentHerdS: null,
    residentHerdU: null,
    residentHerdFlee: null,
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

/** Synchronizes `FaunaCreatureBuffer` arrays from WASM linear memory if WASM holds newer state. */
export function flushFaunaCreaturesIfResident(residency?: FaunaWasmResidency | null): void {
  if (!residency?.creaturesInWasm) return;
  const flush = residency.flushCreaturesFromWasm;
  residency.creaturesInWasm = false;
  residency.flushCreaturesFromWasm = null;
  if (flush) flush();
}

/** Synchronizes `ActiveHerdBuffer` arrays from WASM linear memory if WASM holds newer state. */
export function flushFaunaHerdsIfResident(residency?: FaunaWasmResidency | null): void {
  if (!residency?.herdsInWasm) return;
  const flush = residency.flushHerdsFromWasm;
  residency.herdsInWasm = false;
  residency.flushHerdsFromWasm = null;
  if (flush) flush();
}

export function markFaunaCreaturesMutated(
  residency?: FaunaWasmResidency | null,
  cacheMutated = false,
): void {
  if (!residency) return;
  residency.creaturesInWasm = false;
  residency.flushCreaturesFromWasm = null;
  residency.bufGen = (residency.bufGen + 1) | 0;
  if (cacheMutated) {
    residency.cacheInWasm = false;
    residency.flushCacheFromWasm = null;
    residency.cacheGen = (residency.cacheGen + 1) | 0;
  }
}

export function markFaunaHerdsMutated(residency?: FaunaWasmResidency | null): void {
  if (!residency) return;
  residency.herdsInWasm = false;
  residency.flushHerdsFromWasm = null;
  residency.herdGen = (residency.herdGen + 1) | 0;
}

export function resetFaunaWasmResidency(residency?: FaunaWasmResidency | null): void {
  if (!residency) return;
  residency.cacheInWasm = false;
  residency.flushCacheFromWasm = null;
  residency.creaturesInWasm = false;
  residency.flushCreaturesFromWasm = null;
  residency.herdsInWasm = false;
  residency.flushHerdsFromWasm = null;
  residency.residentHerdTs0 = null;
  residency.residentHerdS = null;
  residency.residentHerdU = null;
  residency.residentHerdFlee = null;
  residency.bufGen = (residency.bufGen + 1) | 0;
  residency.cacheGen = (residency.cacheGen + 1) | 0;
  residency.herdGen = (residency.herdGen + 1) | 0;
}
