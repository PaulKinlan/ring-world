// Season look at a place and time (docs/design/62-the-land-through-the-year.md, #5206):
// pure, allocation-free, deterministic function turning a ring's SeasonCycle and local climate
// into the eight-number SeasonLook read by the renderer and G9's year dial.
// Uses @arcward/detmath only (zero host Math.sin/cos/exp/pow/hypot).
import { clamp, dcos, dsin, smoothstep } from '@arcward/detmath';
import { climateInto, createClimateSample, LAPSE_C_PER_M } from '../climate/climate.ts';
import type { RingContext } from '../context/ring-context.ts';
import { createSeasonForcing, evalSeasonForcing, type SeasonCycle } from './season.ts';

// ---------------------------------------------------------------------------
// Temporary local mirror of `packages/core/src/season-look.ts` (PR #5215 / #5204).
// Swap to `import { NEUTRAL_SEASON_LOOK, SEASON_SNOW_LINE_SHIFT_MAX_M, sanitizeSeasonLook,
// type SeasonLook } from '@arcward/core'` as soon as PR #5215 merges onto main.
// ---------------------------------------------------------------------------

/** How the land looks today at one place. Ranges are on each field. */
export interface SeasonLook {
  /** Leaf on deciduous plants, 0 bare to 1 full. Neutral 1. */
  leaf: number;
  /** Autumn colour, 0 green to 1 fully turned. Neutral 0. */
  turn: number;
  /** Snow lying on open flat ground, 0 none to 1 deep. Neutral 0. */
  snow: number;
  /** Dryness of grass, 0 lush to 1 straw. Neutral 0. */
  dry: number;
  /** Flowering, 0 none to 1 peak. Neutral 0. */
  bloom: number;
  /** sin of the season phase (-1..1). Neutral 0. */
  phaseSin: number;
  /** cos of the season phase (-1..1). Neutral 1. */
  phaseCos: number;
  /** Snow line shift in metres, negative is lower, within ±SEASON_SNOW_LINE_SHIFT_MAX_M. Neutral 0. */
  snowLineShiftM: number;
}

const SEASON_SNOW_LINE_SHIFT_MAX_M = 3000;

const NEUTRAL_SEASON_LOOK: Readonly<SeasonLook> = Object.freeze({
  leaf: 1,
  turn: 0,
  snow: 0,
  dry: 0,
  bloom: 0,
  phaseSin: 0,
  phaseCos: 1,
  snowLineShiftM: 0,
});

function clampOrFallback(v: unknown, lo: number, hi: number, fallback: number): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) return fallback;
  return v < lo ? lo : v > hi ? hi : v;
}

function sanitizeSeasonLook(
  input: Partial<Readonly<SeasonLook>> | null | undefined,
  out: SeasonLook,
): SeasonLook {
  const n = NEUTRAL_SEASON_LOOK;
  const i = input ?? n;
  out.leaf = clampOrFallback(i.leaf, 0, 1, n.leaf);
  out.turn = clampOrFallback(i.turn, 0, 1, n.turn);
  out.snow = clampOrFallback(i.snow, 0, 1, n.snow);
  out.dry = clampOrFallback(i.dry, 0, 1, n.dry);
  out.bloom = clampOrFallback(i.bloom, 0, 1, n.bloom);
  const s = clampOrFallback(i.phaseSin, -1, 1, Number.NaN);
  const c = clampOrFallback(i.phaseCos, -1, 1, Number.NaN);
  const len = Math.sqrt(s * s + c * c);
  if (Number.isFinite(len) && len > 1e-6) {
    out.phaseSin = s / len;
    out.phaseCos = c / len;
  } else {
    out.phaseSin = n.phaseSin;
    out.phaseCos = n.phaseCos;
  }
  out.snowLineShiftM = clampOrFallback(
    i.snowLineShiftM,
    -SEASON_SNOW_LINE_SHIFT_MAX_M,
    SEASON_SNOW_LINE_SHIFT_MAX_M,
    n.snowLineShiftM,
  );
  return out;
}

// ---------------------------------------------------------------------------
// Season place & look computation
// ---------------------------------------------------------------------------

/** Long-term climate properties at a single place on the ring, used by `seasonLookInto`. */
export interface SeasonPlace {
  /** Mean air temperature at the ground, °C. */
  tempC: number;
  /** Mean climate wetness in (0, 1). */
  wetness: number;
  /** Ground height above ring datum, metres. */
  groundM: number;
}

const TWO_PI = 2 * Math.PI;
const INV_Q16 = 1 / 65_536;

// Leaf phenology lags seasonal forcing by 1/12 of a year (30° = pi/6 rad) so leaves flush
// after spring warming and stay on through mid-autumn cooling before dropping in late autumn.
const LEAF_LAG_RAD = Math.PI / 6;
const LEAF_LAG_COS = dcos(LEAF_LAG_RAD);
const LEAF_LAG_SIN = dsin(LEAF_LAG_RAD);

// Season-strength smoothstep knees: weak-season rings (e.g. artificial light with small swings)
// stay near neutral (within 0.05), while orbital and strong shadow-square rings reach full depth.
const TEMP_AMP_WEAK_C = 2.2;
const TEMP_AMP_FULL_C = 6.5;
const INS_AMP_WEAK = 0.14;
const INS_AMP_FULL = 0.28;
const WET_AMP_WEAK = 0.1;
const WET_AMP_FULL = 0.22;

// Cold dormancy: winter trough <= 4 °C gives full deciduous shedding; >= 18 °C stays evergreen.
const DORMANCY_COLD_C = 4.0;
const DORMANCY_WARM_C = 18.0;
const LEAF_TEMP_LOW_C = -1.0;
const LEAF_TEMP_HIGH_C = 10.0;

// Snow cover (choice SL1: pure function of today's temperature & wetness, no history):
// starts below +1 °C, full by -4 °C where seasonal wetness >= 0.38 (dry desert <= 0.12 stays bare).
const SNOW_START_C = 1.0;
const SNOW_FULL_C = -4.0;
const SNOW_WET_LO = 0.12;
const SNOW_WET_HI = 0.38;

// Grass dryness: rises with heat (14..30 °C) and low seasonal wetness (aridity 0.15..0.72).
const DRY_TEMP_LO_C = 14.0;
const DRY_TEMP_HI_C = 30.0;
const DRY_ARID_LO = 0.15;
const DRY_ARID_HI = 0.72;

// Spring flowering: peaks while growth is rising (cos > 0) in mild moist spring weather.
const BLOOM_TEMP_LO_C = 2.0;
const BLOOM_TEMP_HI_C = 10.0;
const BLOOM_HEAT_FADE_LO_C = 26.0;
const BLOOM_HEAT_FADE_HI_C = 36.0;
const BLOOM_WET_LO = 0.1;
const BLOOM_WET_HI = 0.35;

const scratchClimate = createClimateSample();
const scratchForcing = createSeasonForcing();

/** Allocates a reusable `SeasonPlace` scratch struct. */
export function createSeasonPlace(): SeasonPlace {
  return { tempC: 14, wetness: 0.5, groundM: 0 };
}

/**
 * Samples the ring's long-term climate at `(sNorm, uNorm, groundM)` into `out` without allocating
 * after the ring's climate grid is built.
 */
export function seasonPlaceInto(
  ctx: RingContext,
  sNorm: number,
  uNorm: number,
  groundM: number,
  out: SeasonPlace,
): SeasonPlace {
  if (!out || typeof out !== 'object' || Array.isArray(out)) {
    throw new RangeError('seasonPlaceInto: out place object is required');
  }
  if (typeof groundM !== 'number' || !Number.isFinite(groundM)) {
    throw new RangeError(`seasonPlaceInto: groundM (${groundM}) must be finite`);
  }
  climateInto(ctx, sNorm, uNorm, scratchClimate, groundM);
  out.tempC = scratchClimate.tempC;
  out.wetness = scratchClimate.wetness;
  out.groundM = groundM;
  return out;
}

/**
 * Pure, deterministic, allocation-free evaluation of the land's `SeasonLook` at `timeS` (game
 * seconds) and `place` under `cycle`. Uses only the given time (choice SL1: no snowfall or
 * phenology history) and `@arcward/detmath` arithmetic. Writes into and returns `out`.
 */
export function seasonLookInto(
  cycle: Readonly<SeasonCycle>,
  timeS: number,
  place: Readonly<SeasonPlace>,
  out: SeasonLook,
): SeasonLook {
  if (!cycle || typeof cycle !== 'object') {
    throw new RangeError('seasonLookInto: cycle must be an object');
  }
  if (!place || typeof place !== 'object') {
    throw new RangeError('seasonLookInto: place must be an object');
  }
  if (!out || typeof out !== 'object' || Array.isArray(out)) {
    throw new RangeError('seasonLookInto: out look object is required');
  }

  evalSeasonForcing(cycle, timeS, 1, scratchForcing);

  const angle = scratchForcing.phaseQ16 * INV_Q16 * TWO_PI;
  const phaseSin = dsin(angle);
  const phaseCos = dcos(angle);
  const tempDeltaC = scratchForcing.tempDeltaC * 0.1;
  const wetnessScale = scratchForcing.wetnessScaleQ16 * INV_Q16;

  const tempAmp =
    Number.isFinite(cycle.tempAmplitudeC) && cycle.tempAmplitudeC > 0 ? cycle.tempAmplitudeC : 0;
  const insAmp =
    Number.isFinite(cycle.insolationAmplitudeQ16) && cycle.insolationAmplitudeQ16 > 0
      ? cycle.insolationAmplitudeQ16 * INV_Q16
      : 0;
  const wetAmp =
    Number.isFinite(cycle.wetnessAmplitudeQ16) && cycle.wetnessAmplitudeQ16 > 0
      ? cycle.wetnessAmplitudeQ16 * INV_Q16
      : 0;

  const tempStrength = smoothstep(TEMP_AMP_WEAK_C, TEMP_AMP_FULL_C, tempAmp);
  const insStrength = smoothstep(INS_AMP_WEAK, INS_AMP_FULL, insAmp);
  const wetStrength = smoothstep(WET_AMP_WEAK, WET_AMP_FULL, wetAmp);
  const seasonStrength = clamp(0.6 * tempStrength + 0.3 * insStrength + 0.1 * wetStrength, 0, 1);

  const meanTempC = Number.isFinite(place.tempC) ? place.tempC : 14;
  const meanWetness = Number.isFinite(place.wetness) ? clamp(place.wetness, 0, 1) : 0.5;

  const localTempC = meanTempC + tempDeltaC;
  const seasonalWetness = clamp(meanWetness * wetnessScale, 0, 1);

  // Lagged seasonal wave: sin(angle - pi/6) flushes after spring warming and falls after autumn cooling.
  const laggedSin = phaseSin * LEAF_LAG_COS - phaseCos * LEAF_LAG_SIN;
  const laggedTempC = meanTempC + tempAmp * laggedSin;
  const laggedGrowth = clamp(1 + insAmp * laggedSin, 0.25, 1.75);
  const growthNorm = insAmp > 1e-4 ? clamp((laggedGrowth - 1) / insAmp, -1, 1) : 0;

  // 1. Leaf (deciduous canopy fullness): 0 bare .. 1 full. Neutral 1.
  const coldDormancy = 1 - smoothstep(DORMANCY_COLD_C, DORMANCY_WARM_C, meanTempC - tempAmp);
  const leafCurve =
    smoothstep(-0.7, 0.2, growthNorm) * smoothstep(LEAF_TEMP_LOW_C, LEAF_TEMP_HIGH_C, laggedTempC);
  const rawLeaf = 1 - coldDormancy * (1 - leafCurve);
  const leaf = 1 - seasonStrength * (1 - rawLeaf);

  // 2. Turn (autumn colour): rises as growth falls (cos < 0) while leaves remain, gone once bare.
  const autumnCooling = smoothstep(0.1, 0.85, -phaseCos) * smoothstep(-0.65, 0.15, -phaseSin);
  const leafPresent = smoothstep(0.05, 0.45, rawLeaf);
  const turn = seasonStrength * coldDormancy * autumnCooling * leafPresent;

  // 3. Snow (open flat ground): starts below +1 °C, full by -4 °C where wet enough.
  const snowCold = smoothstep(-SNOW_START_C, -SNOW_FULL_C, -localTempC);
  const snowWet = smoothstep(SNOW_WET_LO, SNOW_WET_HI, seasonalWetness);
  const snow = seasonStrength * snowCold * snowWet;

  // 4. Dry (grass dryness): rises with heat and low seasonal wetness.
  const dryHeat = smoothstep(DRY_TEMP_LO_C, DRY_TEMP_HI_C, localTempC);
  const dryArid = smoothstep(DRY_ARID_LO, DRY_ARID_HI, 1 - seasonalWetness);
  const dry = seasonStrength * dryHeat * dryArid * (1 - snow);

  // 5. Bloom (spring flowering): peaks in spring while growth is rising (cos > 0) in mild moist air.
  const springRising = smoothstep(0.15, 0.85, phaseCos) * smoothstep(-0.35, 0.35, phaseSin);
  const bloomTemp =
    smoothstep(BLOOM_TEMP_LO_C, BLOOM_TEMP_HI_C, localTempC) *
    (1 - smoothstep(BLOOM_HEAT_FADE_LO_C, BLOOM_HEAT_FADE_HI_C, localTempC));
  const bloomWet = smoothstep(BLOOM_WET_LO, BLOOM_WET_HI, seasonalWetness);
  const bloom = seasonStrength * springRising * bloomTemp * bloomWet;

  // 6. Snow line shift: seasonal temperature delta divided by standard lapse rate (6.5 °C / km).
  // Negative in winter (lower snow line so mountains whiten from the top down).
  const snowLineShiftM = (tempDeltaC / LAPSE_C_PER_M) * seasonStrength;

  out.leaf = leaf;
  out.turn = turn;
  out.snow = snow;
  out.dry = dry;
  out.bloom = bloom;
  out.phaseSin = phaseSin;
  out.phaseCos = phaseCos;
  out.snowLineShiftM = snowLineShiftM;

  return sanitizeSeasonLook(out, out);
}
