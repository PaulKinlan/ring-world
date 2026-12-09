// Types, sanitization, and physical propagation model for Multi-Precipitation Storm-Front
// & Distance-Delayed Rolling Thunder DSP (`packages/audio/src/weather-audio/`).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Registered AudioWorkletProcessor name for `WeatherAudioEngine`. */
export const WEATHER_AUDIO_PROCESSOR_NAME = 'arcward-weather-audio';

/** Supported living-storm precipitation acoustic textures (`#2477`). */
export const PRECIPITATION_KINDS = ['rain', 'snow', 'dust'] as const;

export type PrecipitationKind = (typeof PRECIPITATION_KINDS)[number];

/** Standard sea-level speed of sound (m/s) for lightning-to-thunder delay. */
export const STORM_SPEED_OF_SOUND_MPS = 343;

/** Air density cutoff below which strict vacuum silence (`0.0000`) is enforced. */
export const STORM_VACUUM_DENSITY_CUTOFF = 0.01;

/** Calm storm intensity threshold below which precipitation beds are strictly silent. */
export const STORM_CALM_INTENSITY_CUTOFF = 0.01;

/** Continuous environment and accessibility parameters for `WeatherAudioEngine`. */
export interface WeatherAudioParams {
  /** Active precipitation texture (`'rain' | 'snow' | 'dust'`). */
  precipitation: PrecipitationKind;
  /** Storm precipitation intensity in `[0, 1]` (`<= 0.01` calm silence). */
  intensity: number;
  /** Local storm wind speed in m/s (`[0, 60]`). */
  windSpeedMps: number;
  /** Relative atmospheric density in `[0, 4]` (`<= 0.01` vacuum silence). */
  airDensity: number;
  /** Overhead cave/canopy shelter muffling in `[0, 1]`. */
  shelter: number;
  /** Master output trim in `[0, 2]`. */
  gain: number;
  /** Independent precipitation bed gain trim in `[0, 2]`. */
  precipGain: number;
  /** Independent thunder layer gain trim in `[0, 2]`. */
  thunderGain: number;
  /** WCAG `prefers-reduced-motion`: softens rapid gusts, pan excursions & sharp cracks. */
  reducedMotion: boolean;
  /** Collapse stereo output to identical mono channels (`outL[i] === outR[i]`). */
  mono: boolean;
  /** Deterministic uint32 PRNG seed. */
  seed: number;
}

export const DEFAULT_WEATHER_AUDIO_PARAMS: Readonly<WeatherAudioParams> = {
  precipitation: 'rain',
  intensity: 0,
  windSpeedMps: 0,
  airDensity: 1,
  shelter: 0,
  gain: 1,
  precipGain: 1,
  thunderGain: 1,
  reducedMotion: false,
  mono: false,
  seed: 0x6a09_e667,
};

/** Physical delay, spectral rolloff, and panning parameters for a lightning strike. */
export interface StormThunderModel {
  /** Speed-of-sound arrival delay in seconds (`distanceM / 343`). */
  readonly delayS: number;
  /** Distance-attenuated air-absorption lowpass cutoff in Hz (`< 400 m` bright crack -> `> 2.5 km` sub-120 Hz rumble). */
  readonly cutoffHz: number;
  /** Sharp initial electric crack mix in `[0, 1]` (strong `< 400 m`, near `0` `> 2.5 km`). */
  readonly crackMix: number;
  /** Multi-bounce canyon rumble duration in seconds (`1.6..5.5 s`). */
  readonly durationS: number;
  /** Linear distance + medium attenuation in `[0, 1]`. */
  readonly attenuation: number;
  /** Stereo azimuth pan in `[-1, 1]` (`sin(azimuthRad)`). */
  readonly pan: number;
}

/** Diagnostic telemetry snapshot returned by `WeatherAudioEngine` / `WeatherAudioProcessor`. */
export interface StormFrontAudioStats {
  readonly blocks: number;
  readonly activeThunder: number;
  readonly pendingThunder: number;
  readonly precipEnvelope: number;
  readonly peakAbs: number;
}

export function emptyWeatherAudioParams(): WeatherAudioParams {
  return { ...DEFAULT_WEATHER_AUDIO_PARAMS };
}

export function isPrecipitationKind(value: unknown): value is PrecipitationKind {
  return typeof value === 'string' && (PRECIPITATION_KINDS as readonly string[]).includes(value);
}

export function sanitizeWeatherAudioParams(
  input: Readonly<Partial<WeatherAudioParams>> | null | undefined,
  out: WeatherAudioParams,
): WeatherAudioParams {
  const src = input && typeof input === 'object' ? input : DEFAULT_WEATHER_AUDIO_PARAMS;
  out.precipitation = isPrecipitationKind(src.precipitation)
    ? src.precipitation
    : DEFAULT_WEATHER_AUDIO_PARAMS.precipitation;
  out.intensity = clampFinite(src.intensity, 0, 1, DEFAULT_WEATHER_AUDIO_PARAMS.intensity);
  out.windSpeedMps = clampFinite(
    src.windSpeedMps,
    0,
    60,
    DEFAULT_WEATHER_AUDIO_PARAMS.windSpeedMps,
  );
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_WEATHER_AUDIO_PARAMS.airDensity);
  out.shelter = clampFinite(src.shelter, 0, 1, DEFAULT_WEATHER_AUDIO_PARAMS.shelter);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_WEATHER_AUDIO_PARAMS.gain);
  out.precipGain = clampFinite(src.precipGain, 0, 2, DEFAULT_WEATHER_AUDIO_PARAMS.precipGain);
  out.thunderGain = clampFinite(src.thunderGain, 0, 2, DEFAULT_WEATHER_AUDIO_PARAMS.thunderGain);
  out.reducedMotion = Boolean(src.reducedMotion ?? DEFAULT_WEATHER_AUDIO_PARAMS.reducedMotion);
  out.mono = Boolean(src.mono ?? DEFAULT_WEATHER_AUDIO_PARAMS.mono);
  const rawSeed = src.seed;
  out.seed =
    typeof rawSeed === 'number' && Number.isFinite(rawSeed)
      ? rawSeed >>> 0 || DEFAULT_WEATHER_AUDIO_PARAMS.seed
      : DEFAULT_WEATHER_AUDIO_PARAMS.seed;
  return out;
}

export function mergeWeatherAudioParams(
  target: WeatherAudioParams,
  patch: Readonly<Partial<WeatherAudioParams>> | null | undefined,
): WeatherAudioParams {
  if (patch && typeof patch === 'object') {
    if (patch.precipitation !== undefined) target.precipitation = patch.precipitation;
    if (patch.intensity !== undefined) target.intensity = patch.intensity;
    if (patch.windSpeedMps !== undefined) target.windSpeedMps = patch.windSpeedMps;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.shelter !== undefined) target.shelter = patch.shelter;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.precipGain !== undefined) target.precipGain = patch.precipGain;
    if (patch.thunderGain !== undefined) target.thunderGain = patch.thunderGain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.mono !== undefined) target.mono = patch.mono;
    if (patch.seed !== undefined) target.seed = patch.seed;
  }
  return sanitizeWeatherAudioParams(target, target);
}

/**
 * Computes physical speed-of-sound delay (`distanceM / 343`), distance-dependent atmospheric
 * lowpass absorption (bright crack `< 400 m` -> deep `< 120 Hz` canyon rumble `> 2,500 m`),
 * multi-bounce duration, attenuation, and azimuthal stereo pan (`sin(azimuthRad)`).
 */
export function computeStormThunderModel(
  distanceM: number,
  azimuthRad: number,
  airDensity = 1,
): StormThunderModel {
  const safeDist = clampFinite(distanceM, 0, 25_000, 1_500);
  const safeAz = Number.isFinite(azimuthRad) ? azimuthRad : 0;
  const safeDensity = clampFinite(airDensity, 0, 4, 1);

  const delayS = safeDist / STORM_SPEED_OF_SOUND_MPS;
  const panRaw = Math.sin(safeAz);
  const pan = Math.abs(panRaw) < 1e-4 ? 0 : Math.max(-1, Math.min(1, panRaw));

  if (safeDensity <= STORM_VACUUM_DENSITY_CUTOFF || safeDist >= 25_000) {
    return { delayS, cutoffHz: 90, crackMix: 0, durationS: 0, attenuation: 0, pan };
  }

  // Sharp crack below 400 m (~4,800 Hz) smoothly absorbing down to sub-120 Hz rumble above 2,500 m.
  const farNorm = clamp01((safeDist - 300) / 2_400);
  const cutoffHz =
    safeDist < 400
      ? 4_800 - (safeDist / 400) * 1_600
      : Math.max(72, 115 + (1 - farNorm) * (1 - farNorm) * 2_600);
  const crackMix =
    safeDist < 400 ? 1 - (safeDist / 400) * 0.25 : Math.max(0, (1 - farNorm) ** 3 * 0.65);
  const durationS = 1.6 + clamp01(safeDist / 6_000) * 3.9;
  const distAtten = 1 / (1 + safeDist / 1_400);
  const mediumScale = Math.min(1.25, Math.sqrt(safeDensity));
  const attenuation = clamp01(distAtten * mediumScale);

  return { delayS, cutoffHz, crackMix, durationS, attenuation, pan };
}
