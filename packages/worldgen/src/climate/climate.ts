// Climate fields (design 03 step 3, 23 "Climate"): long-term mean rainfall and temperature
// at any point on the ring, as a pure function of the RingSpec. Weather (23) varies around
// these means with time; water (35), plants and survival read them directly.
// Only exact arithmetic and @arcward/detmath: no Math.exp/log/pow (plan section 3).
import { floorMod } from '@arcward/core';
import { clamp, dexp, smoothstep } from '@arcward/detmath';
import { fbm2, type Octaves } from '@arcward/noise';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import {
  BUILDER_HEIGHT_SCALE_M,
  evalBuilderRaw,
  PROVINCE_U_CELLS,
  type RingContext,
} from '../context/ring-context.ts';
import { evalRimHeight } from '../terrain/layers.ts';

/** Climate at one point: annual means. */
export interface ClimateSample {
  /** Mean rainfall, mm a year. */
  rainMm: number;
  /** Mean air temperature at the ground, °C. */
  tempC: number;
  /**
   * Wetness in (0, 1): rain / (rain + evaporative demand). Below about 0.2 is desert,
   * above about 0.6 is wet (rivers braid, forests close). Plants and dry rivers read it.
   */
  wetness: number;
}

/** Allocates a reusable ClimateSample. */
export function createClimateSample(): ClimateSample {
  return { rainMm: 0, tempC: 0, wetness: 0 };
}

/** Rainfall from fully moist air over flat ground, mm a year (a wet coast on Earth). */
export const BASE_RAIN_MM = 1100;
/** Least and most rainfall anywhere, mm a year. */
export const MIN_RAIN_MM = 15;
export const MAX_RAIN_MM = 6000;
/** Distance over which moist air rains out over flat land (e-folding), metres. */
export const RAINOUT_LENGTH_M = 1_500_000;
/** Distance over which dry air over the sea picks moisture back up (e-folding), metres. */
export const RECHARGE_LENGTH_M = 600_000;
/** Height climbed over which moist air loses all but 1/e of its water, metres. */
export const OROGRAPHIC_HEIGHT_M = 2500;
/**
 * Moisture land air relaxes toward with no sea upwind: the builders' return works and rim
 * cascades (35) keep even a desert ring from going bone dry.
 */
export const LAND_MOISTURE_FLOOR = 0.06;
/** Temperature lapse rate with height, °C per metre (Earth's standard atmosphere). */
export const LAPSE_C_PER_M = 0.0065;
/** Mean sea-level temperature the builders aim for, °C, before the per-ring offset. */
export const BASE_SEA_LEVEL_TEMP_C = 14;
/** Rain rises about 6% for every °C (warm air carries more water). */
const RAIN_PER_C = 0.06;

/** Climate grid size: cells around the ring per builder period, and rows across it. */
const GRID_CELLS_PER_BUILDER = 4;
const GRID_MIN_S = 256;
const GRID_MAX_S = 1024;
export const GRID_U = 25;

/** Per-ring climate state: built once per RingContext, then read without allocating. */
export interface RingClimate {
  /** Grid cells around the ring (wrapping) and rows across (uNorm -1 to +1). */
  readonly ns: number;
  readonly nu: number;
  /** Rain factor per cell (row-major by u, then s): BASE_RAIN_MM units before noise. */
  readonly rain: Float32Array;
  /** Coarse ground height per cell, metres (what the rain model saw). */
  readonly heightM: Float32Array;
  /** +1 if the prevailing wind blows toward +s, -1 toward -s. */
  readonly windSign: 1 | -1;
  /** Mean sea-level temperature of this ring, °C. */
  readonly seaLevelTempC: number;
  readonly noiseSeed: number;
  readonly noiseOctaves: Octaves;
}

const climates = new WeakMap<RingContext, RingClimate>();

/** Coarse ground height (builder layout plus rim spill, no local terrain), metres. */
function coarseHeight(ctx: RingContext, sNorm: number, uNorm: number): number {
  const raw = evalBuilderRaw(
    ctx.builderSeed,
    ctx.builderPeriodS,
    ctx.builderSkew,
    ctx.builderBandPhase,
    ctx.builderBandAmp,
    ctx.builderOctaves,
    sNorm,
    uNorm,
  );
  const uAbs = uNorm < 0 ? -uNorm : uNorm;
  return (raw - ctx.builderSeaOffset) * BUILDER_HEIGHT_SCALE_M + evalRimHeight(uAbs, raw);
}

/** Mean sea-level temperature: a seeded offset around the builders' target, less for dim light. */
function ringSeaLevelTemp(ctx: RingContext, paramSeed: number): number {
  const spec = ctx.spec;
  let t = BASE_SEA_LEVEL_TEMP_C + (toUnit(hash2(paramSeed, 1, 0)) * 14 - 6);
  // Built light that is failing gives less heat (condition 1 working, 0 dead).
  if (spec.light.kind === 'artificial')
    t -= (1 - clamp(spec.light.artificial.condition, 0, 1)) * 18;
  // Thin air holds less heat (a weak greenhouse); thick air more.
  t += clamp((spec.atmosphere.density - 1) * 6, -10, 8);
  return t;
}

/**
 * The prevailing wind runs along the ring (spin direction or against it), since on a
 * spinning ring the Coriolis force on air moving along the ring is vertical, not sideways,
 * so there are no trade-wind belts to turn it. Which way is seeded per ring (proposed
 * decision `2026-12-08-climate-model`).
 */
function ringWindSign(paramSeed: number): 1 | -1 {
  return (hash2(paramSeed, 2, 0) & 1) === 0 ? 1 : -1;
}

/** Build (or fetch) the climate grid for a ring. Deterministic; about 2 to 20 ms once. */
export function ringClimate(ctx: RingContext): RingClimate {
  const hit = climates.get(ctx);
  if (hit) return hit;

  const climateSeed64 = deriveSeed(deriveSeed(ctx.spec.seed, 'worldgen', ctx.spec.gen), 'climate');
  const paramSeed = seed32(deriveSeed(climateSeed64, 'params'));
  const noiseSeed = seed32(deriveSeed(climateSeed64, 'noise'));
  const windSign = ringWindSign(paramSeed);
  const seaLevelTempC = ringSeaLevelTemp(ctx, paramSeed);

  const ns = Math.max(
    GRID_MIN_S,
    Math.min(GRID_MAX_S, ctx.builderPeriodS * GRID_CELLS_PER_BUILDER),
  );
  const nu = GRID_U;
  const cellM = ctx.spec.circumferenceM / ns;
  const heightM = new Float32Array(ns * nu);
  for (let j = 0; j < nu; j++) {
    const uNorm = -1 + (2 * j) / (nu - 1);
    for (let i = 0; i < ns; i++) heightM[j * ns + i] = coarseHeight(ctx, i / ns, uNorm);
  }

  // Per-cell decay over land and recharge over sea: constants for this cell length.
  const landKeep = dexp(-cellM / RAINOUT_LENGTH_M);
  const seaKeep = dexp(-cellM / RECHARGE_LENGTH_M);
  const water = ctx.waterLevelM;
  const rain = new Float32Array(ns * nu);
  const raw = new Float64Array(ns);

  for (let j = 0; j < nu; j++) {
    const row = j * ns;
    // March downwind twice round the ring: the first lap settles the moisture, the second records.
    let q = 0.5;
    for (let lap = 0; lap < 2; lap++) {
      for (let k = 0; k < ns; k++) {
        const i = windSign === 1 ? k : ns - 1 - k;
        const iUp = floorMod(i - windSign, ns);
        const h = heightM[row + i] as number;
        const hUp = heightM[row + iUp] as number;
        if (h <= water) {
          // Over the sea: moisture recovers toward saturation; rain at sea is light.
          q = 1 - (1 - q) * seaKeep;
          if (lap === 1) raw[i] = 0.5 * q;
        } else {
          // Over land: rain out with distance, and faster where the air is forced to climb.
          const rise = h - Math.max(hUp, water);
          const lift = rise > 0 ? dexp(-rise / OROGRAPHIC_HEIGHT_M) : 1;
          const qIn = q;
          const excess = qIn - LAND_MOISTURE_FLOOR;
          q = LAND_MOISTURE_FLOOR + (excess > 0 ? excess * landKeep * lift : excess);
          // Rain here is the water the air gave up, per length rained over; with no
          // climb it is about the moisture itself (flat coast = BASE_RAIN_MM).
          const lost = qIn - q;
          const flat = qIn * (1 - landKeep);
          const factor = flat > 1e-12 ? lost / flat : 1;
          if (lap === 1) raw[i] = qIn * Math.min(4, Math.max(1, factor));
        }
      }
    }
    for (let i = 0; i < ns; i++) rain[row + i] = raw[i] as number;
  }

  // Air mixes across the ring's width too: blur rows [1, 2, 1] twice (rows clamp at the rims).
  const tmp = new Float32Array(ns * nu);
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < nu; j++) {
      const a = (j > 0 ? j - 1 : 0) * ns;
      const b = j * ns;
      const c = (j < nu - 1 ? j + 1 : nu - 1) * ns;
      for (let i = 0; i < ns; i++) {
        tmp[b + i] =
          ((rain[a + i] as number) + 2 * (rain[b + i] as number) + (rain[c + i] as number)) * 0.25;
      }
    }
    rain.set(tmp);
  }

  const noiseOctaves: Octaves = {
    octaves: 2,
    lacunarity: 2,
    gain: 0.5,
    firstPeriodX: Math.max(2, Math.round(ctx.provincePeriodS / 2)),
    firstPeriodY: 0,
  };
  const out: RingClimate = {
    ns,
    nu,
    rain,
    heightM,
    windSign,
    seaLevelTempC,
    noiseSeed,
    noiseOctaves,
  };
  climates.set(ctx, out);
  return out;
}

/** Bilinear read of a grid (wrapping in s, clamped in u). */
function readGrid(g: RingClimate, grid: Float32Array, sNorm: number, uNorm: number): number {
  const x = sNorm * g.ns;
  const y = (clamp(uNorm, -1, 1) + 1) * 0.5 * (g.nu - 1);
  const i0 = Math.floor(x);
  const j0 = Math.min(g.nu - 2, Math.floor(y));
  const fx = x - i0;
  const fy = y - j0;
  const ia = floorMod(i0, g.ns);
  const ib = ia + 1 === g.ns ? 0 : ia + 1;
  const r0 = j0 * g.ns;
  const r1 = r0 + g.ns;
  const top = (grid[r0 + ia] as number) * (1 - fx) + (grid[r0 + ib] as number) * fx;
  const bot = (grid[r1 + ia] as number) * (1 - fx) + (grid[r1 + ib] as number) * fx;
  return top * (1 - fy) + bot * fy;
}

/**
 * Climate at (sNorm in [0, 1) around the ring, uNorm in [-1, 1] across it), written into
 * `out`. `groundM` is the ground height there if the caller knows it (temperature follows
 * it); otherwise the coarse height the climate grid used. Allocates nothing after the
 * ring's first call.
 */
export function climateInto(
  ctx: RingContext,
  sNorm: number,
  uNorm: number,
  out: ClimateSample,
  groundM?: number,
): ClimateSample {
  const g = ringClimate(ctx);
  const s = sNorm >= 0 && sNorm < 1 ? sNorm : floorMod(sNorm, 1);
  const u = clamp(uNorm, -1, 1);
  const uAbs = u < 0 ? -u : u;
  const h = groundM ?? readGrid(g, g.heightM, s, u);

  // Province-scale variety (each province has its own weather character, 03).
  const n = fbm2(
    g.noiseSeed,
    s * g.noiseOctaves.firstPeriodX,
    u * PROVINCE_U_CELLS * 0.5,
    g.noiseOctaves,
  );

  // Temperature: sea-level mean, cooled with height, colder still under the rim walls (03).
  const above = h > ctx.waterLevelM ? h - ctx.waterLevelM : 0;
  const tempC = g.seaLevelTempC - LAPSE_C_PER_M * above - 4 * smoothstep(0.8, 1, uAbs) + 1.5 * n;

  const warm = clamp(RAIN_PER_C * (tempC - BASE_SEA_LEVEL_TEMP_C), -1.6, 0.9);
  const rainMm = clamp(
    BASE_RAIN_MM * readGrid(g, g.rain, s, u) * dexp(0.8 * n + warm),
    MIN_RAIN_MM,
    MAX_RAIN_MM,
  );
  // Evaporative demand: a crude Thornthwaite-like line, mm a year.
  const demand = 350 + 45 * Math.max(tempC, 0);

  out.rainMm = rainMm;
  out.tempC = tempC;
  out.wetness = rainMm / (rainMm + demand);
  return out;
}

/** Allocating convenience form of {@link climateInto}. */
export function climateAt(
  ctx: RingContext,
  sNorm: number,
  uNorm: number,
  groundM?: number,
): ClimateSample {
  return climateInto(ctx, sNorm, uNorm, createClimateSample(), groundM);
}
