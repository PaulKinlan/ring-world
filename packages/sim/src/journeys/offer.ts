// Which journeys can be joined now (#4947): the journeys of the ring year that holds ring time
// `nowS`, near a place. Pass ring time (`ringNowS(clock)`), never a previewed time of day.
import type { RingPos } from '@arcward/core';
import {
  type Journey,
  journeyYearAt,
  migrationJourneys,
  type RingContext,
} from '@arcward/worldgen';

/**
 * The journeys under way on a ring at ring time `nowS`, near `near` (the player). About 100 to
 * 600 ms the first time for a ring context, so call it when the journal opens or the year turns
 * over, not every tick.
 */
export function journeysOnOffer(ctx: RingContext, nowS: number, near?: RingPos): Journey[] {
  if (!Number.isFinite(nowS)) return [];
  const year = journeyYearAt(ctx.spec, nowS);
  return migrationJourneys(ctx, year, near ? { near } : {});
}
