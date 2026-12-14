// Local flowering peak forecasts (#5990), backed directly by `seasonLookInto` in
// `@arcward/worldgen` (`docs/design/62-the-land-through-the-year.md`). Zero invented pulses:
// weak-season rings, permafrost peaks, and snowbound sites yield `[]`.
import { absS, createSeasonLook, floorMod, type RingSpec } from '@arcward/core';
import {
  createSeasonPlace,
  deriveSeasonCycle,
  type RingContext,
  SEASON_LOOK_RULES,
  type SeasonCycle,
  seasonLookInto,
  seasonPlaceInto,
} from '@arcward/worldgen';
import { bisectTime } from './search.ts';
import type { UpcomingEvent, UpcomingProvider } from './types.ts';

/** Minimum seasonal bloom intensity to qualify as a local flowering peak. */
export const FLOWERING_MIN_STRENGTH = 0.25;
/** Window bounds embrace bloom within this share of the local annual peak. */
export const FLOWERING_PEAK_SHARE = 0.6;
/** Edge refinement tolerance for flowering peak windows, game seconds. */
export const FLOWERING_TOL_S = 5;

const CYCLE_SAMPLES = 64;
const Q16_ONE = 65_536;
const seasonCycles = new WeakMap<RingContext, SeasonCycle>();
const scratchPlace = createSeasonPlace();
const scratchLook = createSeasonLook();

function cycleFor(ring: RingContext): SeasonCycle | null {
  let cached = seasonCycles.get(ring);
  if (cached) return cached;
  const spec = ring.spec as RingSpec;
  if (!spec || typeof spec.seed !== 'bigint' || !spec.light) return null;
  try {
    cached = deriveSeasonCycle(spec);
    seasonCycles.set(ring, cached);
    return cached;
  } catch {
    return null;
  }
}

/**
 * Finds local seasonal flowering peaks at `query.place`. Uses the same deterministic
 * phenology rule (`seasonLookInto` `bloom`) as the world renderer, returning `[]` wherever
 * seasonal amplitude, air temperature, or snow cover suppress blooming.
 */
export const floweringProvider: UpcomingProvider = (query) => {
  const ring = query.ctx.ring;
  const cycle = cycleFor(ring);
  if (!cycle || !Number.isFinite(cycle.periodGameS) || !(cycle.periodGameS > 0)) return [];

  const periodS = cycle.periodGameS;
  const spec = ring.spec;
  const circM = spec.circumferenceM > 0 ? spec.circumferenceM : 1;
  const sNorm = floorMod(absS(query.place), circM) / circM;
  const halfW = spec.widthM > 0 ? spec.widthM * 0.5 : 1;
  const uNorm = Math.min(1, Math.max(-1, query.place.u / halfW));
  const groundM = Number.isFinite(query.place.h) ? query.place.h : 0;

  try {
    seasonPlaceInto(ring, sNorm, uNorm, groundM, scratchPlace);
  } catch {
    return [];
  }

  const bloomAt = (t: number): number => seasonLookInto(cycle, t, scratchPlace, scratchLook).bloom;

  // Locate the single annual peak inside `[0, periodS)` centered cleanly on `bloomPeakTurns` +
  // an explicit coarse scan in case temperature threshold shifts peak slightly after mid-spring.
  const phaseOffset = Number.isFinite(cycle.phaseOffsetQ16)
    ? Math.trunc(cycle.phaseOffsetQ16) / Q16_ONE
    : 0;
  const nominalFrac = floorMod(SEASON_LOOK_RULES.bloomPeakTurns - phaseOffset, 1);
  let peakT = nominalFrac * periodS;
  let peak = bloomAt(peakT);

  const coarseStepS = periodS / CYCLE_SAMPLES;
  for (let i = 0; i < CYCLE_SAMPLES; i++) {
    const t = (i + 0.5) * coarseStepS;
    const v = bloomAt(t);
    if (v > peak) {
      peak = v;
      peakT = t;
    }
  }

  if (!(peak >= FLOWERING_MIN_STRENGTH)) return [];
  const level = Math.max(FLOWERING_MIN_STRENGTH, peak * FLOWERING_PEAK_SHARE);
  const above = (t: number): boolean => bloomAt(t) >= level;
  if (!above(peakT)) return [];

  // Walk backward/forward up to half a seasonal cycle around `peakT` to bracket the pulse.
  const stepS = Math.max(10, periodS / 96);
  const halfSteps = Math.ceil((periodS * 0.5) / stepS);

  let innerStart = peakT;
  let outerStart = peakT - stepS;
  let foundStart = false;
  for (let i = 0; i < halfSteps; i++) {
    if (!above(outerStart)) {
      foundStart = true;
      break;
    }
    innerStart = outerStart;
    outerStart -= stepS;
  }
  if (!foundStart) return [];
  const baseStartS = bisectTime(above, outerStart, innerStart, FLOWERING_TOL_S);

  let innerEnd = peakT;
  let outerEnd = peakT + stepS;
  let foundEnd = false;
  for (let i = 0; i < halfSteps; i++) {
    if (!above(outerEnd)) {
      foundEnd = true;
      break;
    }
    innerEnd = outerEnd;
    outerEnd += stepS;
  }
  if (!foundEnd) return [];
  const baseEndS = bisectTime((t) => !above(t), innerEnd, outerEnd, FLOWERING_TOL_S);

  if (!(baseEndS > baseStartS)) return [];

  // Re-evaluate refined peak intensity inside the final bracket.
  let strength = peak;
  for (let i = 1; i <= 5; i++) {
    const v = bloomAt(baseStartS + ((baseEndS - baseStartS) * i) / 6);
    if (v > strength) strength = v;
  }
  const detail = strength >= 0.7 ? 'full-bloom' : 'light-bloom';
  const kMin = Math.floor((query.fromS - baseEndS) / periodS);
  const kMax = Math.ceil((query.toS - baseStartS) / periodS);
  const events: UpcomingEvent[] = [];

  for (let k = kMin; k <= kMax && events.length < query.maxPerKind; k++) {
    const startS = baseStartS + k * periodS;
    const endS = baseEndS + k * periodS;
    if (endS <= query.fromS || startS >= query.toS) continue;
    events.push({
      kind: 'flowering',
      startS,
      endS,
      strength: Math.min(1, Math.max(0, strength)),
      where: {
        ts0: query.place.ts0,
        s: query.place.s,
        u: query.place.u,
        h: query.place.h,
      },
      detail,
    });
  }

  return events;
};
