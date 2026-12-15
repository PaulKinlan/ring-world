// The migration forecast the page asks for (#5053, design 46). The ecology grid lives in the sim
// worker, so the Upcoming panel sends `forecastMigrations` with its watched places and this
// answers from `upcomingEvents(..., ['migration'])` against the live grid.
import {
  type ForecastPlacePassings,
  MAX_FORECAST_PASSINGS_PER_PLACE,
  MAX_FORECAST_PLACES,
  type MigrationForecastRequest,
  type MigrationForecastResult,
  type MigrationPassing,
} from '@arcward/core';
import type { World } from '../core/types.ts';
import { getEcologyGrid, getEcologyGridTimeS } from '../ecology/state.ts';
import { sharedRingContext } from '../water/state.ts';
import { migrationProvider } from './migration-events.ts';
import { runUpcomingProviders } from './query.ts';
import type { UpcomingContext, UpcomingKind, UpcomingProvider } from './types.ts';

const MIGRATION_PROVIDERS: Readonly<Partial<Record<UpcomingKind, UpcomingProvider>>> = {
  migration: migrationProvider,
};

/** Passings per place when the request does not say. */
export const FORECAST_DEFAULT_PER_PLACE = 2;

/** The context a forecast reads in this world, or `null` without a ring or a live ecology grid. */
export function migrationForecastContext(world: World): UpcomingContext | null {
  const ring = world.ring;
  if (!ring) return null;
  const grid = getEcologyGrid(world);
  const timeS = getEcologyGridTimeS(world);
  if (!grid || timeS === null) return null;
  return { ring: sharedRingContext(ring), ecology: { grid, timeS } };
}

function safeId(id: unknown): number {
  return typeof id === 'number' && Number.isFinite(id) ? id : 0;
}

function perPlace(max: unknown): number {
  if (typeof max !== 'number' || !Number.isFinite(max)) return FORECAST_DEFAULT_PER_PLACE;
  return Math.min(MAX_FORECAST_PASSINGS_PER_PLACE, Math.max(1, Math.floor(max)));
}

/**
 * Answers one request. `available` is false when `ctx` has no ecology grid; then `places` is
 * empty. Places past `MAX_FORECAST_PLACES`, or with no string id, are skipped; a bad window or
 * position gives that place no passings.
 */
export function forecastMigrations(
  ctx: UpcomingContext | null,
  req: MigrationForecastRequest,
): MigrationForecastResult {
  const id = safeId(req?.id);
  if (!ctx?.ecology) return { id, available: false, places: [] };
  const list = Array.isArray(req.places) ? req.places.slice(0, MAX_FORECAST_PLACES) : [];
  const maxPerKind = perPlace(req.maxPerPlace);
  const places: ForecastPlacePassings[] = [];
  for (const place of list) {
    if (!place || typeof place.id !== 'string') continue;
    const passings: MigrationPassing[] = [];
    if (place.pos) {
      const events = runUpcomingProviders(
        ctx,
        place.pos,
        req.fromS,
        req.toS,
        ['migration'],
        MIGRATION_PROVIDERS,
        { maxPerKind },
      );
      for (const e of events) {
        passings.push({
          startS: e.startS,
          endS: e.endS,
          strength: e.strength,
          speciesId: e.detail,
        });
      }
    }
    places.push({ id: place.id, passings });
  }
  return { id, available: true, places };
}
