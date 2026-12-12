// The season look at a place and time (docs/design/62-the-land-through-the-year.md): how the
// land looks today, from the ring's season cycle (season.ts) and the place's climate (23).
// Pure and deterministic (@arcward/detmath only), allocation-free, and a function of the
// time given alone (choice SL1: no snowfall history), so a preview, a reload and a shared
// world all agree without saving anything.
import { type SeasonLook, sanitizeSeasonLook } from '@arcward/core';
import { dcos, dsin, smoothstep } from '@arcward/detmath';
import { climateInto, createClimateSample } from '../climate/climate.ts';
import type { RingContext } from '../context/ring-context.ts';
import type { SeasonCycle } from './season.ts';

const TWO_PI = 2 * Math.PI;
const Q16_ONE = 65_536;

/** The climate at the place being viewed: annual means, as `climateInto` gives them. */
export interface SeasonPlace {
  /** Mean air temperature at the ground, °C. */
  tempC: number;
  /** Wetness in (0, 1): rain / (rain + demand). */
  wetness: number;
  /** Ground height, m (the snow line shift is measured from it by the passes). */
  groundM: number;
}

/**
 * Thresholds of the rules in design 62. All in one place so the "As built" note, the log
 * and the tests name the same numbers.
 */
export const SEASON_LOOK_RULES = Object.freeze({
  /** How far leaf and colour lag behind the temperature wave, in turns of the year. */
  leafLagTurns: 0.06,
  /** How far lying snow lags behind the temperature wave, in turns. */
  snowLagTurns: 0.03,
  /** Seasonal swing (°C) below which the year counts as having no seasons, and where they are full. */
  seasonAmpStartC: 4,
  seasonAmpFullC: 9,
  /** Mean temperature above which deciduous plants ignore the seasons (tropics), and below which they follow them fully, °C. */
  temperateHotC: 26,
  temperateWarmC: 19,
  /** Lagged growth wave (-1..1) at which leaves start to fall, and where they are gone. */
  leafWaveFull: -0.3,
  leafWaveBare: -0.8,
  /** Lagged growth wave at which leaves start to turn while it falls, and where fully turned. */
  turnWaveStart: 0.6,
  turnWaveFull: -0.1,
  /** Lagged temperature at which deciduous plants are bare anyway (hard cold), °C. */
  leafBareC: -3,
  /** Lagged temperature above which cold alone takes no leaves, °C. */
  leafFullC: 2,
  /** Snow begins to lie below this temperature, °C. */
  snowStartC: 1,
  /** Snow is full below this temperature, °C. */
  snowFullC: -4,
  /** Effective wetness below which no snow lies (too dry to snow). */
  snowWetMin: 0.1,
  /** Effective wetness at which snow can be full. */
  snowWetFull: 0.3,
  /** Heat at which grass starts to dry, °C. */
  dryHeatStartC: 20,
  /** Heat at which grass is straw where it is dry enough, °C. */
  dryHeatFullC: 30,
  /** Effective wetness at or below which grass dries fully in the heat. */
  dryWetLow: 0.2,
  /** Effective wetness at or above which grass stays green in any heat. */
  dryWetHigh: 0.55,
  /** Where flowering peaks, in turns of the year (0 is spring rising, 0.25 summer). */
  bloomPeakTurns: 0.1,
  /** Sharpness of the flowering pulse (power of a raised cosine). */
  bloomSharpness: 6,
  /** Temperature below which nothing flowers, and above which flowering is full, °C. */
  bloomColdC: 4,
  bloomWarmC: 10,
  /** Air cools this much per km of height (design 62: 6.5 °C per km). */
  lapseCPerKm: 6.5,
});

/** A new place holding a mild, wet, sea-level climate. */
export function createSeasonPlace(): SeasonPlace {
  return { tempC: 14, wetness: 0.6, groundM: 0 };
}

const scratchClimate = createClimateSample();

/**
 * The place's climate at (sNorm, uNorm) with the ground at `groundM`, written into `out`.
 * Allocates nothing after the ring's first climate call.
 */
export function seasonPlaceInto(
  ctx: RingContext,
  sNorm: number,
  uNorm: number,
  groundM: number,
  out: SeasonPlace,
): SeasonPlace {
  const g = Number.isFinite(groundM) ? groundM : undefined;
  climateInto(ctx, sNorm, uNorm, scratchClimate, g);
  out.tempC = scratchClimate.tempC;
  out.wetness = scratchClimate.wetness;
  out.groundM = g ?? 0;
  return out;
}

function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

/** The season phase at `timeS` in turns [0, 1): the same convention as `evalSeasonForcing`, unquantised. */
export function seasonPhaseTurns(cycle: Readonly<SeasonCycle>, timeS: number): number {
  const period =
    Number.isFinite(cycle.periodGameS) && cycle.periodGameS > 0 ? cycle.periodGameS : 86_400;
  const t = Number.isFinite(timeS) ? timeS : 0;
  const raw = t / period;
  const frac = raw - Math.floor(raw);
  const off = Number.isFinite(cycle.phaseOffsetQ16)
    ? Math.trunc(cycle.phaseOffsetQ16) / Q16_ONE
    : 0;
  const p = frac + off;
  const w = p - Math.floor(p);
  return w >= 1 ? 0 : w;
}

/**
 * How the land looks at `place` at ring time `timeS`, written into `out` (sanitised).
 *
 * Phase 0 is spring rising, 0.25 the summer peak, 0.5 autumn falling, 0.75 the winter
 * trough (as `evalSeasonForcing`). Temperature, wetness and growth follow the same waves as
 * the ecology forcing, but are evaluated smoothly rather than per ecology step.
 */
export function seasonLookInto(
  cycle: Readonly<SeasonCycle>,
  timeS: number,
  place: Readonly<SeasonPlace>,
  out: SeasonLook,
): SeasonLook {
  const R = SEASON_LOOK_RULES;
  const phase = seasonPhaseTurns(cycle, timeS);
  const angle = phase * TWO_PI;
  const s = dsin(angle);
  const c = dcos(angle);

  const tempAmp = Math.max(0, finiteOr(cycle.tempAmplitudeC, 0));
  const wetAmp = finiteOr(cycle.wetnessAmplitudeQ16, 0) / Q16_ONE;
  const meanC = finiteOr(place.tempC, 14);
  const meanWet = finiteOr(place.wetness, 0.6);

  // Today's temperature, and the lagged one that plants answer to.
  const tempC = meanC + tempAmp * s;
  const leafAngle = angle - R.leafLagTurns * TWO_PI;
  const leafC = meanC + tempAmp * dsin(leafAngle);
  const coolingLagged = dcos(leafAngle); // negative while the lagged wave is falling
  const snowC = meanC + tempAmp * dsin(angle - R.snowLagTurns * TWO_PI);

  // Seasonal wetness: the ecology's lagged wave (season.ts), as a multiplier on the mean.
  const wetScale = 1 + wetAmp * (0.75 * s - 0.66 * c);
  const wetEff = meanWet * Math.max(0.25, wetScale);

  // How strongly this year has seasons (weak rings stay near neutral), and whether the place
  // is temperate enough for deciduous plants to answer them (hot places stay in leaf).
  const strength = smoothstep(R.seasonAmpStartC, R.seasonAmpFullC, tempAmp);
  const temperate = smoothstep(R.temperateHotC, R.temperateWarmC, meanC);
  const seasonal = strength * temperate;
  const wave = dsin(leafAngle); // the growth wave, lagged: -1 deep winter, +1 high summer

  // leaf: the growth wave's winter, where the year has seasons; and hard cold anywhere.
  const bareByWave = smoothstep(R.leafWaveFull, R.leafWaveBare, wave) * seasonal;
  const bareByCold = smoothstep(R.leafFullC, R.leafBareC, leafC);
  const leaf = 1 - Math.max(bareByWave, bareByCold);

  // turn: colour comes while the lagged wave falls, ahead of the leaves going; it fades out
  // over the turn of the year (by then they are bare wherever they turned fully), so spring
  // leaves come back green.
  const cooling = smoothstep(0.05, -0.25, coolingLagged);
  const turn = smoothstep(R.turnWaveStart, R.turnWaveFull, wave) * seasonal * cooling;

  // snow: lies when cold and wet enough; a function of today alone (SL1).
  const snow =
    smoothstep(R.snowStartC, R.snowFullC, snowC) * smoothstep(R.snowWetMin, R.snowWetFull, wetEff);

  // dry: heat and low seasonal wetness together.
  const dry =
    smoothstep(R.dryHeatStartC, R.dryHeatFullC, tempC) *
    smoothstep(R.dryWetHigh, R.dryWetLow, wetEff);

  // bloom: a pulse in mid spring, only where the year has real seasons and it is warm enough.
  const pulseBase = 0.5 + 0.5 * dcos(angle - R.bloomPeakTurns * TWO_PI);
  let pulse = 1;
  for (let k = 0; k < R.bloomSharpness; k++) pulse *= pulseBase;
  const bloom = pulse * strength * smoothstep(R.bloomColdC, R.bloomWarmC, tempC) * (1 - snow);

  // Snow line: the seasonal cooling over the lapse rate (negative is lower).
  const snowLineShiftM = ((tempAmp * s) / R.lapseCPerKm) * 1000;

  out.leaf = leaf;
  out.turn = turn;
  out.snow = snow;
  out.dry = dry;
  out.bloom = bloom;
  out.phaseSin = s;
  out.phaseCos = c;
  out.snowLineShiftM = snowLineShiftM;
  return sanitizeSeasonLook(out, out);
}
