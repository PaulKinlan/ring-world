import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, dexp, dsin, dsqrt, smoothstep } from '@arcward/detmath';
import { fbm2, fbm2Tile, type Octaves } from '@arcward/noise';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import {
  BASE_RAIN_MM,
  type ClimateSample,
  climateInto,
  createClimateSample,
  type RingClimate,
  ringClimate,
} from '../climate/climate.ts';
import type { RingContext } from '../context/ring-context.ts';
import { deriveSeasonCycle } from '../ecology/season.ts';
import {
  type GeneratorWeatherProfile,
  isOneillOptionBWeatherWindow,
  ONEILL_WEATHER_WINDOW_CLOUD_DAMP,
  oneillWeatherBandPairCount,
  resolveWeatherProfileForSpec,
} from './profiles.ts';
import {
  createWeatherSample,
  type PrecipKind,
  type WeatherLightHint,
  type WeatherSample,
} from './types.ts';
import {
  computeWeatherPointOctaveStarts,
  tryEvalWeatherPointWasm,
  type WeatherPointWasmRingConfig,
} from './wasm/point-runtime.ts';
import { tryAcquireWeatherBandSynBuffer, tryEvalWeatherBandWasm } from './wasm/runtime.ts';

const TWO_PI = 2 * Math.PI;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const Q16_INV = 1 / 65_536;
const EARTH_SCALE_HEIGHT_M = 8500;
const THIN_AIR_FACTOR = 5;
const RIM_EFFECT_FACTOR = 8;
const RIM_CLOUD_BOOST = 0.42;
const FREEZING_SNOW_C = 0.5;
const MIN_VISIBILITY_M = 400;
const MAX_VISIBILITY_M = 120_000;
const SYNOPTIC_ADVECT_MPS = 14;
const GUST_ADVECT_MPS = 19;
const STORM_ADVECT_MPS = 13;
const KATABATIC_TAPER_M = 4000;
const WET_PRECIP_THRESHOLD = 0.72;

interface WeatherRingState {
  readonly climate: RingClimate;
  readonly climateScratch: ClimateSample;
  readonly scaleHeightM: number;
  readonly invScaleHeightM: number;
  readonly thinAirHeightM: number;
  readonly rimFadeStartM: number;
  readonly rimEffectM: number;
  readonly circM: number;
  readonly halfCircM: number;
  readonly invCircM: number;
  readonly hazeNorm: number;
  readonly seasonPeriodS: number;
  readonly seasonOffset: number;
  readonly seasonTempAmpC: number;
  readonly seasonWetAmp: number;
  readonly synopticSeed: number;
  readonly gustSeed: number;
  readonly stormSeed: number;
  readonly synopticOctaves: Octaves;
  readonly gustOctaves: Octaves;
  readonly aspectU: number;
  readonly stormCellsS: number;
  readonly stormCellsU: number;
  readonly stormCellSizeS: number;
  readonly stormCellSizeU: number;
  readonly stormRangeM: number;
  readonly stormCoreM: number;
  readonly profile: GeneratorWeatherProfile;
  readonly optBPairs: number;
  readonly isCanonicalRingV1: boolean;
  readonly wasmConfig: WeatherPointWasmRingConfig;
  lastTimeS: number;
  lastSeasonPhase: number;
  lastSeasonSin: number;
  lastSynShiftNorm: number;
  lastGustShiftNorm: number;
  lastStormAdvectNorm: number;
  lastUDrift: number;
  bandSyn: Float64Array;
}

const weatherStates = new WeakMap<RingContext, WeatherRingState>();
let nextWeatherStateId = 1;
// Scalar scratch populated by `nearestStormCore` to avoid per-sample object allocations.
let lastStormDistM = Number.POSITIVE_INFINITY;

function getWeatherState(ctx: RingContext): WeatherRingState {
  if (
    !ctx?.spec ||
    typeof ctx.spec !== 'object' ||
    typeof ctx.spec.seed !== 'bigint' ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.spec.widthM) ||
    ctx.spec.widthM <= 0 ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0
  ) {
    throw new RangeError('weather: ctx must be a valid RingContext with positive finite geometry');
  }
  const cached = weatherStates.get(ctx);
  if (cached !== undefined) return cached;

  const climate = ringClimate(ctx);
  const season = deriveSeasonCycle(ctx.spec);
  const rawGravity = ctx.spec.gravityG;
  const safeGravity = Number.isFinite(rawGravity) && rawGravity > 0 ? rawGravity : 1;
  const scaleHeightM = EARTH_SCALE_HEIGHT_M / Math.max(0.05, safeGravity);
  const invScaleHeightM = 1 / scaleHeightM;
  const thinAirHeightM = THIN_AIR_FACTOR * scaleHeightM;
  const rimFadeStartM = 3.5 * scaleHeightM;
  const rimEffectM = RIM_EFFECT_FACTOR * scaleHeightM;
  const circM = ctx.spec.circumferenceM;
  const halfCircM = circM * 0.5;
  const rawHaze = ctx.spec.atmosphere?.haze;
  const hazeNorm = rawHaze !== undefined && Number.isFinite(rawHaze) ? clamp(rawHaze, 0, 1) : 0;
  const seasonTempAmpC = season.tempAmplitudeC;
  const seasonWetAmp = season.wetnessAmplitudeQ16 * Q16_INV;
  const synopticPeriodS = clamp(Math.round(climate.ns * 0.25), 16, 256);
  const cellWidthM = circM / synopticPeriodS;
  const aspectU = clamp(ctx.spec.widthM / Math.max(1, cellWidthM), 2, 16);

  const stormCellsU = 3;
  const stormCellSizeU = ctx.spec.widthM / stormCellsU;
  const targetStormS = Math.max(stormCellSizeU, 64_000);
  const stormCellsS = Math.max(16, Math.round(circM / targetStormS));
  const stormCellSizeS = circM / stormCellsS;
  const minCellSize = Math.min(stormCellSizeS, stormCellSizeU);
  const stormRangeM = minCellSize * 0.85;
  const stormCoreM = minCellSize * 0.25;

  const synopticSeed = seed32(deriveSeed(ctx.spec.seed, 'worldgen:weather:synoptic'));
  const gustSeed = seed32(deriveSeed(ctx.spec.seed, 'worldgen:weather:gust'));
  const stormSeed = seed32(deriveSeed(ctx.spec.seed, 'worldgen:weather:storm'));
  const octStarts = computeWeatherPointOctaveStarts(synopticSeed, gustSeed);
  const profile = resolveWeatherProfileForSpec(ctx.spec);
  const optBPairs = oneillWeatherBandPairCount(ctx.spec);
  const hasCustomProfile =
    profile.windScale !== 1 ||
    profile.cloudBias !== 0 ||
    profile.precipScale !== 1 ||
    profile.mistScale !== 1;
  const isCanonicalRingV1 = optBPairs === 0 && !hasCustomProfile;

  const state: WeatherRingState = {
    climate,
    climateScratch: createClimateSample(),
    scaleHeightM,
    invScaleHeightM,
    thinAirHeightM,
    rimFadeStartM,
    rimEffectM,
    circM,
    halfCircM,
    invCircM: 1 / circM,
    hazeNorm,
    seasonPeriodS: Math.max(1, season.periodGameS),
    seasonOffset: season.phaseOffsetQ16 * Q16_INV,
    seasonTempAmpC,
    seasonWetAmp,
    synopticSeed,
    gustSeed,
    stormSeed,
    synopticOctaves: {
      octaves: 2,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: synopticPeriodS,
      firstPeriodY: 0,
    },
    gustOctaves: {
      octaves: 1,
      lacunarity: 2,
      gain: 0.5,
      firstPeriodX: synopticPeriodS * 2,
      firstPeriodY: 0,
    },
    aspectU,
    stormCellsS,
    stormCellsU,
    stormCellSizeS,
    stormCellSizeU,
    stormRangeM,
    stormCoreM,
    profile,
    optBPairs,
    isCanonicalRingV1,
    wasmConfig: {
      stateId: nextWeatherStateId++,
      halfWidthM: ctx.halfWidthM,
      invScaleHeightM,
      thinAirHeightM,
      rimFadeStartM,
      rimEffectM,
      circM,
      halfCircM,
      hazeNorm,
      seasonTempAmpC,
      seasonWetAmp,
      windSign: climate.windSign,
      aspectU,
      stormCellSizeS,
      stormCellSizeU,
      stormRangeM,
      stormCoreM,
      synPeriodS: synopticPeriodS,
      gustPeriodS: synopticPeriodS * 2,
      stormCellsS,
      stormCellsU,
      stormSeed,
      synOct0: octStarts.synOct0,
      synOct1: octStarts.synOct1,
      gustOct0: octStarts.gustOct0,
    },
    lastTimeS: Number.NaN,
    lastSeasonPhase: 0,
    lastSeasonSin: 0,
    lastSynShiftNorm: 0,
    lastGustShiftNorm: 0,
    lastStormAdvectNorm: 0,
    lastUDrift: 0,
    bandSyn: new Float64Array(0),
  };
  weatherStates.set(ctx, state);
  return state;
}

function wrapPosToSNorm(ctx: RingContext, ts0: number, s: number): number {
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const tiles = ctx.tilesAround0;
  if (!Number.isFinite(tiles) || !(tiles > 0)) return 0;
  const sum = safeTs0 + safeS * INV_TILE_BASE;
  const wrappedTiles = Number.isFinite(sum)
    ? floorMod(sum, tiles)
    : floorMod(floorMod(safeTs0, tiles) + floorMod(safeS * INV_TILE_BASE, tiles), tiles);
  const sNorm = wrappedTiles * ctx.invTilesAround0;
  return !Number.isFinite(sNorm) || sNorm >= 1 || sNorm < 0 ? 0 : sNorm;
}

function advectPhaseNorm(
  windSign: number,
  speedMps: number,
  timeS: number,
  circM: number,
  invCircM: number,
): number {
  const raw = windSign * speedMps * timeS * invCircM;
  if (Number.isFinite(raw)) return floorMod(raw, 1);
  const periodS = circM / speedMps;
  if (!Number.isFinite(periodS) || !(periodS > 0)) return 0;
  const norm = windSign * (floorMod(timeS, periodS) / periodS);
  return Number.isFinite(norm) ? floorMod(norm, 1) : 0;
}

function safePeriodPhase(offset: number, timeS: number, periodS: number): number {
  const raw = offset + timeS / periodS;
  if (Number.isFinite(raw)) return floorMod(raw, 1);
  const sum = offset + floorMod(timeS, periodS) / periodS;
  return Number.isFinite(sum) ? floorMod(sum, 1) : 0;
}

function nearestStormCore(
  state: WeatherRingState,
  sNorm: number,
  uNorm: number,
  stormAdvectNorm: number,
  wetness: number,
  rimProx: number,
): number {
  const sShifted = floorMod(sNorm - stormAdvectNorm, 1);
  const sampleSM = sShifted * state.circM;
  const halfW = state.stormCellsU * state.stormCellSizeU * 0.5;
  const sampleUM = (uNorm + 1) * halfW;

  const gx = sShifted * state.stormCellsS;
  const gy = (uNorm + 1) * 0.5 * state.stormCellsU;
  const ix0 = Math.floor(gx);
  const iy0 = Math.floor(gy);

  const cellsS = state.stormCellsS;
  const cellsU = state.stormCellsU;
  const cellS = state.stormCellSizeS;
  const cellU = state.stormCellSizeU;
  const seed = state.stormSeed;
  const activeBias = clamp(0.18 + wetness * 0.42 + rimProx * 0.22, 0.12, 0.82);

  let bestDistSq = Number.POSITIVE_INFINITY;
  let found = false;

  for (let dy = -1; dy <= 1; dy++) {
    const cy = iy0 + dy;
    if (cy < 0 || cy >= cellsU) continue;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = floorMod(ix0 + dx, cellsS);
      const act = toUnit(hash2(seed, cx, cy));
      if (act > activeBias) continue;
      const jx = 0.2 + 0.6 * toUnit(hash2(seed ^ 0x9e3779b9, cx, cy));
      const jy = 0.2 + 0.6 * toUnit(hash2(seed ^ 0x85ebca6b, cx, cy));
      const centerSM = (cx + jx) * cellS;
      const centerUM = (cy + jy) * cellU;
      let dsM = centerSM - sampleSM;
      if (dsM > state.halfCircM) dsM -= state.circM;
      else if (dsM < -state.halfCircM) dsM += state.circM;
      const duM = centerUM - sampleUM;
      const d2 = dsM * dsM + duM * duM;
      if (d2 < bestDistSq) {
        bestDistSq = d2;
        found = true;
      }
    }
  }

  if (!found) {
    lastStormDistM = Number.POSITIVE_INFINITY;
    return 0;
  }
  const distM = dsqrt(bestDistSq);
  if (distM > state.stormRangeM) {
    lastStormDistM = Number.POSITIVE_INFINITY;
    return 0;
  }
  lastStormDistM = distM;
  return smoothstep(state.stormRangeM, state.stormCoreM, distM);
}

function evalCloudCover(
  syn01: number,
  wetness: number,
  rimProx: number,
  terminator: number,
  stormIntensity: number,
  tropFade: number,
): number {
  const baseCloud = clamp(syn01 * 0.45 + wetness * 0.35 - 0.08, 0, 0.82);
  return clamp(
    (baseCloud + RIM_CLOUD_BOOST * rimProx + 0.28 * terminator + 0.45 * stormIntensity) * tropFade,
    0,
    1,
  );
}

function evalWetDrive(
  syn01: number,
  wetness: number,
  rimProx: number,
  terminator: number,
  stormIntensity: number,
): number {
  return syn01 * 0.55 + wetness * 0.65 + stormIntensity * 0.35 + terminator * 0.16 + rimProx * 0.12;
}

function evalWetPrecipRate(wetDrive: number, tropFade: number): number {
  if (wetDrive <= WET_PRECIP_THRESHOLD) return 0;
  const rate = clamp((wetDrive - WET_PRECIP_THRESHOLD) * 2.2, 0.02, 1) * tropFade;
  return rate >= 1e-4 ? rate : 0;
}

function evaluateCore(
  state: WeatherRingState,
  halfWidthM: number,
  sNorm: number,
  uNorm: number,
  h: number,
  lit: number,
  litGradS: number,
  climateWetness: number,
  climateTempC: number,
  seasonPhase: number,
  seasonSin: number,
  synShiftNorm: number,
  gustShiftNorm: number,
  stormAdvectNorm: number,
  uDrift: number,
  rimProx: number,
  out: WeatherSample,
): WeatherSample {
  const heightAbove = Math.max(h, 0);
  const airDensity = dexp(-heightAbove * state.invScaleHeightM);
  const absGrad = litGradS < 0 ? -litGradS : litGradS;
  const terminator = absGrad / (absGrad + 4e-5);
  const litGradSign = litGradS === 0 ? 0 : litGradS > 0 ? 1 : -1;
  const windSign = state.climate.windSign;

  const tempC = climateTempC + state.seasonTempAmpC * seasonSin + (lit - 0.5) * 4.5;

  const synX = floorMod(sNorm - synShiftNorm, 1) * state.synopticOctaves.firstPeriodX;
  const synY = uNorm * state.aspectU * 0.5 + uDrift;
  const synoptic = fbm2(state.synopticSeed, synX, synY, state.synopticOctaves);

  const gustX = floorMod(sNorm - gustShiftNorm, 1) * state.gustOctaves.firstPeriodX;
  const gustY = uNorm * state.aspectU - uDrift * 0.7;
  const gust = fbm2(state.gustSeed, gustX, gustY, state.gustOctaves);

  const wetness = clamp(climateWetness + state.seasonWetAmp * seasonSin * 0.25, 0.01, 0.99);

  // Horizontal wind field.
  const baseSpeedS = 6.0 + 4.0 * wetness + 4.0 * synoptic + 3.5 * gust;
  const termWindGain = 4.0 + 8.0 * smoothstep(2e-5, 2e-4, absGrad);
  const windS_mps =
    windSign * baseSpeedS * (1 + 0.45 * terminator) + litGradSign * terminator * termWindGain * 0.7;

  const uAbsM = (uNorm < 0 ? -uNorm : uNorm) * halfWidthM;
  const uInwardSign = uNorm === 0 ? 0 : uNorm > 0 ? -1 : 1;
  const katabaticTaper = clamp(uAbsM / KATABATIC_TAPER_M, 0, 1);
  const katabaticU = uInwardSign * katabaticTaper * rimProx * (7.5 + 3.0 * (1 - lit * 0.4));
  const eddyDamp = 1 - 0.65 * rimProx;
  const eddyU = (gust * 2.5 + synoptic * 2.0) * eddyDamp;
  const frontalSignU = uNorm >= 0 ? -1 : 1;
  const frontJetU = frontalSignU * terminator * (5.5 + 3.5 * smoothstep(2e-5, 2e-4, absGrad));
  const windU_mps = katabaticU + eddyU + frontJetU;

  // High-altitude thin air above 5 * H suppresses cloud, precipitation, storm cores, and haze.
  if (h > state.thinAirHeightM || airDensity < 0.007) {
    out.precipKind = 'none';
    out.precipRate = 0;
    out.windS_mps = windS_mps;
    out.windU_mps = windU_mps;
    out.cloudCover = 0;
    out.visibilityM = Number.POSITIVE_INFINITY;
    out.stormCellDistM = Number.POSITIVE_INFINITY;
    out.seasonPhase = seasonPhase;
    out.tempC = tempC;
    out.airDensity = airDensity;
    return out;
  }

  const tropFade = 1 - smoothstep(state.rimFadeStartM, state.thinAirHeightM, h);
  const stormIntensity = nearestStormCore(state, sNorm, uNorm, stormAdvectNorm, wetness, rimProx);

  const syn01 = 0.5 + 0.5 * synoptic;
  const cloudCover = evalCloudCover(syn01, wetness, rimProx, terminator, stormIntensity, tropFade);
  const wetDrive = evalWetDrive(syn01, wetness, rimProx, terminator, stormIntensity);
  const wetRate = evalWetPrecipRate(wetDrive, tropFade);

  let precipKind: PrecipKind = 'none';
  let precipRate = 0;

  if (wetRate > 0) {
    precipKind = tempC <= FREEZING_SNOW_C ? 'snow' : 'rain';
    precipRate = wetRate;
  } else if (wetness < 0.28 && airDensity > 0.2) {
    const windSpeed = dsqrt(windS_mps * windS_mps + windU_mps * windU_mps);
    if (windSpeed > 8.5 && gust > 0.12) {
      const dryScale = 1 - wetness / 0.28;
      const rawRate = clamp((gust - 0.12) * 1.1 * dryScale, 0.02, 1) * tropFade;
      if (rawRate >= 1e-4) {
        precipKind = 'dust';
        precipRate = rawRate;
      }
    }
  }

  const precipExtinction =
    precipKind === 'none'
      ? 0
      : precipRate * (precipKind === 'rain' ? 4.2 : precipKind === 'snow' ? 5.2 : 5.8);
  const hazeTau = state.hazeNorm * 0.04 + cloudCover * 0.03 + stormIntensity * 0.35;
  const opticalDepth = (precipExtinction + hazeTau) * airDensity;
  const visibilityM = clamp(
    MAX_VISIBILITY_M * dexp(-opticalDepth),
    MIN_VISIBILITY_M,
    MAX_VISIBILITY_M,
  );

  out.precipKind = precipKind;
  out.precipRate = precipRate;
  out.windS_mps = windS_mps;
  out.windU_mps = windU_mps;
  out.cloudCover = cloudCover;
  out.visibilityM = visibilityM;
  out.stormCellDistM = lastStormDistM;
  out.seasonPhase = seasonPhase;
  out.tempC = tempC;
  out.airDensity = airDensity;
  return out;
}

/**
 * Evaluates deterministic local weather into a caller-owned `WeatherSample` without heap
 * allocation once per-ring state has been warmed.
 */
export function weatherInto(
  ctx: RingContext,
  pos: RingPos,
  timeS: number,
  out: WeatherSample,
  light?: WeatherLightHint,
): WeatherSample {
  const target = out && typeof out === 'object' ? out : createWeatherSample();
  const state = getWeatherState(ctx);
  const hasPos = pos != null && typeof pos === 'object';
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const safeU = hasPos && Number.isFinite(pos.u) ? pos.u : 0;
  const safeH = hasPos && Number.isFinite(pos.h) ? pos.h : 0;
  const sNorm = hasPos ? wrapPosToSNorm(ctx, pos.ts0, pos.s) : 0;
  const uNorm = clamp(safeU * ctx.invHalfWidthM, -1, 1);

  const hasLight = light != null && typeof light === 'object';
  const lit = hasLight && Number.isFinite(light.lit) ? clamp(light.lit, 0, 1) : 1;
  const litGradS = hasLight && Number.isFinite(light.litGradS) ? clamp(light.litGradS, -1, 1) : 0;

  climateInto(ctx, sNorm, uNorm, state.climateScratch, safeH);

  if (safeTimeS !== state.lastTimeS) {
    const seasonPhase = safePeriodPhase(state.seasonOffset, safeTimeS, state.seasonPeriodS);
    const windSign = state.climate.windSign;
    state.lastSeasonPhase = seasonPhase;
    state.lastSeasonSin = dsin(TWO_PI * seasonPhase);
    state.lastSynShiftNorm = advectPhaseNorm(
      windSign,
      SYNOPTIC_ADVECT_MPS,
      safeTimeS,
      state.circM,
      state.invCircM,
    );
    state.lastGustShiftNorm = advectPhaseNorm(
      windSign,
      GUST_ADVECT_MPS,
      safeTimeS,
      state.circM,
      state.invCircM,
    );
    state.lastStormAdvectNorm = advectPhaseNorm(
      windSign,
      STORM_ADVECT_MPS,
      safeTimeS,
      state.circM,
      state.invCircM,
    );
    state.lastUDrift = 0.25 * dsin(TWO_PI * safePeriodPhase(0, safeTimeS, 28_800));
    state.lastTimeS = safeTimeS;
  }

  const seasonPhase = state.lastSeasonPhase;
  const seasonSin = state.lastSeasonSin;
  const synShiftNorm = state.lastSynShiftNorm;
  const gustShiftNorm = state.lastGustShiftNorm;
  const stormAdvectNorm = state.lastStormAdvectNorm;
  const uDrift = state.lastUDrift;

  const uAbsM = (uNorm < 0 ? -uNorm : uNorm) * ctx.halfWidthM;
  const distToRimM = Math.max(0, ctx.halfWidthM - uAbsM);
  const rimProx = 1 - smoothstep(0, state.rimEffectM, distToRimM);

  const wasmUsed = tryEvalWeatherPointWasm(
    state.wasmConfig,
    sNorm,
    uNorm,
    safeH,
    lit,
    litGradS,
    state.climateScratch.wetness,
    state.climateScratch.tempC,
    seasonPhase,
    seasonSin,
    synShiftNorm,
    gustShiftNorm,
    stormAdvectNorm,
    uDrift,
    rimProx,
    target,
  );
  if (!wasmUsed) {
    evaluateCore(
      state,
      ctx.halfWidthM,
      sNorm,
      uNorm,
      safeH,
      lit,
      litGradS,
      state.climateScratch.wetness,
      state.climateScratch.tempC,
      seasonPhase,
      seasonSin,
      synShiftNorm,
      gustShiftNorm,
      stormAdvectNorm,
      uDrift,
      rimProx,
      target,
    );
  }

  if (!state.isCanonicalRingV1) {
    applyWeatherProfileAndOptionB(ctx, state, sNorm, safeH, target);
  }
  return target;
}

/**
 * Applies zero-alloc generator meteorological shaping and O'Neill Option B `3L+3W` skylight
 * glass-bay honesty identically after both WASM and pure-TS core evaluation (preserving 0-ULP
 * TS/WASM parity and leaving open `'ring-v1'` 100% untouched).
 */
function applyWeatherProfileAndOptionB(
  ctx: RingContext,
  state: WeatherRingState,
  sNorm: number,
  safeH: number,
  target: WeatherSample,
): void {
  const { profile, optBPairs } = state;
  // Preserve strict vacuum/space honesty above thinAirHeightM or at zero air density.
  if (!(target.airDensity > 1e-4) || safeH >= state.thinAirHeightM) {
    return;
  }

  const inGlass = optBPairs > 0 && isOneillOptionBWeatherWindow(ctx.spec, sNorm);
  target.windS_mps *= profile.windScale;
  target.windU_mps *= profile.windScale;

  if (inGlass) {
    // Structural Option B skylight bays let sunlight through unimpeded: suppress precipitation
    // & dense cloud over glazing while keeping visibility crisp.
    target.precipKind = 'none';
    target.precipRate = 0;
    target.cloudCover = clamp(target.cloudCover * ONEILL_WEATHER_WINDOW_CLOUD_DAMP, 0, 1);
    if (Number.isFinite(target.visibilityM)) {
      target.visibilityM = clamp(
        Math.max(target.visibilityM, 60_000),
        MIN_VISIBILITY_M,
        MAX_VISIBILITY_M,
      );
    }
    return;
  }

  const tropFade = 1 - smoothstep(state.rimFadeStartM, state.thinAirHeightM, Math.max(0, safeH));
  if (profile.cloudBias !== 0) {
    target.cloudCover = clamp(target.cloudCover + profile.cloudBias * tropFade, 0, 1);
  }
  if (target.precipKind !== 'none' && profile.precipScale !== 1) {
    const scaled = clamp(target.precipRate * profile.precipScale, 0, 1);
    if (scaled < 1e-4) {
      target.precipKind = 'none';
      target.precipRate = 0;
    } else {
      target.precipRate = scaled;
    }
  }
  if (profile.mistScale !== 1 && Number.isFinite(target.visibilityM)) {
    const mistDelta =
      (profile.mistScale - 1) * (0.14 + 0.36 * target.cloudCover) * target.airDensity;
    target.visibilityM = clamp(
      target.visibilityM * dexp(-mistDelta),
      MIN_VISIBILITY_M,
      MAX_VISIBILITY_M,
    );
  }
}

/** Allocates and returns a new `WeatherSample` at `(pos, timeS, light?)`. */
export function weatherAt(
  ctx: RingContext,
  pos: RingPos,
  timeS: number,
  light?: WeatherLightHint,
): WeatherSample {
  return weatherInto(ctx, pos, timeS, createWeatherSample(), light);
}

/**
 * Populates coarse ring-wide `[0..255]` normalized cloud-cover and precipitation-intensity
 * bands for overhead arch & sky cloud shaders with zero heap allocation when callers reuse
 * `outCloud` and `outPrecip`.
 */
export function sampleWeatherBand(
  ctx: RingContext,
  width: number,
  height: number,
  timeS: number,
  outCloud: Uint8Array,
  outPrecip: Uint8Array,
): void {
  if (!Number.isInteger(width) || width < 0 || !Number.isInteger(height) || height < 0) {
    throw new RangeError(`sampleWeatherBand: invalid dimensions (${width} x ${height})`);
  }
  const total = width * height;
  if (!(outCloud instanceof Uint8Array) || !(outPrecip instanceof Uint8Array)) {
    throw new RangeError('sampleWeatherBand: outCloud and outPrecip must be Uint8Array');
  }
  if (outCloud.length < total || outPrecip.length < total) {
    throw new RangeError(
      `sampleWeatherBand: output buffers (${outCloud.length}, ${outPrecip.length}) smaller than ${total}`,
    );
  }
  if (total === 0) return;

  const state = getWeatherState(ctx);
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const climate = state.climate;
  const rainGrid = climate.rain;
  const ns = climate.ns;
  const nu = climate.nu;
  const windSign = climate.windSign;

  const seasonPhase = safePeriodPhase(state.seasonOffset, safeTimeS, state.seasonPeriodS);
  const seasonSin = dsin(TWO_PI * seasonPhase);
  const synShiftNorm = advectPhaseNorm(
    windSign,
    SYNOPTIC_ADVECT_MPS,
    safeTimeS,
    state.circM,
    state.invCircM,
  );
  const uDrift = 0.25 * dsin(TWO_PI * safePeriodPhase(0, safeTimeS, 28_800));
  const seaLevelTempC = climate.seaLevelTempC;
  const demandBase = 350 + 45 * Math.max(seaLevelTempC, 0);
  const invWidth = 1 / width;
  const synPeriod = state.synopticOctaves.firstPeriodX;
  const halfAspectU = state.aspectU * 0.5;
  const seasonWetDelta = state.seasonWetAmp * seasonSin * 0.25;

  const x0 = floorMod(-synShiftNorm, 1) * synPeriod;
  const dx = synPeriod * invWidth;
  const y0 = height === 1 ? uDrift : -halfAspectU + uDrift;
  const dy = height === 1 ? 0 : (2 * halfAspectU) / (height - 1);

  const wasmSyn = tryAcquireWeatherBandSynBuffer(rainGrid, ns, nu, width, height);
  let bandDone = false;
  if (wasmSyn !== null) {
    fbm2Tile(state.synopticSeed, x0, y0, dx, dy, width, height, state.synopticOctaves, wasmSyn);
    bandDone = tryEvalWeatherBandWasm(
      width,
      height,
      ns,
      nu,
      ctx.halfWidthM,
      state.rimEffectM,
      BASE_RAIN_MM,
      demandBase,
      seasonWetDelta,
      outCloud,
      outPrecip,
    );
  }

  if (!bandDone) {
    sampleWeatherBandTs(
      ctx,
      state,
      rainGrid,
      ns,
      nu,
      width,
      height,
      x0,
      y0,
      dx,
      dy,
      invWidth,
      demandBase,
      seasonWetDelta,
      total,
      outCloud,
      outPrecip,
    );
  }

  if (!state.isCanonicalRingV1) {
    applyWeatherBandProfileAndOptionB(ctx, state, width, height, invWidth, outCloud, outPrecip);
  }
}

function applyWeatherBandProfileAndOptionB(
  ctx: RingContext,
  state: WeatherRingState,
  width: number,
  height: number,
  invWidth: number,
  outCloud: Uint8Array,
  outPrecip: Uint8Array,
): void {
  const { profile, optBPairs } = state;
  const biasByte = profile.cloudBias * 255;
  for (let x = 0; x < width; x++) {
    const inGlass = optBPairs > 0 && isOneillOptionBWeatherWindow(ctx.spec, x * invWidth);
    for (let y = 0; y < height; y++) {
      const idx = y * width + x;
      if (inGlass) {
        outCloud[idx] = Math.round((outCloud[idx] as number) * ONEILL_WEATHER_WINDOW_CLOUD_DAMP);
        outPrecip[idx] = 0;
      } else {
        if (biasByte !== 0) {
          outCloud[idx] = Math.round(clamp((outCloud[idx] as number) + biasByte, 0, 255));
        }
        if (profile.precipScale !== 1) {
          outPrecip[idx] = Math.round(
            clamp((outPrecip[idx] as number) * profile.precipScale, 0, 255),
          );
        }
      }
    }
  }
}

function sampleWeatherBandTs(
  ctx: RingContext,
  state: WeatherRingState,
  rainGrid: Float32Array,
  ns: number,
  nu: number,
  width: number,
  height: number,
  x0: number,
  y0: number,
  dx: number,
  dy: number,
  invWidth: number,
  demandBase: number,
  seasonWetDelta: number,
  total: number,
  outCloud: Uint8Array,
  outPrecip: Uint8Array,
): void {
  if (state.bandSyn.length < total) {
    state.bandSyn = new Float64Array(total);
  }
  const bandSyn = state.bandSyn;
  fbm2Tile(state.synopticSeed, x0, y0, dx, dy, width, height, state.synopticOctaves, bandSyn);

  for (let y = 0; y < height; y++) {
    const uNorm = height === 1 ? 0 : -1 + (2 * y) / (height - 1);
    const uAbsM = (uNorm < 0 ? -uNorm : uNorm) * ctx.halfWidthM;
    const distToRimM = Math.max(0, ctx.halfWidthM - uAbsM);
    const rimProx = 1 - smoothstep(0, state.rimEffectM, distToRimM);

    const gy = (uNorm + 1) * 0.5 * (nu - 1);
    const j0 = Math.max(0, Math.min(nu - 2, Math.floor(gy)));
    const fy = gy - j0;
    const r0 = j0 * ns;
    const r1 = r0 + ns;
    const oneMinusFy = 1 - fy;
    const rowOff = y * width;

    for (let x = 0; x < width; x++) {
      const sNorm = x * invWidth;
      const gx = sNorm * ns;
      const i0 = Math.floor(gx);
      const fx = gx - i0;
      const ia = i0 >= ns ? i0 - ns : i0;
      const ib = ia + 1 === ns ? 0 : ia + 1;

      const top = (rainGrid[r0 + ia] as number) * (1 - fx) + (rainGrid[r0 + ib] as number) * fx;
      const bot = (rainGrid[r1 + ia] as number) * (1 - fx) + (rainGrid[r1 + ib] as number) * fx;
      const rainMm = BASE_RAIN_MM * (top * oneMinusFy + bot * fy);
      const baseWetness = rainMm / (rainMm + demandBase);
      const wetness = clamp(baseWetness + seasonWetDelta, 0.01, 0.99);

      const idx = rowOff + x;
      const syn01 = 0.5 + 0.5 * (bandSyn[idx] as number);
      const cloud = evalCloudCover(syn01, wetness, rimProx, 0, 0, 1);
      const precip = evalWetPrecipRate(evalWetDrive(syn01, wetness, rimProx, 0, 0), 1);

      outCloud[idx] = Math.round(cloud * 255);
      outPrecip[idx] = Math.round(precip * 255);
    }
  }
}
