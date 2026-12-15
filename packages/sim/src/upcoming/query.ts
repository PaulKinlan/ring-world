// Shared bounded query executor for `@arcward/sim/upcoming` providers (#4904, #6309).
// Isolating this helper lets `forecast.ts` query `migrationProvider` directly inside the sim
// worker without bundling `thermals` or `weather-terminator` into `sim-boot`.
import type { RingPos } from '@arcward/core';
import {
  UPCOMING_KINDS,
  type UpcomingContext,
  type UpcomingEvent,
  type UpcomingKind,
  type UpcomingOptions,
  type UpcomingProvider,
} from './types.ts';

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

/** Runs `kinds` present in `providers` across `fromS..toS` at `place`, sorted chronologically. */
export function runUpcomingProviders(
  ctx: UpcomingContext,
  place: RingPos,
  fromS: number,
  toS: number,
  kinds: readonly UpcomingKind[],
  providers: Readonly<Partial<Record<UpcomingKind, UpcomingProvider>>>,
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
    if (seen.has(kind) || !Object.hasOwn(providers, kind)) continue;
    const provider = providers[kind];
    if (!provider) continue;
    seen.add(kind);
    for (const event of provider(query)) events.push(event);
  }
  return events.sort(
    (a, b) => a.startS - b.startS || (KIND_ORDER.get(a.kind) ?? 0) - (KIND_ORDER.get(b.kind) ?? 0),
  );
}
