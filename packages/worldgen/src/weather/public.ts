// Public exports for packages/worldgen/src/weather (#1495, #2049).
export {
  createWeatherSample,
  type GeneratorWeatherProfile,
  isOneillOptionBWeatherWindow,
  isWeatherPosInOneillWindow,
  ONEILL_WEATHER_WINDOW_CLOUD_DAMP,
  ONEILL_WEATHER_WINDOW_MARGIN_FRAC,
  oneillWeatherBandPairCount,
  type PrecipKind,
  resolveGeneratorWeatherProfile,
  resolveWeatherProfileForSpec,
  sampleWeatherBand,
  WEATHER_FLAG,
  type WeatherLightHint,
  type WeatherSample,
  weatherAt,
  weatherInto,
} from './index.ts';
