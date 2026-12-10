// @arcward/noise: Periodic lattice noise and fractal combinations that wrap exactly round the ring.
// Public entry point. Other packages may import only from here.
export { fbm2, type Octaves, ridged2, warp2 } from './fractal.ts';
export { gradient2, gradient2d, type Periodic2, value2 } from './lattice.ts';
export {
  fbm2Batch,
  fbm2Tile,
  fbm2Wasm,
  getNoiseFractalWasmBytes,
  getNoiseTileWasmBytes,
  getNoiseWarpWasmBytes,
  getNoiseWasmModules,
  isNoiseWasmAvailable,
  type NoiseWasmModules,
  ridged2Batch,
  ridged2Tile,
  ridged2Wasm,
  seedNoiseWasmModules,
  warp2Batch,
  warp2Tile,
  warp2Wasm,
} from './wasm/runtime.ts';
