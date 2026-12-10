// Public exports for packages/worldgen/src/climate (#1495, #2049).
export {
  BASE_RAIN_MM,
  type ClimateSample,
  climateAt,
  climateInto,
  createClimateSample,
  LAPSE_C_PER_M,
  MAX_RAIN_MM,
  MIN_RAIN_MM,
  type RingClimate,
  ringClimate,
} from './climate.ts';
export {
  type GeneratorClimateProfile,
  hasCuratedClimateProfile,
  isClimatePosInOneillWindow,
  isOneillOptionBClimateWindow,
  ONEILL_CLIMATE_WINDOW_MARGIN_FRAC,
  ONEILL_CLIMATE_WINDOW_RAIN_DAMP,
  oneillClimateBandPairCount,
  resolveGeneratorClimateProfile,
} from './profiles.ts';
