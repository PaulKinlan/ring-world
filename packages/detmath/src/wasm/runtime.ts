// Barrel & cross-thread module seeding for @arcward/detmath Wasm runtimes.
// Individual module runners (`elem.ts`, `pow.ts`, `trig.ts`) are split so bundlers tree-shake
// unused Wasm binaries from callers that only need a subset (e.g. dexp/dlog without trig/pow).
import {
  datan,
  datan2,
  dexp,
  dhypot,
  dlog,
  getElemModule,
  getElemWasmBytes,
  seedElemModule,
} from './elem.ts';
import { datan2Batch, dexpBatch, dlogBatch } from './elem-batch.ts';
import { dpow, dpowBatch, getPowModule, getPowWasmBytes, seedPowModule } from './pow.ts';
import {
  dcos,
  dcosBatch,
  dsin,
  dsinBatch,
  dtan,
  dtanBatch,
  getRempio2Module,
  getRempio2WasmBytes,
  getTrigModule,
  getTrigWasmBytes,
  seedRempio2Module,
  seedTrigModule,
} from './trig.ts';

export {
  datan,
  datan2,
  datan2Batch,
  dcos,
  dcosBatch,
  dexp,
  dexpBatch,
  dhypot,
  dlog,
  dlogBatch,
  dpow,
  dpowBatch,
  dsin,
  dsinBatch,
  dtan,
  dtanBatch,
  getElemWasmBytes,
  getPowWasmBytes,
  getRempio2WasmBytes,
  getTrigWasmBytes,
};

/** Compiled WebAssembly modules for structured-clone sharing across workers via `postMessage`. */
export interface DetmathWasmModules {
  readonly elem: WebAssembly.Module;
  readonly pow: WebAssembly.Module;
  readonly rempio2: WebAssembly.Module;
  readonly trig: WebAssembly.Module;
}

/**
 * Returns all four compiled WebAssembly modules (compiling any not yet cached or seeded) without
 * instantiating unused module instances or allocating batch scratch views. Pass the returned
 * object across threads with `postMessage` and install it via `seedDetmathWasmModules`.
 */
export function getDetmathWasmModules(): DetmathWasmModules {
  return {
    elem: getElemModule(),
    pow: getPowModule(),
    rempio2: getRempio2Module(),
    trig: getTrigModule(),
  };
}

/**
 * Installs pre-compiled WebAssembly modules (typically received via structured clone from another
 * thread) for any module slot not yet compiled in this realm, avoiding redundant base64 decoding
 * and compilation on first use. Swapped or foreign modules that do not match the expected slot
 * signature are ignored so they cannot poison lazy instantiation.
 */
export function seedDetmathWasmModules(modules: Partial<DetmathWasmModules>): void {
  if (!modules || typeof modules !== 'object' || Array.isArray(modules)) return;
  if (Object.hasOwn(modules, 'elem')) seedElemModule(modules.elem);
  if (Object.hasOwn(modules, 'pow')) seedPowModule(modules.pow);
  if (Object.hasOwn(modules, 'rempio2')) seedRempio2Module(modules.rempio2);
  if (Object.hasOwn(modules, 'trig')) seedTrigModule(modules.trig);
}
