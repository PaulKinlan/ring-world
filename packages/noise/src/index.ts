// @arcward/noise: Periodic lattice noise and fractal combinations that wrap exactly round the ring.
// Public entry point. Other packages may import only from here.

export {
  fbm2Batch,
  fbm2Tile,
  ridged2Batch,
  ridged2Tile,
  warp2Batch,
  warp2Tile,
} from './batch.ts';
export {
  DEFAULT_SMOOTH_RIDGE_K,
  fbm2,
  type Octaves,
  ridged2,
  smoothRidged2,
  warp2,
} from './fractal.ts';
export { gradient2, gradient2d, type Periodic2, value2 } from './lattice.ts';
