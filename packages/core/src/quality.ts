// The quality tiers of the M1.5 look (docs/design/34-rendering-pipeline.md, "Quality
// tiers"; decision 2026-12-08-visual-quality-tiers). Data only: every pass reads its
// tier's settings from here, so a tier is changed in one place.
import type { Quality } from './ids.ts';

/**
 * The two tiers of the look. `laptop` is an integrated GPU at 1080p output; `hero` is a
 * mid-range gaming GPU at 1440p. Both run at 60 frames per second.
 */
export type QualityLevel = 'laptop' | 'hero';

export const QUALITY_LEVELS: readonly QualityLevel[] = ['laptop', 'hero'];

/** The tier that M1's `Quality` (FrameContext.quality, the setQuality message) selects. */
export const QUALITY_LEVEL_OF: Readonly<Record<Quality, QualityLevel>> = {
  low: 'laptop',
  high: 'hero',
};

/** One tier's settings. Each row of the table in 34 is one group of fields. */
export interface QualityTierSettings {
  /** Output: height in px that the tier is designed and budgeted for. */
  outputHeightPx: number;
  /** Internal resolution: lowest fraction of the output, per axis, that dynamic resolution may use. */
  internalScaleMin: number;
  /** Internal resolution: highest fraction of the output, per axis. */
  internalScaleMax: number;
  /** Temporal anti-aliasing with upscaling; false falls back to a plain upscale. */
  taa: boolean;
  /** Atmosphere: depth slices of the aerial perspective volume. */
  aerialSlices: number;
  /** Atmosphere: light shafts from the shadow maps and the cloud shadow map. */
  lightShafts: boolean;
  /** Clouds: fraction of the internal resolution, per axis, that they are marched at. */
  cloudScale: number;
  /** Clouds: steps along the view ray. */
  cloudSteps: number;
  /** Clouds: steps towards the star at each sample. */
  cloudLightSteps: number;
  /** Clouds: frames a pixel takes to be fully refreshed by temporal reprojection. */
  cloudHistoryFrames: number;
  /** Shadows: cascades of the shadow map, on top of the height-field terrain shadow. */
  shadowCascades: number;
  /** Shadows: size in texels of one cascade, per side. */
  shadowMapSize: number;
  /** Shadows: screen-space contact shadows for small casters. */
  contactShadows: boolean;
  /** Ambient occlusion: screen-space GTAO on top of the baked horizon term. */
  gtao: boolean;
  /** Reflections: screen-space reflections on wet opaque surfaces (water always gets them). */
  ssrOpaque: boolean;
  /** Reflections: fraction of the internal resolution, per axis, that they are traced at. */
  reflectionScale: number;
  /** Surfaces: material layers blended per pixel. */
  surfaceLayers: number;
  /** Surfaces: size in texels of a detail map, per side. */
  surfaceDetailMapSize: number;
  /** Ground cover and trees: which setting of the plant tasks. */
  plants: Quality;
}

export const QUALITY_TIERS: Readonly<Record<QualityLevel, Readonly<QualityTierSettings>>> = {
  laptop: {
    outputHeightPx: 1080,
    internalScaleMin: 0.6,
    internalScaleMax: 0.75,
    taa: true,
    aerialSlices: 16,
    lightShafts: false,
    cloudScale: 0.25,
    cloudSteps: 32,
    cloudLightSteps: 3,
    cloudHistoryFrames: 16,
    shadowCascades: 2,
    shadowMapSize: 1024,
    contactShadows: false,
    gtao: false,
    ssrOpaque: false,
    reflectionScale: 0.5,
    surfaceLayers: 2,
    surfaceDetailMapSize: 1024,
    plants: 'low',
  },
  hero: {
    outputHeightPx: 1440,
    internalScaleMin: 0.75,
    internalScaleMax: 1,
    taa: true,
    aerialSlices: 32,
    lightShafts: true,
    cloudScale: 0.25,
    cloudSteps: 96,
    cloudLightSteps: 6,
    // 34 states the history length for the laptop tier only. Both tiers march at a
    // quarter of the resolution per axis (one of 16 pixels a frame), so the hero tier
    // uses the same length until a real GPU capture says otherwise.
    cloudHistoryFrames: 16,
    shadowCascades: 4,
    shadowMapSize: 2048,
    contactShadows: true,
    gtao: true,
    ssrOpaque: true,
    reflectionScale: 1,
    surfaceLayers: 4,
    surfaceDetailMapSize: 2048,
    plants: 'high',
  },
};
