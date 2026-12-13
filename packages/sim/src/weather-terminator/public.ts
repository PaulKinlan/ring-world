// Public exports for packages/sim/src/weather-terminator (#1495, #2049).
export { createTerminatorMicroclimateSample, evaluateTerminatorMicroclimateInto } from './field.ts';
export {
  isTerminatorPosInOptionBWindow,
  isTerminatorRingVacuumOrWrecked,
  isTerminatorWindowStripS,
  resolveTerminatorOptionBBandPairs,
  TERMINATOR_ONEILL_WINDOW_MARGIN_FRAC,
} from './option-b.ts';
export {
  setTerminatorWeatherClimateProvider,
  stepTerminatorWeather,
} from './state.ts';
export {
  getTerminatorWeatherState,
  terminatorWeatherEnabled,
} from './store.ts';
export {
  DEFAULT_TERMINATOR_WEATHER_TUNING,
  TERMINATOR_WEATHER_FLAG,
  type TerminatorClimateProvider,
  type TerminatorMicroclimateOptions,
  type TerminatorMicroclimateSample,
  type TerminatorWeatherPhase,
  type TerminatorWeatherTuning,
} from './types.ts';
