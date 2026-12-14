// Settings of render-atmosphere-hifi that the shared contract does not fix: table sizes, step
// counts and the froxel grid. Tier names, aerial slice counts, light shafts, pass orders, art
// dial lanes and GPU budgets come from `@arcward/core` (contract-render-hifi, #151).
import {
  ART_DIAL,
  ART_DIAL_DEFAULTS,
  QUALITY_TIERS,
  type QualityLevel,
  type QualityTierSettings,
} from '@arcward/core';

export interface HifiAtmosTierSettings {
  readonly tier: QualityLevel;
  readonly transmittanceW: number;
  readonly transmittanceH: number;
  readonly msSize: number;
  readonly skyViewW: number;
  readonly skyViewH: number;
  readonly froxelW: number;
  readonly froxelH: number;
  /** `QUALITY_TIERS[tier].aerialSlices`. */
  readonly froxelSlices: number;
  readonly froxelMaxDistM: number;
  readonly transmittanceSteps: number;
  readonly msRaySteps: number;
  readonly skyViewSteps: number;
  /** `QUALITY_TIERS[tier].lightShafts`. */
  readonly lightShafts: boolean;
  readonly shaftSteps: number;
  /**
   * Fraction of the output, per axis, that the workbench and the GPU check render this tier
   * at. Inside `QUALITY_TIERS[tier].internalScaleMin..internalScaleMax`.
   */
  readonly internalScale: number;
}

export const HIFI_ATMOS_QUALITY_SETTINGS: Readonly<Record<QualityLevel, HifiAtmosTierSettings>> = {
  laptop: {
    tier: 'laptop',
    transmittanceW: 128,
    transmittanceH: 32,
    msSize: 32,
    skyViewW: 192,
    skyViewH: 96,
    froxelW: 32,
    froxelH: 16,
    froxelSlices: QUALITY_TIERS.laptop.aerialSlices,
    froxelMaxDistM: 220_000,
    transmittanceSteps: 32,
    msRaySteps: 16,
    skyViewSteps: 24,
    lightShafts: QUALITY_TIERS.laptop.lightShafts,
    shaftSteps: QUALITY_TIERS.laptop.lightShafts ? 8 : 0,
    internalScale: 0.65,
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
    froxelSlices: QUALITY_TIERS.hero.aerialSlices,
    froxelMaxDistM: 260_000,
    transmittanceSteps: 40,
    msRaySteps: 20,
    skyViewSteps: 32,
    lightShafts: QUALITY_TIERS.hero.lightShafts,
    shaftSteps: QUALITY_TIERS.hero.lightShafts ? 8 : 0,
    internalScale: 1.0,
  },
};

/** Applies 4-tier `QualityTierSettings` (`aerialSlices`, `lightShafts`) atop a base `HifiAtmosTierSettings`. */
export function hifiAtmosSettingsForTier(
  level: QualityLevel,
  tierSettings?: Readonly<QualityTierSettings>,
): HifiAtmosTierSettings {
  const base = HIFI_ATMOS_QUALITY_SETTINGS[level];
  if (!tierSettings) return base;
  return {
    ...base,
    froxelSlices: tierSettings.aerialSlices,
    lightShafts: tierSettings.lightShafts,
    shaftSteps: tierSettings.lightShafts ? 8 : 0,
  };
}

/**
 * CPU-side values of the two art dials this task reads (lanes `ART_DIAL.hazeScale` and
 * `ART_DIAL.archBrightness` of `artDials` in the frame uniforms). `FrameContext` carries no
 * CPU copy of the dials, and `hazeScale` is needed on the CPU to rebuild the tables, so they
 * are set through `AtmosphereHifiPass.setDials` until the frame loop passes them in (#152).
 */
export interface HifiArtDials {
  /** Multiplier on Mie haze density (1 is the designed look). */
  readonly hazeScale: number;
  /** Multiplier on the radiance of the distant arch and its own air (1 is the designed look). */
  readonly archBrightness: number;
}

export const DEFAULT_HIFI_ART_DIALS: HifiArtDials = {
  hazeScale: ART_DIAL_DEFAULTS[ART_DIAL.hazeScale],
  archBrightness: ART_DIAL_DEFAULTS[ART_DIAL.archBrightness],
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
  readonly tier: QualityLevel;
  readonly froxelW?: number;
  readonly froxelH?: number;
  readonly froxelSlices: number;
  readonly froxelMaxDistM: number;
  readonly archBrightness: number;
  readonly isVacuum: boolean;
  readonly lightKind?: 0 | 1 | 2 | 3;
  readonly skyLight: SkyLightSample;
}
