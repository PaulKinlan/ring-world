// Public exports for packages/audio/src/weather (#1495, #2049).
export {
  DEFAULT_WEATHER_VOLUME,
  type StartWeatherOptions,
  startWeatherAudio,
  type WeatherAudioHandle,
  type WeatherAudioStats,
} from './start.ts';
export {
  computeThunderPropagation,
  DEFAULT_WEATHER_PARAMS,
  emptyWeatherParams,
  formatThunderCaption,
  MAX_THUNDER_DISTANCE_M,
  mergeWeatherParams,
  SPEED_OF_SOUND_MPS,
  sanitizeWeatherParams,
  type ThunderArrivalEvent,
  type ThunderPropagation,
  type WeatherParams,
} from './types.ts';
export { WeatherVoice } from './voice.ts';
