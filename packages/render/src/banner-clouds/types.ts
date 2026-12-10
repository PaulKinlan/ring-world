// Types, constants, and uniform/instance layout for `?flags=banner-clouds`
// (Summit Lee-Side Orographic Banner Cloud Plumes).
import { PASS_ORDER, type RingSpec } from '@arcward/core';

/** Feature flag enabling lee-side summit banner cloud plumes (`?flags=banner-clouds`). */
export const BANNER_CLOUDS_FLAG = 'banner-clouds';

/** Pass execution order: unused slot `PASS_ORDER.clouds + 77` (387), strictly before `post` (400). */
export const BANNER_CLOUDS_PASS_ORDER = PASS_ORDER.clouds + 77;

/** Single instanced quad per banner plume (`draw(6, visibleCount)`). */
export const BANNER_CLOUDS_VERTS_PER_INSTANCE = 6;

/** Maximum visible banner cloud plumes per frame (`low: 24`, `high: 48`). */
export const BANNER_CLOUDS_MAX_INSTANCES = 48;
export const BANNER_CLOUDS_LOW_INSTANCES = 24;

/** 3 x vec4<f32> = 12 floats = 48 bytes per GPU instance. */
export const BANNER_CLOUDS_INSTANCE_FLOATS = 12;
export const BANNER_CLOUDS_INSTANCE_BYTES = BANNER_CLOUDS_INSTANCE_FLOATS * 4;

/** 4 x vec4<f32> = 16 floats = 64 bytes per uniform block. */
export const BANNER_CLOUDS_UNIFORM_FLOATS = 16;
export const BANNER_CLOUDS_UNIFORM_BYTES = BANNER_CLOUDS_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which summit banner clouds fast-skip with 0 draws. */
export const BANNER_CLOUDS_VACUUM_DENSITY = 0.02;

/** Minimum high-altitude wind speed (m/s) required to stream leeward banner clouds. */
export const BANNER_CLOUDS_MIN_WIND_MPS = 2.5;

/** Minimum peak elevation (m) and local prominence (m) for summit banner plume attachment. */
export const BANNER_CLOUDS_MIN_SUMMIT_M = 360;
export const BANNER_CLOUDS_MIN_PROMINENCE_M = 14;

/** WCAG-calm maximum premultiplied HDR radiance per channel. */
export const BANNER_CLOUDS_HDR_CAP = 0.36;

/** Concentric terrain-height summit search grid (`128 m` cells, `±10` shells = `±1,280 m`). */
export const BANNER_CLOUDS_CELL_SIZE_M = 128;
export const BANNER_CLOUDS_GRID_RADIUS = 10;

export type BannerCloudsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'vacuum'
  | 'calm-wind'
  | 'no-summits'
  | 'zero-viewport'
  | 'invalid-view';

export type BannerCloudsHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export interface BannerCloudsDebugOverride {
  /** Override wind speed in m/s (`< 2.5` triggers `'calm-wind'` 0-draw skip). */
  readonly windSpeedMps?: number;
  /** Override wind heading angle in radians (`0` = `+s` spinward, `pi/2` = `+u`). */
  readonly windDirRad?: number;
  /** Override daylight/sun intensity in `[0, 1]`. */
  readonly sunVisible?: number;
  /** Override ambient skylight in `[0, 1]`. */
  readonly skyLight?: number;
  /** Override solar elevation in radians for golden-hour/twilight testing. */
  readonly sunElevRad?: number;
  /** Override overall strength multiplier in `[0, 1]` (`0` forces `'disabled'` skip). */
  readonly strength?: number;
  /** Override animation timestamp in seconds. */
  readonly timeS?: number;
  /** Override reduced-motion freeze state. */
  readonly reducedMotion?: boolean;
}

export interface BannerCloudsPackOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly probeStepM?: number;
  readonly minSummitM?: number;
  readonly minProminenceM?: number;
}

export interface BannerCloudsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: BannerCloudsHeightSampler;
  readonly packOptions?: BannerCloudsPackOptions;
}

export interface BannerCloudsPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: BannerCloudsSkipReason;
  usedF16: boolean;
  lastUploadedBytes: number;
}
