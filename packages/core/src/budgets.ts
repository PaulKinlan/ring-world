/** Per-frame budgets at 60 fps, milliseconds (08). One source for tests, benchmarks and the HUD. */
export const FRAME_BUDGET_MS = {
  total: 16.6,
  sim: 2,
  renderCpu: 3,
  gpu: 8,
  ui: 1,
  mainThread: 2,
  headroom: 2.6,
} as const;

/** Other budgets from 08 and plan section 7. */
export const BUDGETS = {
  /** Nothing blocks the main thread longer than this, ever. */
  mainThreadBlockMs: 50,
  firstViewMs: 5000,
  /** One terrain tile in a worker, low-end laptop. */
  tileGenMs: 4,
  /** Whole overview, split over the pool. */
  overviewMs: 300,
  /** One full-detail height query. */
  heightAtUs: 5,
  /** Sky pass GPU time at 1080p on an integrated GPU. */
  skyGpuMs: 1.5,
  terrainGpuMs: 4,
  atmosphereGpuMs: 1,
  /** One water query (35). */
  waterAtUs: 2,
  /** One province's water network in a worker. */
  waterNetworkMs: 50,
  /** Water pass GPU time at 1080p on an integrated GPU. */
  waterGpuMs: 0.6,
} as const;
