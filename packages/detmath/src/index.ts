// @arcward/detmath: deterministic maths for world generation (plan section 3, rule 1).
// Every function is built only from exactly specified operations (IEEE 754 WebAssembly f64
// instructions for transcendental functions, plus exact arithmetic helpers), so it returns
// the same bits on every engine and machine. Use these instead of Math.sin, Math.exp and
// friends in generation code.
// Public entry point. Other packages may import only from here.

export { clamp, dsqrt, floorMod, fract, lerp, smoothstep } from './basic.ts';
export {
  type DetmathWasmModules,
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
  getDetmathWasmModules,
  seedDetmathWasmModules,
} from './wasm/runtime.ts';
