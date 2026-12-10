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
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { evalRimHeight } from '../terrain/layers.ts';
import {
  isOneillOptionBClimateWindow,
  ONEILL_CLIMATE_WINDOW_RAIN_DAMP,
  oneillClimateBandPairCount,
  resolveGeneratorClimateProfile,
} from './profiles.ts';
import {
  markActiveClimateGridWasm,
  tryBuildClimateGridWasm,
  trySampleClimateWasm,
} from './wasm/index.ts';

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
/** Onshore flow across the ring is weaker than the prevailing wind along it. */
const ACROSS_WEIGHT = 0.45;
/** Province-scale rain variety: rain x e^(RAIN_NOISE x noise), noise in [-1, 1]. */
const RAIN_NOISE = 1.1;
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
function coarseHeightAt(ctx: RingContext, sNorm: number, uNorm: number, uAbs: number): number {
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
  return (raw - ctx.builderSeaOffset) * BUILDER_HEIGHT_SCALE_M + evalRimHeight(uAbs, raw);
}

/** Mean sea-level temperature: a seeded offset around the builders' target, less for dim light. */
function ringSeaLevelTemp(ctx: RingContext, paramSeed: number): number {
  const spec = ctx.spec;
  let t = BASE_SEA_LEVEL_TEMP_C + (toUnit(hash2(paramSeed, 1, 0)) * 14 - 6);
  // Built light that is failing gives less heat (condition 1 working, 0 dead).
  if (spec.light?.kind === 'artificial') {
    const rawCond = spec.light.artificial?.condition;
    const cond = typeof rawCond === 'number' && Number.isFinite(rawCond) ? clamp(rawCond, 0, 1) : 1;
    t -= (1 - cond) * 18;
  }
  // Thin air holds less heat (a weak greenhouse); thick air more.
  const rawDensity = spec.atmosphere?.density;
  const density = typeof rawDensity === 'number' && Number.isFinite(rawDensity) ? rawDensity : 1;
  t += clamp((density - 1) * 6, -10, 8);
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

/** Most laps of the moisture march before its cyclic fixed point is taken as settled. */
const MAX_LAPS = 400;

/** Constants of one cell step for one cell length. */
interface StepK {
  readonly landKeep: number;
  readonly seaKeep: number;
  readonly landMeanK: number;
  readonly seaMeanK: number;
  readonly perLength: number;
}

function stepK(cellM: number, rainoutM: number, rechargeM: number): StepK {
  if (!Number.isFinite(cellM) || cellM <= 0) {
    throw new RangeError(`climate: cellM (${cellM}) must be finite and > 0`);
  }
  if (!Number.isFinite(rainoutM) || rainoutM <= 0) {
    throw new RangeError(`climate: rainoutM (${rainoutM}) must be finite and > 0`);
  }
  if (!Number.isFinite(rechargeM) || rechargeM <= 0) {
    throw new RangeError(`climate: rechargeM (${rechargeM}) must be finite and > 0`);
  }
  const landKeep = dexp(-cellM / rainoutM);
  const seaKeep = dexp(-cellM / rechargeM);
  // Mean over a cell of an exponential approach = (1 - keep) / (length / e-fold length).
  return {
    landKeep,
    seaKeep,
    landMeanK: (1 - landKeep) * (rainoutM / cellM),
    seaMeanK: (1 - seaKeep) * (rechargeM / cellM),
    perLength: rainoutM / cellM,
  };
}

/** Rain factor of the last {@link stepCell}. */
let stepRain = 0;

/**
 * Carry air with moisture `qIn` across one cell of height `h` (upwind cell `hUp`);
 * returns the moisture leaving it and sets `stepRain` to the cell's mean rain factor.
 */
function stepCell(h: number, hUp: number, qIn: number, waterM: number, k: StepK): number {
  const F = LAND_MOISTURE_FLOOR;
  if (h <= waterM) {
    // Rain at sea is light: half the mean moisture over the cell.
    stepRain = 0.5 * (1 - (1 - qIn) * k.seaMeanK);
    return 1 - (1 - qIn) * k.seaKeep;
  }
  const rise = h - Math.max(hUp, waterM);
  // Climbing wrings water out only from air moister than the floor.
  const lift = rise > 0 && qIn > F ? dexp(-rise / OROGRAPHIC_HEIGHT_M) : 1;
  // Mean moisture over the cell with no climb; climbing adds the extra water lost.
  const flatMean = F + (qIn - F) * k.landMeanK;
  const extra = (qIn - F) * k.landKeep * (1 - lift) * k.perLength;
  stepRain = Math.min(4 * Math.max(qIn, F), flatMean + extra);
  return F + (qIn - F) * k.landKeep * lift;
}

/** Reusable scratch for precomputed per-cell orographic lift factors in {@link marchRow}. */
let liftScratch = new Float64Array(GRID_MAX_S);

/** Internal strided moisture march over `rowLength` cells starting at `rowOffset`. */
function marchRowAt(
  heights: Float32Array,
  windSign: 1 | -1,
  waterM: number,
  k: StepK,
  out: Float64Array | Float32Array,
  qIn: Float64Array | undefined,
  rowOffset: number,
  rowLength: number,
): void {
  const ns = rowLength;
  if (ns <= 0) return;
  const { landKeep, seaKeep, landMeanK, seaMeanK, perLength } = k;
  const F = LAND_MOISTURE_FLOOR;

  if (liftScratch.length < ns) liftScratch = new Float64Array(ns);
  const lift = liftScratch;

  // Precompute sea (-1) vs land orographic lift factor in wind order once before iterating
  // laps: heights are fixed across laps and q stays >= F starting from 0.5.
  for (let n = 0; n < ns; n++) {
    const i = windSign === 1 ? n : ns - 1 - n;
    const h = heights[rowOffset + i] as number;
    if (h <= waterM) {
      lift[n] = -1;
    } else {
      const iUp = windSign === 1 ? (n === 0 ? ns - 1 : n - 1) : n === 0 ? 0 : i + 1;
      const hUp = heights[rowOffset + iUp] as number;
      const rise = h - Math.max(hUp, waterM);
      lift[n] = rise > 0 ? dexp(-rise / OROGRAPHIC_HEIGHT_M) : 1;
    }
  }

  let q = 0.5;
  for (let lap = 0; lap < MAX_LAPS; lap++) {
    let cur = q;
    for (let n = 0; n < ns; n++) {
      const l = lift[n] as number;
      if (l < 0) cur = 1 - (1 - cur) * seaKeep;
      else cur = F + (cur - F) * landKeep * l;
    }
    const d = cur - q;
    q = cur;
    if (d < 1e-12 && d > -1e-12) break;
  }

  let cur = q;
  for (let n = 0; n < ns; n++) {
    const i = windSign === 1 ? n : ns - 1 - n;
    if (qIn) qIn[i] = cur;
    const l = lift[n] as number;
    if (l < 0) {
      out[rowOffset + i] = 0.5 * (1 - (1 - cur) * seaMeanK);
      cur = 1 - (1 - cur) * seaKeep;
    } else {
      const flatMean = F + (cur - F) * landMeanK;
      const extra = (cur - F) * landKeep * (1 - l) * perLength;
      out[rowOffset + i] = Math.min(4 * Math.max(cur, F), flatMean + extra);
      cur = F + (cur - F) * landKeep * l;
    }
  }
}

/**
 * Walk one row of the climate grid downwind round the ring and write each cell's rain
 * factor into `out` (1 = a flat coast in fully moist air), and the moisture entering
 * each cell into `qIn` if given. Over the sea moisture recovers toward 1 over
 * `rechargeM`; over land it rains out toward LAND_MOISTURE_FLOOR over `rainoutM`, faster
 * where the air climbs. The ring is closed, so the march starts from the row's cyclic
 * fixed point (laps repeat until the moisture entering the first cell stops changing).
 * A cell's rain is the mean over its whole length, not its inlet: on a cell far longer
 * than `rainoutM` the wet coastal strip is a small share of it.
 */
export function marchRow(
  heights: Float32Array,
  windSign: 1 | -1,
  waterM: number,
  cellM: number,
  rainoutM: number,
  rechargeM: number,
  out: Float64Array,
  qIn?: Float64Array,
): void {
  if (!(heights instanceof Float32Array) || !(out instanceof Float64Array)) {
    throw new RangeError('climate: heights (Float32Array) and out (Float64Array) are required');
  }
  if (heights.length === 0) return;
  if (!Number.isFinite(waterM)) {
    throw new RangeError(`climate: waterM (${waterM}) must be finite`);
  }
  if (out.length < heights.length) {
    throw new RangeError(
      `climate: out.length (${out.length}) < heights.length (${heights.length})`,
    );
  }
  if (qIn !== undefined && (!(qIn instanceof Float64Array) || qIn.length < heights.length)) {
    throw new RangeError(`climate: qIn must be a Float64Array with length >= ${heights.length}`);
  }
  const k = stepK(cellM, rainoutM, rechargeM);
  marchRowAt(heights, windSign, waterM, k, out, qIn, 0, heights.length);
}

/**
 * Walk one column outward from its centre cell in direction `dir` (-1 or +1) over strided
 * grid storage, writing rain factors (or updating the max weighted rain factor) into `out`.
 */
function marchColumnDir(
  heights: Float32Array,
  colOffset: number,
  stride: number,
  nu: number,
  dir: 1 | -1,
  qCentre: number,
  waterM: number,
  k: StepK,
  out: Float64Array | Float32Array,
  weight: number,
  keepMax: boolean,
): void {
  const c = (nu - 1) >> 1;
  let q = qCentre;
  for (let j = c + dir; j >= 0 && j < nu; j += dir) {
    const idx = colOffset + j * stride;
    const prevIdx = colOffset + (j - dir) * stride;
    q = stepCell(heights[idx] as number, heights[prevIdx] as number, q, waterM, k);
    const v = weight * stepRain;
    if (keepMax) {
      if (v > (out[idx] as number)) out[idx] = v;
    } else {
      out[idx] = v;
    }
  }
}

/**
 * Sea air also spreads across the ring, from the centre line toward both rims (onshore
 * flow; the wind along the ring cannot reach land that fills whole rows, such as the
 * rim spill lands of wide rings). Walks a column outward from its centre cell, starting
 * with the moisture `qCentre` the along-ring march gave there, and writes rain factors
 * for every cell but the centre into `out`.
 */
export function marchAcross(
  heights: Float32Array,
  qCentre: number,
  waterM: number,
  cellM: number,
  rainoutM: number,
  rechargeM: number,
  out: Float64Array,
): void {
  if (!(heights instanceof Float32Array) || !(out instanceof Float64Array)) {
    throw new RangeError('climate: heights (Float32Array) and out (Float64Array) are required');
  }
  const nu = heights.length;
  if (nu === 0) return;
  if (!Number.isFinite(qCentre) || !Number.isFinite(waterM)) {
    throw new RangeError(`climate: qCentre (${qCentre}) and waterM (${waterM}) must be finite`);
  }
  if (out.length < nu) {
    throw new RangeError(`climate: out.length (${out.length}) < heights.length (${nu})`);
  }
  const c = (nu - 1) >> 1;
  const k = stepK(cellM, rainoutM, rechargeM);
  marchColumnDir(heights, 0, 1, nu, -1, qCentre, waterM, k, out, 1, false);
  marchColumnDir(heights, 0, 1, nu, 1, qCentre, waterM, k, out, 1, false);
  out[c] = 0;
}

/** One pass of a [1, 2, 1] / 4 blur across rows (clamped at the rims). */
function blurRowsOnce(src: Float32Array, dst: Float32Array, ns: number, nu: number): void {
  for (let j = 0; j < nu; j++) {
    const a = (j > 0 ? j - 1 : 0) * ns;
    const b = j * ns;
    const c = (j < nu - 1 ? j + 1 : nu - 1) * ns;
    for (let i = 0; i < ns; i++) {
      dst[b + i] =
        ((src[a + i] as number) + 2 * (src[b + i] as number) + (src[c + i] as number)) * 0.25;
    }
  }
}

/** Build (or fetch) the climate grid for a ring. Deterministic; about 2 to 20 ms once. */
export function ringClimate(ctx: RingContext): RingClimate {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec)
  ) {
    throw new RangeError('ringClimate: ctx and ctx.spec are required');
  }
  const hit = climates.get(ctx);
  if (hit) return hit;

  const safeSeed = typeof ctx.spec.seed === 'bigint' ? ctx.spec.seed : 0n;
  const safeGen = typeof ctx.spec.gen === 'string' ? ctx.spec.gen : '1-dev';
  const climateSeed64 = deriveSeed(deriveSeed(safeSeed, 'worldgen', safeGen), 'climate');
  const paramSeed = seed32(deriveSeed(climateSeed64, 'params'));
  const noiseSeed = seed32(deriveSeed(climateSeed64, 'noise'));
  const windSign = ringWindSign(paramSeed);
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const profile = resolveGeneratorClimateProfile(ctx.spec.generator ?? customGen?.id);
  const optBPairs = oneillClimateBandPairCount(ctx.spec);
  const hasCustomProfile =
    profile.tempOffsetC !== 0 || profile.rainScale !== 1 || profile.rainFloorFactor !== 0;
  const isCanonicalRingV1 = customGen === null && optBPairs === 0 && !hasCustomProfile;
  const seaLevelTempC = isCanonicalRingV1
    ? ringSeaLevelTemp(ctx, paramSeed)
    : ringSeaLevelTemp(ctx, paramSeed) + profile.tempOffsetC;

  if (
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.spec.widthM) ||
    ctx.spec.widthM <= 0 ||
    !Number.isFinite(ctx.builderPeriodS) ||
    ctx.builderPeriodS <= 0 ||
    !Number.isFinite(ctx.waterLevelM)
  ) {
    throw new RangeError(
      `ringClimate: invalid geometry/period (C=${ctx.spec.circumferenceM}, W=${ctx.spec.widthM}, period=${ctx.builderPeriodS}, water=${ctx.waterLevelM})`,
    );
  }

  const ns = Math.max(
    GRID_MIN_S,
    Math.min(GRID_MAX_S, ctx.builderPeriodS * GRID_CELLS_PER_BUILDER),
  );
  const nu = GRID_U;
  const cellM = ctx.spec.circumferenceM / ns;

  // Moisture lengths: Earth-like, but on rings whose builder layout is far larger than
  // Earth's continents, the builders water the interiors (return works, 35) so moist air
  // reaches about half a builder cell inland, and never less than one grid cell (the
  // grid cannot place a coast more finely than that).
  const builderCellM = ctx.spec.circumferenceM / ctx.builderPeriodS;
  const rainoutM = Math.max(RAINOUT_LENGTH_M, 0.5 * builderCellM, cellM);
  const rechargeM = rainoutM * (RECHARGE_LENGTH_M / RAINOUT_LENGTH_M);
  const kRow = stepK(cellM, rainoutM, rechargeM);
  const cellUM = ctx.spec.widthM / (nu - 1);
  const rainoutU = Math.max(RAINOUT_LENGTH_M, 0.5 * builderCellM, cellUM);
  const rechargeU = rainoutU * (RECHARGE_LENGTH_M / RAINOUT_LENGTH_M);
  const kU = stepK(cellUM, rainoutU, rechargeU);

  const wasmBuilt = isCanonicalRingV1
    ? tryBuildClimateGridWasm(ctx, ns, nu, windSign, kRow, kU, noiseSeed)
    : null;
  let heightM: Float32Array;
  let rain: Float32Array;
  if (wasmBuilt) {
    heightM = wasmBuilt.heightM;
    rain = wasmBuilt.rain;
  } else {
    heightM = new Float32Array(ns * nu);
    const colIsWindow = optBPairs > 0 ? new Uint8Array(ns) : null;
    if (colIsWindow) {
      for (let i = 0; i < ns; i++) {
        colIsWindow[i] = isOneillOptionBClimateWindow(ctx.spec, i / ns) ? 1 : 0;
      }
    }
    for (let j = 0; j < nu; j++) {
      const uNorm = -1 + (2 * j) / (nu - 1);
      const uAbs = uNorm < 0 ? -uNorm : uNorm;
      const rowOff = j * ns;
      for (let i = 0; i < ns; i++) {
        const sNorm = i / ns;
        if (customGen !== null) {
          const h = customGen.sampleCoarse(ctx, sNorm, uNorm).heightM;
          heightM[rowOff + i] = Number.isFinite(h) ? h : 0;
        } else {
          heightM[rowOff + i] = coarseHeightAt(ctx, sNorm, uNorm, uAbs);
        }
      }
    }

    // On O'Neill Option B cylinders, recessed -8 m glass window strips are dry structural
    // skylights, not evaporating oceans: clamp them above waterLevelM during moisture marching.
    let marchHeights = heightM;
    if (colIsWindow) {
      marchHeights = new Float32Array(heightM);
      const dryFloorM = ctx.waterLevelM + 1;
      for (let j = 0; j < nu; j++) {
        const rowOff = j * ns;
        for (let i = 0; i < ns; i++) {
          if (colIsWindow[i] === 1 && (marchHeights[rowOff + i] as number) <= ctx.waterLevelM) {
            marchHeights[rowOff + i] = dryFloorM;
          }
        }
      }
    }

    rain = new Float32Array(ns * nu);
    const centre = (nu - 1) >> 1;
    const qCentre = new Float64Array(ns);
    for (let j = 0; j < nu; j++) {
      marchRowAt(
        marchHeights,
        windSign,
        ctx.waterLevelM,
        kRow,
        rain,
        j === centre ? qCentre : undefined,
        j * ns,
        ns,
      );
    }
    // Across the ring: each cell keeps the wetter of the two moisture sources.
    for (let i = 0; i < ns; i++) {
      const qC = qCentre[i] as number;
      marchColumnDir(
        marchHeights,
        i,
        ns,
        nu,
        -1,
        qC,
        ctx.waterLevelM,
        kU,
        rain,
        ACROSS_WEIGHT,
        true,
      );
      marchColumnDir(
        marchHeights,
        i,
        ns,
        nu,
        1,
        qC,
        ctx.waterLevelM,
        kU,
        rain,
        ACROSS_WEIGHT,
        true,
      );
    }

    // Air mixes across the ring's width too: blur rows [1, 2, 1] twice (rows clamp at the rims).
    const tmp = new Float32Array(ns * nu);
    blurRowsOnce(rain, tmp, ns, nu);
    blurRowsOnce(tmp, rain, ns, nu);

    if (!isCanonicalRingV1) {
      for (let j = 0; j < nu; j++) {
        const rowOff = j * ns;
        for (let i = 0; i < ns; i++) {
          let r = rain[rowOff + i] as number;
          if (profile.rainFloorFactor > 0 && r < profile.rainFloorFactor) {
            r = profile.rainFloorFactor;
          }
          r *= profile.rainScale;
          if (colIsWindow && colIsWindow[i] === 1) {
            r *= ONEILL_CLIMATE_WINDOW_RAIN_DAMP;
          }
          rain[rowOff + i] = r;
        }
      }
    }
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
  if (wasmBuilt) markActiveClimateGridWasm(out);
  climates.set(ctx, out);
  return out;
}

/** Bilinear read of a grid (wrapping in s, clamped in u). */
function readGrid(g: RingClimate, grid: Float32Array, sNorm: number, uNorm: number): number {
  const x = sNorm * g.ns;
  const y = (clamp(uNorm, -1, 1) + 1) * 0.5 * (g.nu - 1);
  const i0 = Math.floor(x);
  const j0 = Math.max(0, Math.min(g.nu - 2, Math.floor(y)));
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
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec)
  ) {
    throw new RangeError('climateInto: ctx and ctx.spec are required');
  }
  if (!out || typeof out !== 'object' || Array.isArray(out)) {
    throw new RangeError('climateInto: out sample object is required');
  }
  if (!Number.isFinite(sNorm) || !Number.isFinite(uNorm)) {
    throw new RangeError(`climateInto: sNorm=${sNorm} uNorm=${uNorm} must be finite`);
  }
  if (groundM !== undefined && !Number.isFinite(groundM)) {
    throw new RangeError(`climateInto: groundM (${groundM}) must be finite`);
  }
  const g = ringClimate(ctx);
  if (trySampleClimateWasm(g, ctx.waterLevelM, sNorm, uNorm, out, groundM)) {
    return out;
  }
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
    BASE_RAIN_MM * readGrid(g, g.rain, s, u) * dexp(RAIN_NOISE * n + warm),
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
