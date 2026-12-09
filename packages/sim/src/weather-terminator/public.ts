// Public exports for packages/sim/src/weather-terminator (#1495, #2049).
export { createTerminatorMicroclimateSample, evaluateTerminatorMicroclimateInto } from './field.ts';
export {
  getTerminatorWeatherState,
  setTerminatorWeatherClimateProvider,
  stepTerminatorWeather,
  terminatorWeatherEnabled,
} from './state.ts';
export {
  DEFAULT_TERMINATOR_WEATHER_TUNING,
  TERMINATOR_WEATHER_FLAG,
  type TerminatorClimateProvider,
  type TerminatorMicroclimateOptions,
  type TerminatorMicroclimateSample,
  type TerminatorWeatherPhase,
  type TerminatorWeatherTuning,
} from './types.ts';
