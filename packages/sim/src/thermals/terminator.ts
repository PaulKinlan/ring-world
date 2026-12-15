// Terminator penumbra thermal evaluation & RingSpec scalar invariant cache for `packages/sim/src/thermals`.
import { floorMod, type RingSpec } from '@arcward/core';
import {
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
  lightAtInto,
} from '@arcward/light';
import { airDensityAt, craftAirThicknessM, ringOmegaRadS, safeGravityG } from '../craft/physics.ts';
import { EARTH_SCALE_HEIGHT_M } from '../craft/tuning.ts';
import { smoothstep } from './pool.ts';
import { DEFAULT_THERMAL_TUNING } from './tuning.ts';
import type { ThermalSample, ThermalTuning } from './types.ts';

const lightNow = createLightSample();
const lightPrev = createLightSample();
const lightNext = createLightSample();

const TERMINATOR_PENUMBRA_EPS = 1e-4;
const TERMINATOR_RATE_EPS = 1e-4;
const DEFAULT_OPTION_B_PAIR_COUNT = 3;
export const MAX_THERMAL_OPTION_B_PAIRS = 12;

function isOneillBandedGenerator(generator: unknown): boolean {
  return typeof generator === 'string' && generator.trim().toLowerCase() === 'oneill-banded-v1';
}

export function resolveThermalOptionBBandPairs(
  spec: Pick<RingSpec, 'ends' | 'bands' | 'generator'> | null | undefined,
): number {
  if (spec?.ends !== 'caps') return 0;
  if (spec.bands === undefined || spec.bands === null) {
    return isOneillBandedGenerator(spec.generator) ? DEFAULT_OPTION_B_PAIR_COUNT : 0;
  }
  if (typeof spec.bands !== 'number' || !Number.isFinite(spec.bands)) {
    return isOneillBandedGenerator(spec.generator) ? DEFAULT_OPTION_B_PAIR_COUNT : 0;
  }
  const raw = Math.floor(spec.bands);
  if (raw < 2) return 0;
  return Math.min(MAX_THERMAL_OPTION_B_PAIRS, raw % 2 === 0 ? Math.floor(raw / 2) : raw);
}

export function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.min(Math.max(v, lo), hi);
}

export function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

export function finiteOr(v: number, fallback: number): number {
  return Number.isFinite(v) ? v : fallback;
}

export function isValidRingGeom(spec: RingSpec | null | undefined): boolean {
  return (
    spec != null &&
    typeof spec === 'object' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > 0 &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0
  );
}

function hasValidLightConfig(light: RingSpec['light'] | undefined): boolean {
  if (!light) return false;
  if (light.kind === 'squares') return light.plates != null;
  if (light.kind === 'orbital') return light.orbit != null;
  if (light.kind === 'artificial') return light.artificial != null;
  return false;
}

function lightPeriodS(spec: RingSpec): number {
  if (spec.light?.kind === 'squares' && spec.light.plates) {
    const p = spec.light.plates.periodS;
    if (Number.isFinite(p) && p > 0) return p;
  }
  try {
    const dayS = dayLengthS(spec);
    return Number.isFinite(dayS) && dayS > 0 ? dayS : 0;
  } catch {
    return 0;
  }
}

export interface ThermalSpecFieldCache {
  spec: RingSpec | null;
  circumferenceM: number;
  radiusM: number;
  widthM: number;
  gravityG: number;
  atmosphereRef: RingSpec['atmosphere'];
  lightRef: RingSpec['light'];
  ends: RingSpec['ends'];
  bands: RingSpec['bands'];
  generator: RingSpec['generator'];
  validGeom: boolean;
  validLight: boolean;
  gravG: number;
  omega: number;
  topM: number;
  scaleH: number;
  optBPairs: number;
  duskS: number;
  validDusk: boolean;
  periodS: number;
}

const cachedSpecField: ThermalSpecFieldCache = {
  spec: null,
  circumferenceM: Number.NaN,
  radiusM: Number.NaN,
  widthM: Number.NaN,
  gravityG: Number.NaN,
  atmosphereRef: undefined as unknown as RingSpec['atmosphere'],
  lightRef: undefined as unknown as RingSpec['light'],
  ends: undefined as unknown as RingSpec['ends'],
  bands: undefined as unknown as RingSpec['bands'],
  generator: undefined as unknown as RingSpec['generator'],
  validGeom: false,
  validLight: false,
  gravG: 1,
  omega: 0,
  topM: 0,
  scaleH: EARTH_SCALE_HEIGHT_M,
  optBPairs: 0,
  duskS: Number.NaN,
  validDusk: false,
  periodS: 0,
};

export function syncSpecFieldCache(
  spec: RingSpec | null | undefined,
): ThermalSpecFieldCache | null {
  if (!spec || typeof spec !== 'object') return null;
  if (
    cachedSpecField.spec === spec &&
    cachedSpecField.circumferenceM === spec.circumferenceM &&
    cachedSpecField.radiusM === spec.radiusM &&
    cachedSpecField.widthM === spec.widthM &&
    cachedSpecField.gravityG === spec.gravityG &&
    cachedSpecField.atmosphereRef === spec.atmosphere &&
    cachedSpecField.lightRef === spec.light &&
    cachedSpecField.ends === spec.ends &&
    cachedSpecField.bands === spec.bands &&
    cachedSpecField.generator === spec.generator
  ) {
    return cachedSpecField;
  }
  const validGeom = isValidRingGeom(spec);
  cachedSpecField.spec = spec;
  cachedSpecField.circumferenceM = spec.circumferenceM;
  cachedSpecField.radiusM = spec.radiusM;
  cachedSpecField.widthM = spec.widthM;
  cachedSpecField.gravityG = spec.gravityG;
  cachedSpecField.atmosphereRef = spec.atmosphere;
  cachedSpecField.lightRef = spec.light;
  cachedSpecField.ends = spec.ends;
  cachedSpecField.bands = spec.bands;
  cachedSpecField.generator = spec.generator;
  cachedSpecField.validGeom = validGeom;
  if (validGeom) {
    const g = safeGravityG(spec);
    cachedSpecField.gravG = g;
    cachedSpecField.omega = ringOmegaRadS(spec);
    cachedSpecField.topM = craftAirThicknessM(spec);
    cachedSpecField.scaleH = EARTH_SCALE_HEIGHT_M / Math.max(0.1, g);
    cachedSpecField.optBPairs = resolveThermalOptionBBandPairs(spec);
    const validLight = Boolean(
      spec.light && typeof spec.light === 'object' && hasValidLightConfig(spec.light),
    );
    cachedSpecField.validLight = validLight;
    if (validLight) {
      try {
        const d = duskDurationS(spec);
        cachedSpecField.duskS = d;
        cachedSpecField.validDusk = Number.isFinite(d) && d > 0;
      } catch {
        cachedSpecField.duskS = Number.NaN;
        cachedSpecField.validDusk = false;
      }
      cachedSpecField.periodS = lightPeriodS(spec);
    } else {
      cachedSpecField.duskS = Number.NaN;
      cachedSpecField.validDusk = false;
      cachedSpecField.periodS = 0;
    }
  } else {
    cachedSpecField.gravG = 1;
    cachedSpecField.omega = 0;
    cachedSpecField.topM = 0;
    cachedSpecField.scaleH = EARTH_SCALE_HEIGHT_M;
    cachedSpecField.optBPairs = 0;
    cachedSpecField.validLight = false;
    cachedSpecField.duskS = Number.NaN;
    cachedSpecField.validDusk = false;
    cachedSpecField.periodS = 0;
  }
  return cachedSpecField;
}

/** Allocates a fresh mutable `ThermalSample` scratch struct for allocation-free sampling. */
export function createThermalSample(): ThermalSample {
  return {
    liftMps: 0,
    surgeS: 0,
    surgeU: 0,
    terminatorLiftMps: 0,
    spireLiftMps: 0,
    cascadeLiftMps: 0,
    dominantSource: 'none',
    intensity: 0,
    terminatorPhase: 'none',
    airDensity: 0,
    effectiveG: 1,
  };
}

export function evaluateTerminatorThermalCore(
  spec: RingSpec,
  sc: ThermalSpecFieldCache,
  absS: number,
  u: number,
  safeH: number,
  aglM: number,
  timeS: number,
  rho: number,
  repairedMask: number,
  target: ThermalSample,
  cfg: Readonly<ThermalTuning>,
): ThermalSample {
  const topM = sc.topM;
  if (
    !(rho > 0) ||
    !(topM > 0) ||
    safeH >= topM ||
    !sc.validLight ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(timeS)
  ) {
    return target;
  }

  const mask = Number.isFinite(repairedMask) ? repairedMask >>> 0 : 0;
  let schemeScale = 1.0;
  let isDegradedArtificial = false;
  if (spec.light.kind === 'artificial' && spec.light.artificial) {
    const rawCond = spec.light.artificial.condition;
    const cond = typeof rawCond === 'number' && Number.isFinite(rawCond) ? clamp01(rawCond) : 0;
    schemeScale = mask !== 0 ? Math.max(cond, 1.0) : cond;
    if (schemeScale <= 0) return target;
    isDegradedArtificial = cond < 0.999;
  }

  let rawDuskS = sc.duskS;
  let validDusk = sc.validDusk;
  if (!validDusk && sc.validLight && spec.light.kind === 'artificial') {
    try {
      rawDuskS = duskDurationS(spec);
      validDusk = Number.isFinite(rawDuskS) && rawDuskS > 0;
    } catch {
      return target;
    }
  }
  const dtProbe = validDusk ? clamp(rawDuskS * 0.05, 1, 60) : 5;
  const safeDuskS = validDusk ? rawDuskS : 100;

  const periodS = sc.periodS;
  const tWrapped = periodS > 0 ? floorMod(timeS, periodS) : timeS;
  const wrappedAbsS =
    absS >= 0 && absS < spec.circumferenceM ? absS : floorMod(absS, spec.circumferenceM);

  const ceilingScale = finiteOr(
    cfg.terminatorCeilingScaleH,
    DEFAULT_THERMAL_TUNING.terminatorCeilingScaleH,
  );
  const minCeiling = finiteOr(
    cfg.terminatorMinCeilingM,
    DEFAULT_THERMAL_TUNING.terminatorMinCeilingM,
  );
  const maxCeiling = Math.max(
    minCeiling,
    finiteOr(cfg.terminatorMaxCeilingM, DEFAULT_THERMAL_TUNING.terminatorMaxCeilingM),
  );
  const ceilingM = Math.min(topM, clamp(sc.scaleH * ceilingScale, minCeiling, maxCeiling));
  if (safeH >= ceilingM) return target;

  const safeAgl = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
  const lowRamp = 0.35 + 0.65 * smoothstep(0, 60, safeAgl);
  const topTaper = 1 - smoothstep(ceilingM * 0.75, ceilingM, safeH);
  const altFactor = lowRamp * topTaper;
  if (!(altFactor > 0)) return target;

  if (spec.light.kind === 'artificial' && spec.light.artificial) {
    let frac = Number.NaN;
    try {
      frac = dayFractionAt(spec, wrappedAbsS, tWrapped);
    } catch {
      return target;
    }
    const inDawnOrDusk = (frac > 0.15 && frac < 0.4) || (frac > 0.6 && frac < 0.85);
    if (!inDawnOrDusk) return target;
  }

  try {
    lightAtInto(spec, wrappedAbsS, u, tWrapped, lightNow, mask);
  } catch {
    return target;
  }

  const sunNow = clamp01(lightNow.sunVisible);
  const penumbra = 4 * sunNow * (1 - sunNow);
  if (penumbra <= TERMINATOR_PENUMBRA_EPS) {
    return target;
  }

  try {
    lightAtInto(spec, wrappedAbsS, u, tWrapped - dtProbe, lightPrev, mask);
    lightAtInto(spec, wrappedAbsS, u, tWrapped + dtProbe, lightNext, mask);
  } catch {
    return target;
  }

  const sunPrev = clamp01(lightPrev.sunVisible);
  const sunNext = clamp01(lightNext.sunVisible);
  const dsunDt = (sunNext - sunPrev) / (2 * dtProbe);
  let rate = dsunDt * safeDuskS;

  if (isDegradedArtificial) {
    const dtMacro = periodS > 0 ? Math.min(safeDuskS * 0.45, periodS * 0.2) : safeDuskS * 0.45;
    try {
      lightAtInto(spec, wrappedAbsS, u, tWrapped - dtMacro, lightPrev, mask);
      lightAtInto(spec, wrappedAbsS, u, tWrapped + dtMacro, lightNext, mask);
    } catch {
      return target;
    }
    const macroDelta = clamp01(lightNext.sunVisible) - clamp01(lightPrev.sunVisible);
    if (Math.abs(macroDelta) <= 0.15) return target;
    rate = macroDelta;
  }

  if (Math.abs(rate) <= TERMINATOR_RATE_EPS) {
    return target;
  }

  const rhoFactor = Math.min(1.5, rho);
  const strength = penumbra * rhoFactor * altFactor * schemeScale;
  if (!(strength > 0)) return target;

  if (rate > 0) {
    target.terminatorPhase = 'dawn';
    const dawnMax = finiteOr(
      cfg.terminatorMaxDawnLiftMps,
      DEFAULT_THERMAL_TUNING.terminatorMaxDawnLiftMps,
    );
    const maxSurge = finiteOr(
      cfg.terminatorMaxSurgeMps,
      DEFAULT_THERMAL_TUNING.terminatorMaxSurgeMps,
    );
    const lift = dawnMax * strength;
    const surge = Math.min(maxSurge, maxSurge * strength);
    target.terminatorLiftMps = Number.isFinite(lift) ? lift : 0;
    target.surgeS = Number.isFinite(surge) ? surge : 0;
    target.surgeU = 0;
  } else {
    target.terminatorPhase = 'dusk';
    const duskMax = finiteOr(
      cfg.terminatorMaxDuskSinkMps,
      DEFAULT_THERMAL_TUNING.terminatorMaxDuskSinkMps,
    );
    const sink = duskMax * strength;
    target.terminatorLiftMps = Number.isFinite(sink) ? sink : 0;
    target.surgeS = 0;
    target.surgeU = 0;
  }
  return target;
}

/**
 * Evaluates the dawn/dusk terminator thermal updraft/sink and spinward surge at `(absS, u, heightM, timeS)`
 * directly into `out` without heap allocation.
 */
export function evaluateTerminatorThermal(
  spec: RingSpec,
  absS: number,
  u: number,
  heightM: number,
  aglM: number,
  timeS: number,
  repairedMask = 0,
  out: ThermalSample = createThermalSample(),
  tuning: Readonly<ThermalTuning> = DEFAULT_THERMAL_TUNING,
): ThermalSample {
  const target = out ?? createThermalSample();
  const cfg = tuning ?? DEFAULT_THERMAL_TUNING;
  target.terminatorLiftMps = 0;
  target.surgeS = 0;
  target.surgeU = 0;
  target.terminatorPhase = 'none';

  const sc = syncSpecFieldCache(spec);
  if (!sc?.validGeom || !spec.light || typeof spec.light !== 'object') {
    target.airDensity = 0;
    return target;
  }

  const safeH = Number.isFinite(heightM) ? heightM : 0;
  const rho = airDensityAt(spec, safeH);
  target.airDensity = rho;
  return evaluateTerminatorThermalCore(
    spec,
    sc,
    absS,
    u,
    safeH,
    aglM,
    timeS,
    rho,
    repairedMask,
    target,
    cfg,
  );
}
