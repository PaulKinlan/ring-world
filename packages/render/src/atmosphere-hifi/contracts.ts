// Temporary additive mirrors of `docs/tasks/contract-render-hifi.md` and `#80` contracts.
// TODO(#151): Replace these mirrors with `@arcward/core` imports once PR #151 merges.
import type { Quality } from '@arcward/core';

/** M1.5 frame pass ordering (docs/design/34-rendering-pipeline.md, contract-render-hifi.md). */
export const HIFI_PASS_ORDER = {
  prepare: 20,
  shadows: 50,
  sky: 100,
  prepass: 150,
  ambient: 160,
  terrain: 200,
  trees: 220,
  groundcover: 240,
  sceneCopy: 270,
  reflections: 275,
  water: 280,
  atmosphere: 300,
  clouds: 310,
  resolve: 800,
  post: 850,
  debug: 900,
} as const;

export type HifiTier = 'laptop' | 'hero';

export function tierFromQuality(quality: Quality): HifiTier {
  return quality === 'low' ? 'laptop' : 'hero';
}

export interface HifiAtmosTierSettings {
  readonly tier: HifiTier;
  readonly transmittanceW: number;
  readonly transmittanceH: number;
  readonly msSize: number;
  readonly skyViewW: number;
  readonly skyViewH: number;
  readonly froxelW: number;
  readonly froxelH: number;
  readonly froxelSlices: number;
  readonly froxelMaxDistM: number;
  readonly transmittanceSteps: number;
  readonly msRaySteps: number;
  readonly skyViewSteps: number;
  readonly lightShafts: boolean;
  readonly shaftSteps: number;
  readonly internalScale: number;
  readonly prepareBudgetMs: number;
  readonly atmosphereBudgetMs: number;
}

/** Per-tier quality & GPU budget settings from docs/design/34 & docs/tasks/render-atmosphere-hifi.md. */
export const HIFI_ATMOS_QUALITY_SETTINGS: Record<HifiTier, HifiAtmosTierSettings> = {
  laptop: {
    tier: 'laptop',
    transmittanceW: 128,
    transmittanceH: 32,
    msSize: 32,
    skyViewW: 192,
    skyViewH: 96,
    froxelW: 32,
    froxelH: 16,
    froxelSlices: 16,
    froxelMaxDistM: 220_000,
    transmittanceSteps: 32,
    msRaySteps: 16,
    skyViewSteps: 24,
    lightShafts: false,
    shaftSteps: 0,
    internalScale: 0.65,
    prepareBudgetMs: 0.4,
    atmosphereBudgetMs: 0.9,
  },
  hero: {
    tier: 'hero',
    transmittanceW: 128,
    transmittanceH: 32,
    msSize: 32,
    skyViewW: 192,
    skyViewH: 96,
    froxelW: 32,
    froxelH: 16,
    froxelSlices: 32,
    froxelMaxDistM: 260_000,
    transmittanceSteps: 40,
    msRaySteps: 20,
    skyViewSteps: 32,
    lightShafts: true,
    shaftSteps: 8,
    internalScale: 1.0,
    prepareBudgetMs: 0.6,
    atmosphereBudgetMs: 1.1,
  },
};

export interface HifiArtDials {
  /** Multiplier on Mie haze density (1 = preset default). */
  readonly hazeScale: number;
  /** Multiplier on distant arch + arch-air radiance (1 = preset default). */
  readonly archBrightness: number;
  /** Bloom dial stored for post pass symmetry. */
  readonly bloom: number;
  /** Film grain dial stored for post pass symmetry. */
  readonly grain: number;
}

export const DEFAULT_HIFI_ART_DIALS: HifiArtDials = {
  hazeScale: 1.0,
  archBrightness: 1.0,
  bloom: 0.25,
  grain: 0.08,
};

export interface SkyLightSample {
  /** Hemisphere irradiance on an up-facing (+h) surface, linear RGB. */
  readonly up: readonly [number, number, number];
  /** Hemisphere irradiance on a vertical surface (half sky, half ground bounce), linear RGB. */
  readonly side: readonly [number, number, number];
  /** Ground-bounced irradiance on a down-facing (-h) surface, linear RGB. */
  readonly down: readonly [number, number, number];
  /** Attenuated direct star radiance reaching camera altitude, linear RGB. */
  readonly sunAtCam: readonly [number, number, number];
}

export interface HifiAtmosphereResources {
  readonly transmittanceView: GPUTextureView;
  readonly multiScatterView: GPUTextureView;
  readonly skyView: GPUTextureView;
  readonly froxelView: GPUTextureView;
  readonly lutSampler: GPUSampler;
  readonly skyLightBuffer: GPUBuffer;
  readonly paramsBuffer: GPUBuffer;
  readonly tier: HifiTier;
  readonly froxelSlices: number;
  readonly froxelMaxDistM: number;
  readonly archBrightness: number;
  readonly skyLight: SkyLightSample;
}
