// "What happens next at a place": a search over the existing functions of time
// (`docs/tasks/sim-upcoming-events.md`, #4904, design 46). Pure and deterministic: nothing is
// simulated, so it answers for the next three days as cheaply as for the next minute.
import type { RingPos } from '@arcward/core';
import { floweringProvider } from './flowering-events.ts';
import { eclipseProvider, firstLightProvider } from './light-events.ts';
import { migrationProvider } from './migration-events.ts';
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

const DEFAULT_MAX_PER_KIND = 32;
const KIND_ORDER = new Map(UPCOMING_KINDS.map((kind, i) => [kind, i]));

function isPlace(place: RingPos): boolean {
  return (
    !!place &&
    Number.isFinite(place.ts0) &&
    Number.isFinite(place.s) &&
    Number.isFinite(place.u) &&
    Number.isFinite(place.h)
  );
}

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
  if (!ctx?.ring?.spec || !isPlace(place)) return [];
  if (!Number.isFinite(fromS) || !Number.isFinite(toS) || !(toS > fromS)) return [];
  if (!Array.isArray(kinds)) return [];
  const rawMax = options.maxPerKind;
  const maxPerKind = Number.isFinite(rawMax)
    ? Math.min(256, Math.max(1, Math.floor(rawMax as number)))
    : DEFAULT_MAX_PER_KIND;
  const query = { ctx, place, fromS, toS, maxPerKind, shared: new Map<string, unknown>() };
  const events: UpcomingEvent[] = [];
  const seen = new Set<UpcomingKind>();
  for (const kind of kinds as readonly UpcomingKind[]) {
    if (seen.has(kind) || !Object.hasOwn(PROVIDERS, kind)) continue;
    seen.add(kind);
    for (const event of PROVIDERS[kind](query)) events.push(event);
  }
  return events.sort(
    (a, b) => a.startS - b.startS || (KIND_ORDER.get(a.kind) ?? 0) - (KIND_ORDER.get(b.kind) ?? 0),
  );
}
