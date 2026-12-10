// Temporary local mirror matching `origin/antigravity/contract-4603-four-tier-quality-preset`
// (`packages/core/src/quality.ts` & `packages/core/src/messages.ts`, PR #4643).
// Deleted in favor of `@arcward/core` imports the moment PR #4643 merges onto `main`.
import {
  type MainToRender,
  QUALITY_TIERS,
  type Quality,
  type QualityTierSettings,
  type RenderInit,
} from '@arcward/core';

export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

export const QUALITY_PRESETS: readonly QualityPreset[] = ['low', 'medium', 'high', 'ultra'];

export function isQualityPreset(value: unknown): value is QualityPreset {
  return value === 'low' || value === 'medium' || value === 'high' || value === 'ultra';
}

export const QUALITY_PRESET_BASE: Readonly<Record<QualityPreset, Quality>> = {
  low: 'low',
  medium: 'low',
  high: 'high',
  ultra: 'high',
};

export const QUALITY_PRESET_MAX_DPR: Readonly<Record<QualityPreset, number>> = {
  low: 1.5,
  medium: 1.5,
  high: 2,
  ultra: 2,
};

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

export function qualityPresetFromLegacy(quality: Quality): QualityPreset {
  return quality === 'low' ? 'low' : 'high';
}

export function resolveQualityPreset(quality: Quality, preset?: QualityPreset): QualityPreset {
  return isQualityPreset(preset) ? preset : qualityPresetFromLegacy(quality);
}

export type RenderInitWithPreset = RenderInit & { preset?: QualityPreset };
export type SetQualityWithPreset = Extract<MainToRender, { type: 'setQuality' }> & {
  preset?: QualityPreset;
};
