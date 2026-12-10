// Public surface of `packages/audio/src/weather-audio/`.
export { WeatherAudioEngine } from './engine.ts';
export {
  type StartStormFrontAudioOptions,
  type StormFrontAudioHandle,
  startStormFrontAudio,
} from './start.ts';
export {
  computeStormThunderModel,
  DEFAULT_WEATHER_AUDIO_PARAMS,
  emptyWeatherAudioParams,
  isPrecipitationKind,
  mergeWeatherAudioParams,
  PRECIPITATION_KINDS,
  type PrecipitationKind,
  STORM_CALM_INTENSITY_CUTOFF,
  STORM_SPEED_OF_SOUND_MPS,
  STORM_VACUUM_DENSITY_CUTOFF,
  type StormFrontAudioStats,
  type StormThunderModel,
  sanitizeWeatherAudioParams,
  WEATHER_AUDIO_PROCESSOR_NAME,
  type WeatherAudioParams,
} from './types.ts';
