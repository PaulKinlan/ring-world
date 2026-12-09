import { PASS_ORDER } from '@arcward/core';

/** Feature flag gating GPU precipitation sheets, wet-surface sheen, and lightning pulses (`?flags=weather-precip`). */
export const WEATHER_PRECIP_FLAG = 'weather-precip' as const;

/** Render pass order strictly after clouds (310) / weather-terminator (325) and before resolve (800). */
export const WEATHER_PASS_ORDER = PASS_ORDER.clouds + 20;

/** Supported atmospheric precipitation modes matching `@arcward/worldgen` `PrecipKind`. */
export type PrecipKind = 'none' | 'rain' | 'snow' | 'dust';

/**
 * Structural mirror of `@arcward/worldgen`'s `WeatherSample` allowing Layer 6 `@arcward/render`
 * to consume weather state with zero forbidden Layer 4 dependencies (`tools/check`).
 */
export interface WeatherRenderSample {
  readonly precipKind: PrecipKind;
  readonly precipRate: number;
  readonly windS_mps: number;
  readonly windU_mps: number;
  readonly cloudCover: number;
  readonly visibilityM: number;
  readonly stormCellDistM: number;
  readonly seasonPhase: number;
  readonly tempC: number;
  readonly airDensity: number;
}

/** Optional deterministic overrides for unit/WebGPU tests and render workbenches. */
export interface WeatherDebugOverride {
  readonly precipKind?: PrecipKind;
  readonly precipRate?: number;
  readonly windS_mps?: number;
  readonly windU_mps?: number;
  readonly wetSurface?: number;
  readonly lightningFlash?: number;
  readonly stormCellDistM?: number;
  readonly airDensity?: number;
}

/** Pre-allocated per-frame CPU weather visual state (`WeatherPass`). */
export interface WeatherVisualState {
  precipKind: PrecipKind;
  precipKindCode: 0 | 1 | 2 | 3;
  precipRate: number;
  windS_mps: number;
  windU_mps: number;
  wetSurface: number;
  lightningFlash: number;
  airDensity: number;
  stormIntensity: number;
  hazeStrength: number;
  camRightS: number;
  camRightU: number;
}

/** Number of float32 entries packed into `WeatherUniforms` (`5 x vec4<f32>`). */
export const WEATHER_UNIFORM_FLOATS = 20;
export const WEATHER_UNIFORM_BYTES = WEATHER_UNIFORM_FLOATS * 4;
