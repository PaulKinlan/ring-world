// Season turns and storms, read from `weatherInto` in `@arcward/worldgen` (#4904).
import {
  classifySeasonQuarter,
  createWeatherSample,
  type PrecipKind,
  weatherInto,
} from '@arcward/worldgen';
import { bisectTime, spansWhere } from './search.ts';
import type { UpcomingEvent, UpcomingProvider } from './types.ts';

/** Rain, snow or dust at least this hard counts as a storm... */
export const STORM_PRECIP_RATE = 0.3;
/** ...if it lasts at least this long (game seconds). Shorter squalls are left out. */
export const STORM_MIN_S = 900;

const STORM_STEP_S = 900;
const STORM_REACH_S = 6 * 3600;
const STORM_TOL_S = 5;
const STORM_INSIDE_SAMPLES = 7;
const STORM_INSIDE_NEEDED = 5;
const SEASON_PROBE_S = 600;
const SEASON_TOL_S = 0.5;
const scratch = createWeatherSample();

function quarterOf(phase: number): number {
  return Math.min(3, Math.max(0, Math.floor(phase * 4)));
}

/**
 * The moments the season changes quarter (spring bloom, summer peak, autumn drift, winter
 * refuge). The season phase runs steadily, so its speed is measured from two samples, each turn
 * is predicted, and the prediction is confirmed against the weather function either side.
 */
export const seasonTurnProvider: UpcomingProvider = (query) => {
  const ring = query.ctx.ring;
  const place = query.place;
  const phaseAt = (t: number): number => weatherInto(ring, place, t, scratch).seasonPhase;
  const p0 = phaseAt(query.fromS);
  const p1 = phaseAt(query.fromS + SEASON_PROBE_S);
  if (!Number.isFinite(p0) || !Number.isFinite(p1)) return [];
  let advance = p1 - p0;
  if (advance < 0) advance += 1;
  // No movement, or so fast that two samples cannot measure it: no turns to report.
  if (!(advance > 0) || advance > 0.25) return [];
  const periodS = SEASON_PROBE_S / advance;
  const quarterS = periodS / 4;
  const events: UpcomingEvent[] = [];
  let t = query.fromS + ((quarterOf(p0) + 1) / 4 - p0) * periodS;
  for (; t < query.toS && events.length < query.maxPerKind; t += quarterS) {
    let turnS = t;
    const before = quarterOf(phaseAt(t - SEASON_TOL_S));
    const afterPhase = phaseAt(t + SEASON_TOL_S);
    let after = quarterOf(afterPhase);
    if (before === after) {
      // The prediction missed: search this quarter properly.
      const a = t - quarterS * 0.5;
      const b = t + quarterS * 0.5;
      const qa = quarterOf(phaseAt(a));
      if (quarterOf(phaseAt(b)) === qa) continue;
      turnS = bisectTime((x) => quarterOf(phaseAt(x)) !== qa, a, b, SEASON_TOL_S);
      after = quarterOf(phaseAt(turnS + SEASON_TOL_S));
      t = turnS;
    }
    if (turnS < query.fromS || turnS >= query.toS) continue;
    events.push({
      kind: 'season-turn',
      startS: turnS,
      endS: turnS,
      strength: 1,
      where: { ts0: place.ts0, s: place.s, u: place.u, h: place.h },
      detail: classifySeasonQuarter(after * 16_384),
    });
  }
  return events;
};

/** Spells of hard rain, snow or dust at the place. */
export const stormProvider: UpcomingProvider = (query) => {
  const ring = query.ctx.ring;
  const place = query.place;
  const stormy = (t: number): boolean => {
    const w = weatherInto(ring, place, t, scratch);
    return w.precipKind !== 'none' && w.precipRate >= STORM_PRECIP_RATE;
  };
  const spans = spansWhere(
    stormy,
    query.fromS,
    query.toS,
    STORM_STEP_S,
    STORM_REACH_S,
    STORM_TOL_S,
    query.maxPerKind * 2,
  );
  const events: UpcomingEvent[] = [];
  for (const span of spans) {
    if (events.length >= query.maxPerKind) break;
    if (span.endS - span.startS < STORM_MIN_S) continue;
    // Peak strength and what falls, from a handful of samples inside the spell.
    // A spell that is mostly gaps (flickering squalls) is not a storm.
    let strength = 0;
    let detail: PrecipKind = 'none';
    let stormySamples = 0;
    for (let i = 1; i <= STORM_INSIDE_SAMPLES; i++) {
      const at = span.startS + ((span.endS - span.startS) * i) / (STORM_INSIDE_SAMPLES + 1);
      const w = weatherInto(ring, place, at, scratch);
      if (w.precipKind === 'none' || w.precipRate < STORM_PRECIP_RATE) continue;
      stormySamples++;
      if (w.precipRate > strength) {
        strength = w.precipRate;
        detail = w.precipKind;
      }
    }
    if (stormySamples < STORM_INSIDE_NEEDED) continue;
    events.push({
      kind: 'storm',
      startS: span.startS,
      endS: span.endS,
      strength: Math.min(1, Math.max(0, strength)),
      where: { ts0: place.ts0, s: place.s, u: place.u, h: place.h },
      detail,
    });
  }
  return events;
};
