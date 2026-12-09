// Deterministic, allocation-free Ringworld Shadow-Square Terminator Microclimate solver
// (docs/tasks/terminator-microclimate.md, #1106).
//
// Evaluates dawn mist, ground dew glint, dusk cooling-front gusts, and rim-wall inward
// downslope breezes as a pure function `f(spec, absS, u, heightM, aglM, timeS)` using only
// exact arithmetic and `@arcward/light` (zero `Math.random`, zero `Date.now`, zero per-call
// heap allocations).
import { floorMod, type RingSpec } from '@arcward/core';
import {
  ARTIFICIAL_SEGMENTS,
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
  lightAtInto,
} from '@arcward/light';
import { airDensityAt, craftAirThicknessM, safeGravityG } from '../craft/physics.ts';
import { EARTH_SCALE_HEIGHT_M } from '../craft/tuning.ts';
import {
  DEFAULT_TERMINATOR_WEATHER_TUNING,
  type TerminatorMicroclimateOptions,
  type TerminatorMicroclimateSample,
} from './types.ts';

const lightNow = createLightSample();
const lightPrev = createLightSample();
const lightNext = createLightSample();

const TERMINATOR_PENUMBRA_EPS = 1e-4;
const TERMINATOR_RATE_EPS = 1e-4;
const DEFAULT_WETNESS = 0.45;
const DEFAULT_TEMP_C = 14;

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0) || !Number.isFinite(x)) return 0;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Pure C1-continuous periodic wave in `[-1, 1]` built solely from `+`, `-`, `*` and `floorMod`,
 * guaranteeing bit-exact cross-engine determinism without transcendental calls.
 */
function smoothWave(cycles: number): number {
  const p = floorMod(cycles, 1);
  const t = p < 0.5 ? 2 * p : 2 * (1 - p);
  return 2 * (t * t * (3 - 2 * t)) - 1;
}

function isValidRingGeom(spec: RingSpec): boolean {
  return (
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0
  );
}

function seedToU32(seed: RingSpec['seed']): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffffffffn) >>> 0;
    return (lo ^ Math.imul(hi, 0x9e3779b9)) >>> 0;
  }
  return 0x811c9dc5;
}

function lightPeriodS(spec: RingSpec): number {
  if (spec.light.kind === 'squares') {
    const p = spec.light.plates.periodS;
    if (Number.isFinite(p) && p > 0) return p;
  }
  const dayS = dayLengthS(spec);
  return Number.isFinite(dayS) && dayS > 0 ? dayS : 0;
}

function resetSample(out: TerminatorMicroclimateSample): void {
  out.phase = 'none';
  out.penumbra = 0;
  out.mistDensity = 0;
  out.mistHeightM = 0;
  out.dewGlint = 0;
  out.gustMps = 0;
  out.gustS = 0;
  out.gustU = 0;
  out.airDensity = 0;
  out.moisture = 0;
  out.audioGustLevel = 0;
}

/** Allocates a fresh mutable `TerminatorMicroclimateSample` scratch struct for allocation-free sampling. */
export function createTerminatorMicroclimateSample(): TerminatorMicroclimateSample {
  return {
    phase: 'none',
    penumbra: 0,
    mistDensity: 0,
    mistHeightM: 0,
    dewGlint: 0,
    gustMps: 0,
    gustS: 0,
    gustU: 0,
    airDensity: 0,
    moisture: 0,
    audioGustLevel: 0,
  };
}

/**
 * Evaluates the Ringworld shadow-square terminator microclimate at `(absS, u, heightM, aglM, timeS)`
 * directly into `out` without heap allocations.
 *
 * Driven strictly by the shadow edge of `spec.light` (`squares`, `orbital`, or `artificial`),
 * atmospheric density, local moisture/temperature, and rim-wall proximity:
 * - **Dawn (warming edge):** ground-hugging mist, specular dew glint, and gentle warming breeze.
 * - **Dusk (cooling edge):** sharp sinking cooling-front gusts, muted dusk haze, and rim-wall inward flow.
 * - **Noon / midnight / vacuum / above ceiling / degraded artificial brownouts:** exact zero.
 */
export function evaluateTerminatorMicroclimateInto(
  spec: RingSpec,
  absS: number,
  u: number,
  heightM: number,
  aglM: number,
  timeS: number,
  opts?: Readonly<TerminatorMicroclimateOptions>,
  out: TerminatorMicroclimateSample = createTerminatorMicroclimateSample(),
): TerminatorMicroclimateSample {
  resetSample(out);

  if (
    !isValidRingGeom(spec) ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(heightM) ||
    !Number.isFinite(timeS)
  ) {
    return out;
  }

  const rho = airDensityAt(spec, heightM);
  const topM = craftAirThicknessM(spec);
  out.airDensity = Number.isFinite(rho) && rho > 0 ? rho : 0;
  if (!(out.airDensity > 0) || !(topM > 0) || heightM >= topM) {
    return out;
  }

  const tuning = opts?.tuning ?? DEFAULT_TERMINATOR_WEATHER_TUNING;
  const mask =
    opts?.repairedMask !== undefined && Number.isFinite(opts.repairedMask)
      ? opts.repairedMask >>> 0
      : 0;

  const periodS = lightPeriodS(spec);
  const tWrapped = periodS > 0 ? floorMod(timeS, periodS) : timeS;
  const wrappedAbsS = floorMod(absS, spec.circumferenceM);

  let schemeScale = 1.0;
  let isDegradedArtificial = false;
  if (spec.light.kind === 'artificial') {
    const cond = Number.isFinite(spec.light.artificial.condition)
      ? clamp01(spec.light.artificial.condition)
      : 0;
    const validMask = mask & ((1 << ARTIFICIAL_SEGMENTS) - 1);
    if (spec.light.artificial.kind === 'axis-line') {
      const segIndex = Math.min(
        ARTIFICIAL_SEGMENTS - 1,
        Math.max(0, Math.floor((wrappedAbsS / spec.circumferenceM) * ARTIFICIAL_SEGMENTS)),
      );
      const localRepaired = ((validMask >>> segIndex) & 1) !== 0;
      schemeScale = localRepaired ? 1.0 : cond;
      isDegradedArtificial = !localRepaired && cond < 0.999;
    } else {
      schemeScale = validMask !== 0 ? 1.0 : cond;
      isDegradedArtificial = cond < 0.999;
    }
    if (schemeScale <= 0) return out;

    // Degraded artificial rings flicker at noon/midnight on brownout segments; gate cleanly to dawn/dusk windows.
    const frac = dayFractionAt(spec, wrappedAbsS, tWrapped);
    const inDawnOrDusk = (frac > 0.15 && frac < 0.4) || (frac > 0.6 && frac < 0.85);
    if (!inDawnOrDusk) return out;
  }

  const rawDuskS = duskDurationS(spec);
  const validDusk = Number.isFinite(rawDuskS) && rawDuskS > 0;
  const dtProbe = validDusk ? clamp(rawDuskS * 0.05, 1, 60) : 5;
  const safeDuskS = validDusk ? rawDuskS : 100;

  lightAtInto(spec, wrappedAbsS, u, tWrapped, lightNow, mask);
  lightAtInto(spec, wrappedAbsS, u, tWrapped - dtProbe, lightPrev, mask);
  lightAtInto(spec, wrappedAbsS, u, tWrapped + dtProbe, lightNext, mask);

  const sunNow = clamp01(lightNow.sunVisible);
  const sunPrev = clamp01(lightPrev.sunVisible);
  const sunNext = clamp01(lightNext.sunVisible);
  const penumbra = 4 * sunNow * (1 - sunNow);
  const dsunDt = (sunNext - sunPrev) / (2 * dtProbe);
  let rate = dsunDt * safeDuskS;

  if (isDegradedArtificial) {
    // Reject dead-rail ember glow and high-frequency flicker reversals across +/-0.45*duskDurationS.
    const dtMacro = periodS > 0 ? Math.min(safeDuskS * 0.45, periodS * 0.2) : safeDuskS * 0.45;
    lightAtInto(spec, wrappedAbsS, u, tWrapped - dtMacro, lightPrev, mask);
    lightAtInto(spec, wrappedAbsS, u, tWrapped + dtMacro, lightNext, mask);
    const macroDelta = clamp01(lightNext.sunVisible) - clamp01(lightPrev.sunVisible);
    if (Math.abs(macroDelta) <= 0.15) return out;
    rate = macroDelta;
  }

  if (penumbra <= TERMINATOR_PENUMBRA_EPS || Math.abs(rate) <= TERMINATOR_RATE_EPS) {
    return out;
  }

  const scaleH = EARTH_SCALE_HEIGHT_M / Math.max(0.1, safeGravityG(spec));
  const ceilingM = Math.min(
    topM,
    clamp(scaleH * tuning.ceilingScaleH, tuning.minCeilingM, tuning.maxCeilingM),
  );
  if (heightM >= ceilingM) return out;

  const topTaper = 1 - smoothstep(ceilingM * 0.7, ceilingM, heightM);
  if (!(topTaper > 0)) return out;

  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
  const rawWetness =
    opts?.wetness !== undefined && Number.isFinite(opts.wetness)
      ? clamp01(opts.wetness)
      : DEFAULT_WETNESS;
  const rawTempC =
    opts?.tempC !== undefined && Number.isFinite(opts.tempC) ? opts.tempC : DEFAULT_TEMP_C;

  // Condensation potential favours cool-to-temperate damp air; freezing dry or hot arid air suppresses mist/dew.
  const coldFactor = 0.25 + 0.75 * smoothstep(-8, 4, rawTempC);
  const heatFactor = 1 - 0.55 * smoothstep(22, 42, rawTempC);
  const moisture = clamp01(rawWetness * coldFactor * heatFactor);

  const rhoFactor = Math.min(1.5, out.airDensity);
  const baseStrength = penumbra * rhoFactor * topTaper * schemeScale;
  if (!(baseStrength > 0)) return out;

  const isDawn = rate > 0;
  out.phase = isDawn ? 'dawn' : 'dusk';
  out.penumbra = penumbra;
  out.moisture = moisture;

  // Ground-hugging mist blanket and specular dew glint (strong on warming dawn edge, muted on dusk edge).
  const mistPhaseWeight = isDawn ? 1.0 : tuning.duskMistRatio;
  const dewPhaseWeight = isDawn ? 1.0 : tuning.duskDewRatio;
  const mistHeightM =
    (tuning.baseMistHeightM + tuning.moistureMistHeightM * moisture) *
    (0.35 + 0.65 * penumbra) *
    schemeScale;
  const mistAltFactor =
    mistHeightM > 0 ? 1 - smoothstep(mistHeightM * 0.5, mistHeightM * 1.8, safeAgl) : 0;
  const dewAltFactor =
    tuning.dewMaxAglM > 0 ? 1 - smoothstep(tuning.dewMaxAglM * 0.2, tuning.dewMaxAglM, safeAgl) : 0;

  out.mistHeightM = mistHeightM;
  out.mistDensity = clamp01(
    tuning.maxDawnMistDensity * mistPhaseWeight * baseStrength * mistAltFactor * moisture,
  );
  out.dewGlint = clamp01(
    tuning.maxDawnDewGlint * dewPhaseWeight * baseStrength * dewAltFactor * moisture,
  );

  // Deterministic spatio-temporal gust wave (in [0.85, 1.15]) ensuring dusk gusts strictly exceed dawn gusts.
  const seedPhase = (seedToU32(spec.seed) >>> 8) / 16_777_216;
  const waveA = smoothWave(seedPhase + wrappedAbsS / 900 + tWrapped / 47);
  const waveB = smoothWave(seedPhase * 1.61803398875 + u / 1_400 - tWrapped / 29);
  const gustPulse = 1.0 + 0.1 * waveA + 0.05 * waveB;

  const alongMag =
    (isDawn ? tuning.dawnMaxGustMps : tuning.duskMaxGustMps) * baseStrength * gustPulse;
  out.gustS = isDawn ? alongMag : -alongMag;

  // Rim-wall katabatic drainage flows inward toward the ring centreline (`u = 0`).
  const halfW = spec.widthM * 0.5;
  const uNorm = clamp(u / halfW, -1, 1);
  const rimWeight = smoothstep(tuning.rimSlopeStartNorm, 1.0, Math.abs(uNorm));
  const rimMag =
    tuning.rimDownslopeMaxMps * rimWeight * baseStrength * (isDawn ? 0.45 : 1.0) * gustPulse;
  out.gustU = u > 0 ? -rimMag : u < 0 ? rimMag : 0;

  out.gustMps = Math.sqrt(out.gustS * out.gustS + out.gustU * out.gustU);
  out.audioGustLevel = clamp01(out.gustMps / Math.max(1e-3, tuning.audioGustReferenceMps));

  return out;
}
