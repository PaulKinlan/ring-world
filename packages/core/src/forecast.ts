// Migration forecast for watched places (design 46 "The ring keeps time while you are away",
// issue #5053). The ecology grid that says when a migration passes a place lives in the sim
// worker, so the page asks the sim: `forecastMigrations` out, `migrationForecast` back with the
// same `id`. Times are game seconds on the sim clock, like `upcomingEvents` in `@arcward/sim`.
import type { RingPos } from './coords.ts';

/** Most places one request may ask about (the Upcoming panel watches at most 8). */
export const MAX_FORECAST_PLACES = 16;

/** Most migration passings returned for one place. */
export const MAX_FORECAST_PASSINGS_PER_PLACE = 8;

/** A place to forecast. `id` is the page's own handle, echoed back; it never reaches a model. */
export interface ForecastPlace {
  readonly id: string;
  readonly pos: RingPos;
}

/** Page -> sim: when do migrations pass these places between `fromS` and `toS`? */
export interface MigrationForecastRequest {
  /** Echoed in the reply so the page can drop answers to requests it has moved on from. */
  readonly id: number;
  /** At most `MAX_FORECAST_PLACES`; the sim ignores the rest. */
  readonly places: readonly ForecastPlace[];
  /** Window start, game seconds. */
  readonly fromS: number;
  /** Window end, game seconds; must be after `fromS`. */
  readonly toS: number;
  /** Most passings per place, 1..`MAX_FORECAST_PASSINGS_PER_PLACE`. Default 2. */
  readonly maxPerPlace?: number;
}

/** One migration wave passing a place. */
export interface MigrationPassing {
  /** When it begins, game seconds. Earlier than the window's start if already under way. */
  readonly startS: number;
  /** When it ends, game seconds. */
  readonly endS: number;
  /** How dense the migration is at the place, 0..1. */
  readonly strength: number;
  /** Generated id of the dominant migrating species (never player text). */
  readonly speciesId: string;
}

/** The passings found for one requested place. */
export interface ForecastPlacePassings {
  readonly id: string;
  /** Earliest first. Empty when no migration passes in the window. */
  readonly passings: readonly MigrationPassing[];
}

/** Sim -> page: the answer to one `forecastMigrations` request. */
export interface MigrationForecastResult {
  readonly id: number;
  /**
   * False when the sim has no ecology grid to read (ecology is off, or the grid is still being
   * built); `places` is then empty and the page shows no migration lines.
   */
  readonly available: boolean;
  /** One entry per requested place the sim looked at, in request order. */
  readonly places: readonly ForecastPlacePassings[];
}
