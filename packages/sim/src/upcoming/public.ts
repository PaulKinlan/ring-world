// Public exports for packages/sim/src/upcoming (#4904, idea W6 "The ring keeps time").

export {
  FORECAST_DEFAULT_PER_PLACE,
  forecastMigrations,
  migrationForecastContext,
} from './forecast.ts';
export { ECLIPSE_BELOW, FIRST_LIGHT_FROM, FIRST_LIGHT_TO } from './light-events.ts';
export { MIGRATION_INTENSITY, MIGRATION_PEAK_SHARE } from './migration-events.ts';
export {
  UPCOMING_KINDS,
  type UpcomingContext,
  type UpcomingEcologySource,
  type UpcomingEvent,
  type UpcomingKind,
  type UpcomingOptions,
} from './types.ts';
export { upcomingEvents } from './upcoming.ts';
export { STORM_MIN_S, STORM_PRECIP_RATE } from './weather-events.ts';
