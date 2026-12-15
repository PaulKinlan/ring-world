// "What happens next at a place": a search over the existing functions of time
// (`docs/tasks/sim-upcoming-events.md`, #4904, design 46). Pure and deterministic: nothing is
// simulated, so it answers for the next three days as cheaply as for the next minute.
import type { RingPos } from '@arcward/core';
import { floweringProvider } from './flowering-events.ts';
import { eclipseProvider, firstLightProvider } from './light-events.ts';
import { migrationProvider } from './migration-events.ts';
import { runUpcomingProviders } from './query.ts';
import { shadowEdgeProvider } from './shadow-edge-events.ts';
import {
  UPCOMING_KINDS,
  type UpcomingContext,
  type UpcomingEvent,
  type UpcomingKind,
  type UpcomingOptions,
  type UpcomingProvider,
} from './types.ts';
import { seasonTurnProvider, stormProvider } from './weather-events.ts';

/** One provider per kind. A kind whose source is missing returns nothing. */
const PROVIDERS: Readonly<Record<UpcomingKind, UpcomingProvider>> = {
  eclipse: eclipseProvider,
  'first-light': firstLightProvider,
  'shadow-edge': shadowEdgeProvider,
  'season-turn': seasonTurnProvider,
  storm: stormProvider,
  migration: migrationProvider,
  flowering: floweringProvider,
};

/**
 * The notable events at `place` that overlap game time `fromS..toS`, earliest first. An event
 * already under way at `fromS` is included with its real start. `kinds` picks what to look for
 * (all of them by default); unknown kinds are ignored. Returns nothing for an empty or invalid
 * window, an invalid place or a ring it cannot read.
 */
export function upcomingEvents(
  ctx: UpcomingContext,
  place: RingPos,
  fromS: number,
  toS: number,
  kinds: readonly UpcomingKind[] = UPCOMING_KINDS,
  options: UpcomingOptions = {},
): UpcomingEvent[] {
  return runUpcomingProviders(ctx, place, fromS, toS, kinds, PROVIDERS, options);
}
