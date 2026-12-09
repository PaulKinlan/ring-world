// Re-exports for the synchronous WebAssembly transit anchor & A* routing kernel (#1590).
export {
  fillAnchorArraysWasm,
  getTransitKernelWasmBytes,
  getTransitKernelWasmModule,
  isTransitWasmActive,
  MAX_WASM_TRANSIT_NODES,
  MAX_WASM_TRANSIT_ROWS,
  setForceTransitTsFallback,
  solveTransitRouteWasm,
  transitStateFromCode,
  type WasmRouteResult,
} from './runtime.ts';
