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

/** Selectable four-tier quality presets (#4603, decision 2026-12-10-four-tier-quality-and-smart-default). */
export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

/** Ordered list of quality presets from lightest (`low`) to showcase maximum (`ultra`). */
export const QUALITY_PRESETS: readonly QualityPreset[] = ['low', 'medium', 'high', 'ultra'];

/** Runtime guard checking whether an unknown value is a valid `QualityPreset`. */
export function isQualityPreset(value: unknown): value is QualityPreset {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'ultra';
}

/** Legacy 2-tier `Quality` backing each 4-tier `QualityPreset` for compatible bridges/passes. */
export const QUALITY_PRESET_BASE: Readonly<Record<QualityPreset, Quality>> = {
  low: 'low',
  medium: 'low',
  high: 'high',
  ultra: 'high',
};

/** Maximum offscreen canvas DPR cap per `QualityPreset`. */
export const QUALITY_PRESET_MAX_DPR: Readonly<Record<QualityPreset, number>> = {
  low: 1.5,
  medium: 1.5,
  high: 2,
  ultra: 2,
};

/** Full render-pass quality settings for each of the four selectable presets (#4603). */
export const QUALITY_PRESET_SETTINGS: Readonly<
  Record<QualityPreset, Readonly<QualityTierSettings>>
> = {
  low: QUALITY_TIERS.laptop,
  medium: {
    outputHeightPx: 1080,
    internalScaleMin: 0.65,
    internalScaleMax: 0.85,
    taa: true,
    aerialSlices: 24,
    lightShafts: true,
    cloudScale: 0.25,
    cloudSteps: 48,
    cloudLightSteps: 4,
    cloudHistoryFrames: 16,
    shadowCascades: 3,
    shadowMapSize: 1024,
    contactShadows: false,
    gtao: false,
    ssrOpaque: false,
    reflectionScale: 0.5,
    surfaceLayers: 3,
    surfaceDetailMapSize: 1024,
    plants: 'low',
  },
  high: QUALITY_TIERS.hero,
  ultra: {
    outputHeightPx: 2160,
    internalScaleMin: 0.85,
    internalScaleMax: 1,
    taa: true,
    aerialSlices: 32,
    lightShafts: true,
    cloudScale: 0.35,
    cloudSteps: 128,
    cloudLightSteps: 6,
    cloudHistoryFrames: 12,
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

/** Next lighter quality preset (`ultra -> high -> medium -> low -> null`), or `null` at `low` / invalid. */
export function stepDownQualityPreset(preset: QualityPreset): QualityPreset | null {
  switch (preset) {
    case 'ultra':
      return 'high';
    case 'high':
      return 'medium';
    case 'medium':
      return 'low';
    case 'low':
      return null;
    default:
      return null;
  }
}

/** Next heavier quality preset (`low -> medium -> high -> ultra -> null`), or `null` at `ultra` / invalid. */
export function stepUpQualityPreset(preset: QualityPreset): QualityPreset | null {
  switch (preset) {
    case 'low':
      return 'medium';
    case 'medium':
      return 'high';
    case 'high':
      return 'ultra';
    case 'ultra':
      return null;
    default:
      return null;
  }
}

/** Maps a legacy 2-tier `Quality` (`'low' | 'high'`) to its corresponding `QualityPreset`. */
export function qualityPresetFromLegacy(quality: Quality): QualityPreset {
  return quality === 'low' ? 'low' : 'high';
}

/** Resolves an optional `QualityPreset`, falling back cleanly to `qualityPresetFromLegacy(quality)`. */
export function resolveQualityPreset(quality: Quality, preset?: QualityPreset): QualityPreset {
  return isQualityPreset(preset) ? preset : qualityPresetFromLegacy(quality);
}

/**
 * What the final picture may hold (docs/design/42-hdr-sky.md). `standard` is today's
 * picture: nothing brighter than white. `extended` asks for a canvas that can show
 * highlights above white on a high dynamic range screen. The page decides (a worker
 * cannot ask `matchMedia('(dynamic-range: high)')`) and tells the render worker on the
 * `init` and `setQuality` messages. Absent means `standard`.
 */
export type OutputRange = 'standard' | 'extended';

export const OUTPUT_RANGES: readonly OutputRange[] = ['standard', 'extended'];

/** Runtime guard checking whether an unknown value is a valid `OutputRange`. */
export function isOutputRange(value: unknown): value is OutputRange {
  return value === 'standard' || value === 'extended';
}

/** The range a message asks for: `standard` unless it says `extended`. */
export function resolveOutputRange(range?: OutputRange): OutputRange {
  return range === 'extended' ? 'extended' : 'standard';
}

/** Presets that may use `extended` output. Low never does (42, "What stays standard"). */
export const QUALITY_PRESET_ALLOWS_HDR: Readonly<Record<QualityPreset, boolean>> = {
  low: false,
  medium: true,
  high: true,
  ultra: true,
};

/**
 * The `hdrHeadroom` dial: how many times brighter than standard white the brightest
 * highlights may go (42, choice H2). 1 is off: the standard picture, byte for byte.
 */
export const HDR_HEADROOM_OFF = 1;
/** The designed headroom when HDR is on. */
export const HDR_HEADROOM_DEFAULT = 2.5;
/** The top of the player's slider. */
export const HDR_HEADROOM_MAX = 4;

/** A headroom inside 1..4. Absent, not a number or below 1 reads as off (1). */
export function clampHdrHeadroom(headroom?: number): number {
  if (headroom === undefined || Number.isNaN(headroom) || headroom <= HDR_HEADROOM_OFF) {
    return HDR_HEADROOM_OFF;
  }
  return Math.min(headroom, HDR_HEADROOM_MAX);
}
