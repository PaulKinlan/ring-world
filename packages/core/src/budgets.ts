import type { QualityLevel } from './quality.ts';

/** Per-frame budgets at 60 fps, milliseconds (08). One source for tests, benchmarks and the HUD. */
export const FRAME_BUDGET_MS = {
  total: 16.6,
  sim: 2,
  renderCpu: 3,
  /** GPU time on the laptop tier (integrated GPU, 1080p output). */
  gpu: 8,
  /**
   * GPU time on the hero tier (gaming GPU, 1440p output). Provisional: decision
   * 2026-12-08-hero-gpu-budget is proposed, not yet accepted by Paul.
   */
  gpuHero: 12,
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
  /** One sector's ranked notable-feature list in a worker, low-end laptop (20). */
  sectorFeaturesMs: 30,
  /** Nearest notable feature lookup to a point (20). */
  featureLookupUs: 20,
  /** Model pass GPU time at 1080p on an integrated GPU (decision 2026-12-09-own-renderer-for-models). */
  modelsGpuMs: 0.8,
  /** Decoding one runtime model file in a worker. */
  modelLoadMs: 8,
  /** GPU memory for every loaded model's buffers. */
  modelsVramMb: 64,
  /** Model placement for one tile in a worker. */
  modelSitesMs: 1,
} as const;

/** The GPU time each group of passes may spend per frame, in milliseconds, for one tier. */
export interface GpuPassBudgetsMs {
  /** Compute at order 20: look-up tables, scatter and culling, terrain and cloud shadow maps. */
  prepare: number;
  shadows: number;
  sky: number;
  prepass: number;
  ambient: number;
  terrain: number;
  treesAndGroundCover: number;
  sceneCopyAndReflections: number;
  water: number;
  atmosphere: number;
  clouds: number;
  resolveAndPost: number;
}

/**
 * Per-pass GPU budgets of the M1.5 frame for both tiers (34, "GPU budget per frame").
 * The laptop column adds up to 7.8 ms, inside FRAME_BUDGET_MS.gpu; the hero column adds
 * up to FRAME_BUDGET_MS.gpuHero. The hero numbers are provisional with that budget
 * (decision 2026-12-08-hero-gpu-budget, proposed).
 *
 * `skyGpuMs`, `terrainGpuMs` and `atmosphereGpuMs` in BUDGETS are M1's lines for the M1
 * passes at 1080p; they stay until the M1.5 passes replace what they measure.
 */
export const GPU_PASS_BUDGETS_MS: Readonly<Record<QualityLevel, Readonly<GpuPassBudgetsMs>>> = {
  laptop: {
    prepare: 0.4,
    shadows: 0.6,
    sky: 0.5,
    prepass: 0.4,
    ambient: 0,
    terrain: 1.8,
    treesAndGroundCover: 1.3,
    sceneCopyAndReflections: 0.2,
    water: 0.6,
    atmosphere: 0.4,
    clouds: 0.9,
    resolveAndPost: 0.7,
  },
  hero: {
    prepare: 0.6,
    shadows: 1.2,
    sky: 0.6,
    prepass: 0.4,
    ambient: 0.6,
    terrain: 2.2,
    treesAndGroundCover: 2.2,
    sceneCopyAndReflections: 0.5,
    water: 1.2,
    atmosphere: 0.5,
    clouds: 1.4,
    resolveAndPost: 0.6,
  },
};

/**
 * GPU time of what only a closed O'Neill cylinder draws (`ends: 'caps'`, design 36), per tier, in
 * milliseconds: the lines decision 2026-12-09-oneill-cylinder-first-version asks for before
 * cylinders leave their flag. Provisional until measured on real GPUs; a cylinder that misses them
 * stays behind its flag.
 *
 * - `endCapSky`: the analytic end-cap discs and their source lighting, a share of `sky`.
 * - `windowStrips`: Option B window-strip cutouts in terrain, skirt and water, a share of `terrain`.
 * - `effects`: every cylinder-only effect pass together (end-cap veil, mirror glint, city glow,
 *   axial beams, habitat lights). They do not fit inside an existing group, so they are paid for
 *   by `effectsFrom`: the laptop frame's spare 0.2 ms, and on the hero tier part of `clouds`,
 *   since a cylinder's clouds span a few kilometres instead of a ring's whole sky.
 */
export interface CylinderGpuBudgetsMs {
  endCapSky: number;
  windowStrips: number;
  effects: number;
  /** Where `effects` comes from: frame headroom, or that much less for the named pass group. */
  effectsFrom: 'headroom' | keyof GpuPassBudgetsMs;
}

export const CYLINDER_GPU_BUDGETS_MS: Readonly<Record<QualityLevel, Readonly<CylinderGpuBudgetsMs>>> =
  {
    laptop: { endCapSky: 0.15, windowStrips: 0.1, effects: 0.2, effectsFrom: 'headroom' },
    hero: { endCapSky: 0.2, windowStrips: 0.15, effects: 0.4, effectsFrom: 'clouds' },
  };

/**
 * The per-pass GPU budgets of a closed cylinder's frame on one tier: the ring frame's groups, with
 * `effectsFrom` reduced by the cylinder effects, plus those effects. Sums to no more than the
 * tier's GPU frame budget, as `budgets.test.ts` checks.
 */
export function cylinderFrameGpuBudgetsMs(
  tier: QualityLevel,
): Readonly<GpuPassBudgetsMs & { cylinderEffects: number }> {
  const base = GPU_PASS_BUDGETS_MS[tier];
  const cyl = CYLINDER_GPU_BUDGETS_MS[tier];
  const out = { ...base, cylinderEffects: cyl.effects };
  if (cyl.effectsFrom !== 'headroom') out[cyl.effectsFrom] = base[cyl.effectsFrom] - cyl.effects;
  return out;
}
