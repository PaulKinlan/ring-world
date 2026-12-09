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

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function normZero(v: number): number {
  return v === 0 ? 0 : v;
}

function getWeatherState(ctx: RingContext): WeatherRingState {
  const cached = weatherStates.get(ctx);
  if (cached !== undefined) return cached;

  const climate = ringClimate(ctx);
  const season = deriveSeasonCycle(ctx.spec);
  const rawGravity = ctx.spec.gravityG;
  const safeGravityG = Number.isFinite(rawGravity) ? Math.max(0.05, rawGravity) : 1;
  const scaleHeightM = EARTH_SCALE_HEIGHT_M / safeGravityG;
  const invScaleHeightM = 1 / scaleHeightM;
  const thinAirHeightM = THIN_AIR_FACTOR * scaleHeightM;
  const rimFadeStartM = 3.5 * scaleHeightM;
  const rimEffectM = RIM_EFFECT_FACTOR * scaleHeightM;
  const rawCircM = ctx.spec.circumferenceM;
  const circM = Number.isFinite(rawCircM) && rawCircM > 0 ? rawCircM : 1;
  const halfCircM = circM * 0.5;
  const rawWidthM = ctx.spec.widthM;
  const safeWidthM = Number.isFinite(rawWidthM) && rawWidthM > 0 ? rawWidthM : 1;
  const safeHalfWidthM =
    Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : safeWidthM * 0.5;
  const rawHaze = isPlainObject(ctx.spec.atmosphere) ? ctx.spec.atmosphere.haze : undefined;
  const hazeNorm = Number.isFinite(rawHaze) ? clamp(rawHaze as number, 0, 1) : 0;
  const seasonTempAmpC = Number.isFinite(season.tempAmplitudeC) ? season.tempAmplitudeC : 0;
  const seasonWetAmp = Number.isFinite(season.wetnessAmplitudeQ16)
    ? season.wetnessAmplitudeQ16 * Q16_INV
    : 0;
  const safeNs = Number.isFinite(climate.ns) && climate.ns > 0 ? climate.ns : 256;
  const synopticPeriodS = clamp(Math.round(safeNs * 0.25), 16, 256);
  const cellWidthM = circM / synopticPeriodS;
  const aspectU = clamp(safeWidthM / Math.max(1, cellWidthM), 2, 16);

  const stormCellsU = 3;
  const stormCellSizeU = safeWidthM / stormCellsU;
  const targetStormS = Math.max(stormCellSizeU, 64_000);
  const stormCellsS = Math.max(16, Math.round(circM / targetStormS));
  const stormCellSizeS = circM / stormCellsS;
  const minCellSize = Math.min(stormCellSizeS, stormCellSizeU);
  const stormRangeM = minCellSize * 0.85;
  const stormCoreM = minCellSize * 0.25;

  const safeSeed = typeof ctx.spec.seed === 'bigint' ? ctx.spec.seed : 0n;
  const synopticSeed = seed32(deriveSeed(safeSeed, 'worldgen:weather:synoptic'));
  const gustSeed = seed32(deriveSeed(safeSeed, 'worldgen:weather:gust'));
  const stormSeed = seed32(deriveSeed(safeSeed, 'worldgen:weather:storm'));
  const octStarts = computeWeatherPointOctaveStarts(synopticSeed, gustSeed);
  const safeWindSign = climate.windSign === -1 ? -1 : 1;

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
    seasonPeriodS: Number.isFinite(season.periodGameS) ? Math.max(1, season.periodGameS) : 1,
    seasonOffset: Number.isFinite(season.phaseOffsetQ16) ? season.phaseOffsetQ16 * Q16_INV : 0,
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
    wasmConfig: {
      stateId: nextWeatherStateId++,
      halfWidthM: safeHalfWidthM,
      invScaleHeightM,
      thinAirHeightM,
      rimFadeStartM,
      rimEffectM,
      circM,
      halfCircM,
      hazeNorm,
      seasonTempAmpC,
      seasonWetAmp,
      windSign: safeWindSign,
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
  const invTiles =
    Number.isFinite(ctx.invTilesAround0) && ctx.invTilesAround0 > 0
      ? ctx.invTilesAround0
      : 1 / tiles;
  const sum = safeTs0 + safeS * INV_TILE_BASE;
  const wrappedTiles = Number.isFinite(sum)
    ? floorMod(sum, tiles)
    : floorMod(floorMod(safeTs0, tiles) + floorMod(safeS * INV_TILE_BASE, tiles), tiles);
  const sNorm = wrappedTiles * invTiles;
  return !Number.isFinite(sNorm) || sNorm >= 1 || sNorm <= 0 ? 0 : sNorm;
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
  if (!isPlainObject(ctx) || !isPlainObject(ctx.spec)) {
    throw new RangeError('weatherInto: invalid RingContext');
  }
  if (!isPlainObject(out)) {
    throw new RangeError('weatherInto: invalid output WeatherSample');
  }
  const state = getWeatherState(ctx);
  const halfWidthM = state.wasmConfig.halfWidthM;
  const invHalfWidthM =
    Number.isFinite(ctx.invHalfWidthM) && ctx.invHalfWidthM >= 0
      ? ctx.invHalfWidthM
      : 1 / halfWidthM;
  const safePos = isPlainObject(pos) ? pos : undefined;
  const safeTimeS = Number.isFinite(timeS) ? normZero(timeS) : 0;
  const safeTs0 = safePos && Number.isFinite(safePos.ts0) ? normZero(safePos.ts0 as number) : 0;
  const safeS = safePos && Number.isFinite(safePos.s) ? normZero(safePos.s as number) : 0;
  const safeU = safePos && Number.isFinite(safePos.u) ? normZero(safePos.u as number) : 0;
  const safeH = safePos && Number.isFinite(safePos.h) ? normZero(safePos.h as number) : 0;
  const sNorm = wrapPosToSNorm(ctx, safeTs0, safeS);
  const uNorm = normZero(clamp(safeU * invHalfWidthM, -1, 1));

  const safeLight = isPlainObject(light) ? light : undefined;
  const lit =
    safeLight && Number.isFinite(safeLight.lit)
      ? normZero(clamp(safeLight.lit as number, 0, 1))
      : 1;
  const litGradS =
    safeLight && Number.isFinite(safeLight.litGradS)
      ? normZero(clamp(safeLight.litGradS as number, -1, 1))
      : 0;

  climateInto(ctx, sNorm, uNorm, state.climateScratch, safeH);
  const climateWetness = Number.isFinite(state.climateScratch.wetness)
    ? state.climateScratch.wetness
    : 0.4;
  const climateTempC = Number.isFinite(state.climateScratch.tempC)
    ? state.climateScratch.tempC
    : 14;

  if (safeTimeS !== state.lastTimeS) {
    const seasonPhase = safePeriodPhase(state.seasonOffset, safeTimeS, state.seasonPeriodS);
    const windSign = state.wasmConfig.windSign;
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

  const uAbsM = (uNorm < 0 ? -uNorm : uNorm) * halfWidthM;
  const distToRimM = Math.max(0, halfWidthM - uAbsM);
  const rimProx = 1 - smoothstep(0, state.rimEffectM, distToRimM);

  if (
    tryEvalWeatherPointWasm(
      state.wasmConfig,
      sNorm,
      uNorm,
      safeH,
      lit,
      litGradS,
      climateWetness,
      climateTempC,
      seasonPhase,
      seasonSin,
      synShiftNorm,
      gustShiftNorm,
      stormAdvectNorm,
      uDrift,
      rimProx,
      out,
    )
  ) {
    return out;
  }

  return evaluateCore(
    state,
    halfWidthM,
    sNorm,
    uNorm,
    safeH,
    lit,
    litGradS,
    climateWetness,
    climateTempC,
    seasonPhase,
    seasonSin,
    synShiftNorm,
    gustShiftNorm,
    stormAdvectNorm,
    uDrift,
    rimProx,
    out,
  );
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
  if (!isPlainObject(ctx) || !isPlainObject(ctx.spec)) {
    throw new RangeError('sampleWeatherBand: invalid RingContext');
  }
  if (
    !outCloud ||
    typeof outCloud !== 'object' ||
    typeof outCloud.length !== 'number' ||
    typeof outCloud.set !== 'function' ||
    !outPrecip ||
    typeof outPrecip !== 'object' ||
    typeof outPrecip.length !== 'number' ||
    typeof outPrecip.set !== 'function'
  ) {
    throw new RangeError('sampleWeatherBand: invalid output buffers');
  }
  const total = width * height;
  if (
    !Number.isSafeInteger(width) ||
    width < 0 ||
    !Number.isSafeInteger(height) ||
    height < 0 ||
    !Number.isSafeInteger(total)
  ) {
    throw new RangeError(`sampleWeatherBand: invalid dimensions (${width} x ${height})`);
  }
  if (outCloud.length < total || outPrecip.length < total) {
    throw new RangeError(
      `sampleWeatherBand: output buffers (${outCloud.length}, ${outPrecip.length}) smaller than ${total}`,
    );
  }
  if (total === 0) return;

  const state = getWeatherState(ctx);
  const halfWidthM = state.wasmConfig.halfWidthM;
  const safeTimeS = Number.isFinite(timeS) ? normZero(timeS) : 0;
  const climate = state.climate;
  const rainGrid = climate.rain;
  const ns = climate.ns;
  const nu = climate.nu;
  const windSign = state.wasmConfig.windSign;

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
  const seaLevelTempC = Number.isFinite(climate.seaLevelTempC) ? climate.seaLevelTempC : 14;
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
  if (wasmSyn !== null) {
    fbm2Tile(state.synopticSeed, x0, y0, dx, dy, width, height, state.synopticOctaves, wasmSyn);
    if (
      tryEvalWeatherBandWasm(
        width,
        height,
        ns,
        nu,
        halfWidthM,
        state.rimEffectM,
        BASE_RAIN_MM,
        demandBase,
        seasonWetDelta,
        outCloud,
        outPrecip,
      )
    ) {
      return;
    }
  }

  sampleWeatherBandTs(
    state,
    halfWidthM,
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

function sampleWeatherBandTs(
  state: WeatherRingState,
  halfWidthM: number,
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
  if (
    !Number.isSafeInteger(ns) ||
    ns < 1 ||
    !Number.isSafeInteger(nu) ||
    nu < 2 ||
    !rainGrid ||
    rainGrid.length < ns * nu
  ) {
    outCloud.fill(0, 0, total);
    outPrecip.fill(0, 0, total);
    return;
  }
  if (state.bandSyn.length < total) {
    state.bandSyn = new Float64Array(total);
  }
  const bandSyn = state.bandSyn;
  fbm2Tile(state.synopticSeed, x0, y0, dx, dy, width, height, state.synopticOctaves, bandSyn);

  for (let y = 0; y < height; y++) {
    const uNorm = height === 1 ? 0 : -1 + (2 * y) / (height - 1);
    const uAbsM = (uNorm < 0 ? -uNorm : uNorm) * halfWidthM;
    const distToRimM = Math.max(0, halfWidthM - uAbsM);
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

      const r0a = rainGrid[r0 + ia] ?? 0;
      const r0b = rainGrid[r0 + ib] ?? 0;
      const r1a = rainGrid[r1 + ia] ?? 0;
      const r1b = rainGrid[r1 + ib] ?? 0;
      const top =
        (Number.isFinite(r0a) ? r0a : 0) * (1 - fx) + (Number.isFinite(r0b) ? r0b : 0) * fx;
      const bot =
        (Number.isFinite(r1a) ? r1a : 0) * (1 - fx) + (Number.isFinite(r1b) ? r1b : 0) * fx;
      const rainMm = BASE_RAIN_MM * (top * oneMinusFy + bot * fy);
      const baseWetness = rainMm / (rainMm + demandBase);
      const wetness = clamp(baseWetness + seasonWetDelta, 0.01, 0.99);

      const idx = rowOff + x;
      const rawSyn = bandSyn[idx] ?? 0;
      const syn01 = 0.5 + 0.5 * (Number.isFinite(rawSyn) ? rawSyn : 0);
      const cloud = evalCloudCover(syn01, wetness, rimProx, 0, 0, 1);
      const precip = evalWetPrecipRate(evalWetDrive(syn01, wetness, rimProx, 0, 0), 1);

      outCloud[idx] = Math.round(cloud * 255);
      outPrecip[idx] = Math.round(precip * 255);
    }
  }
}
