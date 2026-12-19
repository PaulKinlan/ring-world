// Deterministic per-ring survival profile (`survivalProfileOf`) and zero-allocation per-sector
// danger evaluator (`sectorDangerAt`) (design 75 section 5, decision 2026-12-13-survival-mode-design).
// Pure arithmetic + @arcward/detmath + @arcward/rng only (no banned Math.*, no ringClass switch).
import { type Condition, floorMod, type RingSpec } from '@arcward/core';
import { clamp, dexp, dlog } from '@arcward/detmath';
import { sectorCounts } from '@arcward/ringspec';
import { deriveSeed, hash2, Pcg32, seed32, toUnit } from '@arcward/rng';
import {
  BASE_RAIN_MM,
  BASE_SEA_LEVEL_TEMP_C,
  climateInto,
  createClimateSample,
  type RingClimate,
  ringClimate,
} from '../climate/climate.ts';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { ringFaults } from '../faults/faults.ts';
import { needsWorldGeneratorLoad } from '../generators/lazy.ts';
import { generateRingHistory } from '../lore/history.ts';
import { DRY_RAIN_MM } from '../water/network/province.ts';
import type { DangerCause, DangerRating, SectorDanger, SurvivalProfile } from './types.ts';

interface ConditionBase {
  readonly waterRate: number;
  readonly foodRate: number;
  readonly coldNightDropC: number;
  readonly heatBiasC: number;
  readonly airlessSectorShare: number;
  readonly salvageRichness: number;
  readonly lifeRichness: number;
}

const CONDITION_BASES: Readonly<Record<Condition, ConditionBase>> = {
  pristine: {
    waterRate: 0.75,
    foodRate: 0.8,
    coldNightDropC: 6,
    heatBiasC: 0,
    airlessSectorShare: 0,
    salvageRichness: 0.55,
    lifeRichness: 1.3,
  },
  weathered: {
    waterRate: 1.0,
    foodRate: 1.0,
    coldNightDropC: 12,
    heatBiasC: 0,
    airlessSectorShare: 0.02,
    salvageRichness: 1.0,
    lifeRichness: 1.0,
  },
  failing: {
    waterRate: 1.2,
    foodRate: 1.15,
    coldNightDropC: 19,
    heatBiasC: -3,
    airlessSectorShare: 0.12,
    salvageRichness: 1.45,
    lifeRichness: 0.85,
  },
  wrecked: {
    waterRate: 1.45,
    foodRate: 1.35,
    coldNightDropC: 28,
    heatBiasC: -7,
    airlessSectorShare: 0.38,
    salvageRichness: 1.75,
    lifeRichness: 0.55,
  },
};

const REFERENCE_DAY_S = 86_400;
const SHORT_DAY_S = 14_400;
const SCALE_HEIGHT_1G_M = 8_500;
const SAFE_AIR_DENSITY = 0.76;

interface PreparedSurvivalState {
  readonly pendingTerrain: boolean;
  readonly spec: RingSpec;
  readonly ctx: RingContext;
  readonly climate: RingClimate;
  readonly profile: SurvivalProfile;
  readonly condition: Condition;
  readonly circumferenceM: number;
  readonly invCircumferenceM: number;
  readonly invHalfWidthM: number;
  readonly sectorCount: number;
  readonly seed32: number;
  readonly airDensity: number;
  readonly invScaleHeightM: number;
  readonly lightDeadPenalty: number;
  readonly darkSpanStart: Float64Array;
  readonly darkSpanLen: Float64Array;
  readonly darkSpanCount: number;
  readonly breachS: Float64Array;
  readonly breachU: Float64Array;
  readonly breachRadS: Float64Array;
  readonly breachRadU: Float64Array;
  readonly breachCount: number;
}

const stateCache = new WeakMap<RingSpec, PreparedSurvivalState>();
const scratchClimate = createClimateSample();

function sanitizeCondition(raw: Condition | undefined): Condition {
  switch (raw) {
    case 'pristine':
    case 'weathered':
    case 'failing':
    case 'wrecked':
      return raw;
    default:
      return 'weathered';
  }
}

function round4(v: number): number {
  return Math.round(v * 10_000) / 10_000;
}

function effectiveDayLengthS(spec: RingSpec): number {
  const light = spec.light;
  if (!light || typeof light !== 'object') return REFERENCE_DAY_S;
  switch (light.kind) {
    case 'orbital':
      return Number.isFinite(light.orbit?.dayLengthS) && light.orbit.dayLengthS > 0
        ? light.orbit.dayLengthS
        : REFERENCE_DAY_S;
    case 'squares': {
      const periodS =
        Number.isFinite(light.plates?.periodS) && light.plates.periodS > 0
          ? light.plates.periodS
          : REFERENCE_DAY_S;
      const count =
        Number.isFinite(light.plates?.count) && light.plates.count >= 1 ? light.plates.count : 1;
      return periodS / count;
    }
    case 'artificial':
      return Number.isFinite(light.artificial?.dayLengthS) && light.artificial.dayLengthS > 0
        ? light.artificial.dayLengthS
        : REFERENCE_DAY_S;
    default:
      return REFERENCE_DAY_S;
  }
}

function artificialLightCondition(spec: RingSpec): number {
  if (spec.light?.kind !== 'artificial') return 1;
  const raw = spec.light.artificial?.condition;
  return typeof raw === 'number' && Number.isFinite(raw) ? clamp(raw, 0, 1) : 1;
}

function computeProfile(
  spec: RingSpec,
  condition: Condition,
  climate: RingClimate,
): SurvivalProfile {
  const base = CONDITION_BASES[condition];

  // Scan the ring climate grid once per cached RingSpec (O(ns * nu) <= 25,600 cells).
  const rainArr = climate.rain;
  const cellCount = rainArr.length;
  let dryCells = 0;
  let rainSum = 0;
  for (let i = 0; i < cellCount; i++) {
    const rainMm = (rainArr[i] as number) * BASE_RAIN_MM;
    rainSum += rainMm;
    if (rainMm < DRY_RAIN_MM) dryCells++;
  }
  const meanRainMm = cellCount > 0 ? rainSum / cellCount : BASE_RAIN_MM;
  const dryShare = cellCount > 0 ? dryCells / cellCount : 0;

  // Climate rain below the DRY threshold (350 mm/yr) raises water demand without inverting condition order.
  const dryDeficit = meanRainMm < DRY_RAIN_MM ? (DRY_RAIN_MM - meanRainMm) / DRY_RAIN_MM : 0;
  const climateWaterFactor = 1 + clamp(dryShare * 0.14 + dryDeficit * 0.14, 0, 0.25);

  // Physical class & light-scheme terms (long great-ring nights vs frequent small-ring nights; zero ringClass switch).
  const dayLengthS = effectiveDayLengthS(spec);
  let nightDropDeltaC = 0;
  let foodNightFactor = 1;
  if (dayLengthS > REFERENCE_DAY_S) {
    // Long nights (great rings, > 24h day): deeper nocturnal cooling and longer travel windows between dawns.
    nightDropDeltaC += clamp(dlog(dayLengthS / REFERENCE_DAY_S) * 2.2, 0, 5.5);
    foodNightFactor += clamp(dlog(dayLengthS / REFERENCE_DAY_S) * 0.025, 0, 0.06);
  } else if (dayLengthS < SHORT_DAY_S) {
    // Frequent small-ring / bishop nights: brisk cycling of cold snaps.
    nightDropDeltaC += clamp(dlog(SHORT_DAY_S / dayLengthS) * 0.9, 0, 2.2);
  }

  // Thin atmosphere weakens greenhouse buffering and increases baseline airless exposure.
  const rawDensity = spec.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity) ? clamp(rawDensity, 0, 2) : 1;
  const airDropPenalty = clamp((1 - airDensity) * 3.5, -1.5, 4);
  const airlessPenalty = condition === 'pristine' ? 0 : clamp((0.85 - airDensity) * 0.22, 0, 0.25);

  // Failing built light lowers mean heat bias and increases cold exposure.
  const lightCond = artificialLightCondition(spec);
  const deadLightCooling = (1 - lightCond) * 7;

  // Ocean / moisture availability slightly aids native life richness on dry vs lush rings.
  const lifeClimateFactor = clamp(1 - dryShare * 0.16, 0.72, 1.1);

  const waterRate = round4(base.waterRate * climateWaterFactor);
  const foodRate = round4(base.foodRate * foodNightFactor);
  const coldNightDropC = round4(
    Math.max(2, base.coldNightDropC + nightDropDeltaC + airDropPenalty + deadLightCooling * 0.5),
  );
  const heatBiasC = round4(
    base.heatBiasC + (climate.seaLevelTempC - BASE_SEA_LEVEL_TEMP_C) * 0.45 - deadLightCooling,
  );
  const airlessSectorShare = round4(clamp(base.airlessSectorShare + airlessPenalty, 0, 0.95));
  const salvageRichness = round4(base.salvageRichness);
  const lifeRichness = round4(base.lifeRichness * lifeClimateFactor);

  return Object.freeze({
    waterRate,
    foodRate,
    coldNightDropC,
    heatBiasC,
    airlessSectorShare,
    salvageRichness,
    lifeRichness,
  });
}

function buildPreparedState(spec: RingSpec): PreparedSurvivalState {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('survivalProfile: spec must be a RingSpec object');
  }
  const ctx = ringContext(spec);
  const climate = ringClimate(ctx);
  const condition = sanitizeCondition(spec.condition);
  const profile = computeProfile(spec, condition, climate);

  const faults = ringFaults(ctx);
  const history = generateRingHistory(spec);
  const hasBreachHistory = history.events.some((e) => e.kind === 'breach');

  // Extract dark stalled-plate / dead-light spans into flat TypedArrays for allocation-free queries.
  const darkStarts: number[] = [];
  const darkLens: number[] = [];
  const breachSs: number[] = [];
  const breachUs: number[] = [];
  const breachRadSs: number[] = [];
  const breachRadUs: number[] = [];

  const circ = spec.circumferenceM;
  const invCirc = 1 / circ;
  const invHalfW = ctx.invHalfWidthM;
  const halfW = spec.widthM * 0.5;

  for (let i = 0; i < faults.length; i++) {
    const f = faults[i];
    if (!f) continue;
    if (
      (f.kind === 'shadow-plate' && f.span.plateState === 'permanent-night') ||
      f.kind === 'light-segment'
    ) {
      darkStarts.push(floorMod(f.span.startNorm, 1));
      darkLens.push(clamp(f.span.lengthNorm, 0.01, 0.5));
    } else if (f.kind === 'transit-line' && (condition === 'failing' || condition === 'wrecked')) {
      const site = f.site;
      const absS = site.pos.ts0 * 64 + site.pos.s;
      breachSs.push(floorMod(absS * invCirc, 1));
      breachUs.push(clamp(site.pos.u / halfW, -1, 1));
      breachRadSs.push(clamp(Math.max(f.span.lengthNorm * 0.25, 4_000 * invCirc), 0.002, 0.08));
      breachRadUs.push(0.28);
    }
  }

  // Add explicit breach zones on failing rings with breach lore or wrecked rings so breach causes appear cleanly.
  if (condition === 'wrecked' || (condition === 'failing' && hasBreachHistory)) {
    const rng = new Pcg32(deriveSeed(spec.seed, 'worldgen', 'survival-breaches'));
    const extraBreaches = condition === 'wrecked' ? 3 : 1;
    for (let i = 0; i < extraBreaches; i++) {
      breachSs.push(rng.nextFloat());
      breachUs.push((rng.nextFloat() * 2 - 1) * 0.72);
      breachRadSs.push(clamp(8_000 * invCirc, 0.006, 0.06));
      breachRadUs.push(0.24);
    }
  }

  const counts = sectorCounts(spec);
  const along = Number.isFinite(counts.along) && counts.along > 0 ? counts.along : 64;
  const sectorCount = Math.max(16, Math.min(65_536, along));
  const rawDensity = spec.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity) ? clamp(rawDensity, 0, 2) : 1;
  const rawG = spec.gravityG;
  const gravityG = typeof rawG === 'number' && Number.isFinite(rawG) ? clamp(rawG, 0.2, 2.5) : 1;
  const invScaleHeightM = gravityG / SCALE_HEIGHT_1G_M;
  const lightDeadPenalty = (1 - artificialLightCondition(spec)) * 2.2;

  return {
    spec,
    pendingTerrain: needsWorldGeneratorLoad(spec),
    ctx,
    climate,
    profile,
    condition,
    circumferenceM: circ,
    invCircumferenceM: invCirc,
    invHalfWidthM: invHalfW,
    sectorCount,
    seed32: seed32(deriveSeed(spec.seed, 'worldgen', 'survival-sector')),
    airDensity,
    invScaleHeightM,
    lightDeadPenalty,
    darkSpanStart: new Float64Array(darkStarts),
    darkSpanLen: new Float64Array(darkLens),
    darkSpanCount: darkStarts.length,
    breachS: new Float64Array(breachSs),
    breachU: new Float64Array(breachUs),
    breachRadS: new Float64Array(breachRadSs),
    breachRadU: new Float64Array(breachRadUs),
    breachCount: breachSs.length,
  };
}

function getPreparedState(spec: RingSpec): PreparedSurvivalState {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    throw new RangeError('survivalProfile: spec must be a RingSpec object');
  }
  let state = stateCache.get(spec);
  // Keep cold samples cheap, but rebuild fault-derived dark and breach zones once ready.
  if (state === undefined || (state.pendingTerrain && !needsWorldGeneratorLoad(spec))) {
    state = buildPreparedState(spec);
    stateCache.set(spec, state);
  }
  return state;
}

/** Allocates a reusable `SectorDanger` output object for `sectorDangerAt`. */
export function createSectorDanger(): SectorDanger {
  return { rating: 0, cause: 'none' };
}

/**
 * Generates the deterministic ring-wide survival profile for `spec` from its condition,
 * physical light/class scales, atmosphere, and climate grid (design 75 section 5).
 */
export function survivalProfileOf(spec: RingSpec): SurvivalProfile {
  return getPreparedState(spec).profile;
}

function sampleCoarseHeightM(climate: RingClimate, sNorm: number, uNorm: number): number {
  const ns = climate.ns;
  const nu = climate.nu;
  const sx = sNorm * ns;
  const i0 = Math.floor(sx) % ns;
  const i1 = i0 + 1 < ns ? i0 + 1 : 0;
  const fx = sx - Math.floor(sx);
  const uy = (uNorm + 1) * 0.5 * (nu - 1);
  const j0 = clamp(Math.floor(uy), 0, nu - 1);
  const j1 = j0 + 1 < nu ? j0 + 1 : j0;
  const fy = uy - j0;
  const h = climate.heightM;
  const r0 = (h[j0 * ns + i0] as number) * (1 - fx) + (h[j0 * ns + i1] as number) * fx;
  const r1 = (h[j1 * ns + i0] as number) * (1 - fx) + (h[j1 * ns + i1] as number) * fx;
  return r0 * (1 - fy) + r1 * fy;
}

function wrappedDeltaS(a: number, b: number): number {
  let d = a - b;
  if (d < 0) d = -d;
  if (d > 0.5) d = 1 - d;
  return d;
}

/**
 * Evaluates sector-level danger rating (`0..3`) and dominant cause at ring coordinates
 * `(s, u)` in metres, writing into `out` with zero allocations (design 75 section 5).
 */
export function sectorDangerAt(
  spec: RingSpec,
  s: number,
  u: number,
  out: SectorDanger,
): SectorDanger {
  if (!out || typeof out !== 'object' || Array.isArray(out)) {
    throw new RangeError('sectorDangerAt: out SectorDanger object is required');
  }
  if (!Number.isFinite(s) || !Number.isFinite(u)) {
    throw new RangeError(`sectorDangerAt: coordinates (${s}, ${u}) must be finite`);
  }

  const state = getPreparedState(spec);
  const sNorm = floorMod(s, state.circumferenceM) * state.invCircumferenceM;
  const uNorm = clamp(u * state.invHalfWidthM, -1, 1);

  // 1. Climate and coarse altitude at (sNorm, uNorm) — allocation-free via climateInto.
  climateInto(state.ctx, sNorm, uNorm, scratchClimate);
  const coarseH = sampleCoarseHeightM(state.climate, sNorm, uNorm);
  const effectiveAltM = Math.max(0, coarseH);

  // 2. Stalled shadow plate / dead light strips (`dark`).
  let darkScore = state.lightDeadPenalty;
  for (let i = 0; i < state.darkSpanCount; i++) {
    const start = state.darkSpanStart[i] as number;
    const len = state.darkSpanLen[i] as number;
    const d = floorMod(sNorm - start, 1);
    if (d <= len) {
      darkScore = Math.max(darkScore, state.condition === 'wrecked' ? 2.7 : 2.05);
      break;
    }
  }

  // 3. Breach corridors (`breach`).
  let breachScore = 0;
  for (let i = 0; i < state.breachCount; i++) {
    const ds = wrappedDeltaS(sNorm, state.breachS[i] as number) / (state.breachRadS[i] as number);
    const du = (uNorm - (state.breachU[i] as number)) / (state.breachRadU[i] as number);
    const distSq = ds * ds + du * du;
    if (distSq <= 1) {
      breachScore = 2.9;
      break;
    }
    if (distSq <= 2.5 && breachScore < 1.95) {
      breachScore = 1.95;
    }
  }

  // 4. Thin air / airless sectors (`thin-air`) from barometric altitude lapse + airless sectors.
  const sectorIdx = Math.floor(sNorm * state.sectorCount) % state.sectorCount;
  const sectorAirUnit = toUnit(hash2(state.seed32, sectorIdx, 0));
  const isAirlessSector = sectorAirUnit < state.profile.airlessSectorShare;
  const localAirDensity = state.airDensity * dexp(-effectiveAltM * state.invScaleHeightM);
  let thinAirScore = 0;
  if (isAirlessSector) {
    thinAirScore = state.condition === 'wrecked' ? 2.85 : 2.35;
  } else if (localAirDensity < SAFE_AIR_DENSITY) {
    thinAirScore = clamp(
      0.95 + ((SAFE_AIR_DENSITY - localAirDensity) / (SAFE_AIR_DENSITY - 0.3)) * 1.95,
      0,
      2.95,
    );
  }

  // 5. Dry country (`dry`, rainfall below DRY_RAIN_MM = 350 mm/yr).
  let dryScore = 0;
  const rainMm = scratchClimate.rainMm;
  if (rainMm < DRY_RAIN_MM) {
    const deficit = (DRY_RAIN_MM - rainMm) / DRY_RAIN_MM;
    dryScore = clamp((0.95 + deficit * 1.25) * (0.85 + 0.15 * state.profile.waterRate), 0, 2.35);
  }

  // 6. Cold exposure (`cold`, combining ambient temperature, night drop, and stalled dark strips).
  let coldScore = 0;
  const minNightTempC =
    scratchClimate.tempC +
    state.profile.heatBiasC * 0.25 -
    state.profile.coldNightDropC * 0.55 -
    (darkScore >= 1.5 ? 7 : 0);
  if (minNightTempC < 0) {
    coldScore = clamp(-minNightTempC / 11 + 0.75, 0, 3.0);
  }

  // Pick dominant danger cause and discrete rating 0..3.
  let bestScore = dryScore;
  let bestCause: DangerCause = dryScore > 0 ? 'dry' : 'none';

  if (coldScore > bestScore) {
    bestScore = coldScore;
    bestCause = 'cold';
  }
  if (thinAirScore > bestScore) {
    bestScore = thinAirScore;
    bestCause = 'thin-air';
  }
  if (darkScore > bestScore) {
    bestScore = darkScore;
    bestCause = 'dark';
  }
  if (breachScore > bestScore) {
    bestScore = breachScore;
    bestCause = 'breach';
  }

  let rating: DangerRating;
  if (bestScore < 0.9) {
    rating = 0;
    bestCause = 'none';
  } else if (bestScore < 1.8) {
    rating = 1;
  } else if (bestScore < 2.6) {
    rating = 2;
  } else {
    rating = 3;
  }

  out.rating = rating;
  out.cause = bestCause;
  return out;
}
