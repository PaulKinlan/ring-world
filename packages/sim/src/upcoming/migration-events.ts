// Migrations passing a place, read from the ecology grid's seasonal flow (#4904).
//
// The flow at a place depends on the season and on how many animals the grid holds. The season
// is a function of time; the numbers are the grid as it stands now. So this is a forecast: "with
// the herds as they are today, the wave passes here then". Without a grid it returns nothing.
import { absS } from '@arcward/core';
import {
  createEcologyMigrationFlow,
  createSeasonForcing,
  evalSeasonForcing,
  sampleMigrationFlowInto,
} from '@arcward/worldgen';
import { spansWhere } from './search.ts';
import type { UpcomingEvent, UpcomingProvider } from './types.ts';

/** A place has a migration worth telling about if the seasonal wave reaches this intensity. */
export const MIGRATION_INTENSITY = 0.35;
/** "The migration is here" while the wave is within this share of its peak at the place. */
export const MIGRATION_PEAK_SHARE = 0.85;

const COARSE_PER_SEASON = 48;
const MIGRATION_TOL_S = 5;
const flow = createEcologyMigrationFlow();
const forcing = createSeasonForcing();

export const migrationProvider: UpcomingProvider = (query) => {
  const source = query.ctx.ecology;
  if (!source?.grid?.layout || !Number.isFinite(source.timeS)) return [];
  const grid = source.grid;
  const stepGameS = grid.stepGameS;
  const periodS = grid.season?.periodGameS;
  if (!(stepGameS > 0) || !Number.isFinite(periodS) || !(periodS > 0)) return [];
  const place = query.place;
  const s = absS(place);
  const opts = { seasonForcing: forcing, ring: query.ctx.ring.spec };
  const intensityAt = (t: number): number => {
    const step = grid.stepIndex + (t - source.timeS) / stepGameS;
    evalSeasonForcing(grid.season, step, stepGameS, forcing);
    return sampleMigrationFlowInto(grid, s, place.u, flow, opts).intensity;
  };
  // The wave repeats every season, so one season of samples gives its peak at this place.
  const stepS = periodS / COARSE_PER_SEASON;
  const t0 = Math.floor(query.fromS / stepS) * stepS;
  let peak = 0;
  for (let i = 0; i < COARSE_PER_SEASON; i++) peak = Math.max(peak, intensityAt(t0 + i * stepS));
  if (!(peak >= MIGRATION_INTENSITY)) return [];
  const level = Math.max(MIGRATION_INTENSITY, peak * MIGRATION_PEAK_SHARE);
  const spans = spansWhere(
    (t) => intensityAt(t) >= level,
    query.fromS,
    query.toS,
    stepS,
    periodS,
    MIGRATION_TOL_S,
    query.maxPerKind,
  );
  const events: UpcomingEvent[] = [];
  for (const span of spans) {
    let strength = 0;
    let detail = '';
    for (let i = 1; i <= 7; i++) {
      const v = intensityAt(span.startS + ((span.endS - span.startS) * i) / 8);
      if (v > strength) {
        strength = v;
        detail = flow.dominantSpeciesId;
      }
    }
    events.push({
      kind: 'migration',
      startS: span.startS,
      endS: span.endS,
      strength: Math.min(1, Math.max(0, strength)),
      where: { ts0: place.ts0, s: place.s, u: place.u, h: place.h },
      detail,
    });
  }
  return events;
};
