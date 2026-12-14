// Public exports for packages/sim/src/upcoming (#4904, #5990, idea W6 "The ring keeps time").

export {
  FLOWERING_MIN_STRENGTH,
  FLOWERING_PEAK_SHARE,
  FLOWERING_TOL_S,
} from './flowering-events.ts';
export {
  FORECAST_DEFAULT_PER_PLACE,
  forecastMigrations,
  migrationForecastContext,
} from './forecast.ts';
export { ECLIPSE_BELOW, FIRST_LIGHT_FROM, FIRST_LIGHT_TO } from './light-events.ts';
export {
  describeForecastKind,
  EVALUATED_PHENOMENA,
  type EvaluatedPhenomenon,
  nextReturnWindows,
  occurrenceIdFor,
  type UpcomingForecastMeta,
} from './metadata.ts';
export { MIGRATION_INTENSITY, MIGRATION_PEAK_SHARE } from './migration-events.ts';
export { SHADOW_EDGE_PENUMBRA_MIN, SHADOW_EDGE_TOL_S } from './shadow-edge-events.ts';
export {
  UPCOMING_KINDS,
  type UpcomingConfidence,
  type UpcomingContext,
  type UpcomingEcologySource,
  type UpcomingEvent,
  type UpcomingKind,
  type UpcomingOptions,
} from './types.ts';
export { upcomingEvents } from './upcoming.ts';
export { STORM_MIN_S, STORM_PRECIP_RATE } from './weather-events.ts';
