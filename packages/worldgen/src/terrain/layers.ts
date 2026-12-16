// Pure deterministic world function: layers 1..4 of M1 (plan section 7, design 03).
// Only exact arithmetic and @arcward/detmath: no Math.sin/cos/exp/log/pow/atan2 or **.
import {
  type CoarseSample,
  floorMod,
  type MaterialId,
  TILE_BASE_M,
  TILE_LEVELS,
  WATER_KIND_IDS,
} from '@arcward/core';
import { clamp, dhypot, dsin, smoothstep } from '@arcward/detmath';
import { fbm2, ridged2 } from '@arcward/noise';
import {
  BUILDER_HEIGHT_SCALE_M,
  createProvinceBlend,
  evalBuilderRaw,
  LOCAL_CELL0_M,
  LOCAL_GAIN,
  LOCAL_TILES_PER_CELL0,
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceInto,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { GULLY_DEPTH_M } from '../water/carve/streams.ts';
import { carvePoint, type WaterInfo } from '../water/carve/valley.ts';
import { evalLocalWeightedTs } from './local-noise-ts.ts';
import { evalBaseHeightV2Normalised, resolveTerrainVersion } from './v2.ts';
import { evalBaseHeightBatchWasm, evalBaseHeightScalarWasm } from './wasm/scalar-runtime.ts';

const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const INV_TILE_BASE = 1 / TILE_BASE_M; // 2^-6, exact
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0; // 2^-6, exact
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M; // 2^-12, exact

const RIM_START = 0.78;
const RIM_BASE_HEIGHT_M = 2600;
const RIM_MOD_HEIGHT_M = 600;

// Precomputed total weight sum of all TERRAIN_OCTAVES octaves (exact arithmetic, no Math.pow).
const TOTAL_OCTAVE_NORM = (() => {
  let norm = 0;
  let amp = 1;
  for (let i = 0; i < TERRAIN_OCTAVES; i++) {
    norm += amp;
    amp *= LOCAL_GAIN;
  }
  return norm;
})();

// Module-level transient scratch for allocation-free per-sample province blending & normalisation.
const scratchBlend = createProvinceBlend();
const normCoord = { ts0: 0, s: 0 };

const posFinite = (n: number): boolean => Number.isFinite(n) && n > 0;

function assertValidContext(ctx: RingContext): void {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !posFinite(ctx.tilesAround0) ||
    !posFinite(ctx.invTilesAround0) ||
    !posFinite(ctx.invHalfWidthM)
  ) {
    throw new RangeError('terrain: invalid or degenerate RingContext');
  }
}

function normaliseTsS(ctx: RingContext, ts0: number, s: number): void {
  assertValidContext(ctx);
  const tilesAround0 = ctx.tilesAround0;
  let nTs0 = Number.isFinite(ts0) ? ts0 : 0;
  let nS = Number.isFinite(s) ? s : 0;
  if (nS < 0 || nS >= TILE_BASE_M) {
    let carry = Math.floor(nS / TILE_BASE_M);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0) nS = 0;
    if (carry < 0 || carry >= tilesAround0) carry = floorMod(carry, tilesAround0);
    if (nTs0 < 0 || nTs0 >= tilesAround0) nTs0 = floorMod(nTs0, tilesAround0);
    nTs0 += carry;
  }
  if (nTs0 < 0 || nTs0 >= tilesAround0) nTs0 = floorMod(nTs0, tilesAround0);
  normCoord.ts0 = nTs0;
  normCoord.s = nS;
}

/**
 * Tile levels whose octave count is at least this get the small gullies (levels 0 to 2, at
 * most 4 m between samples); coarser samples would only alias them.
 */
export const GULLY_MIN_OCTAVES = TERRAIN_OCTAVES - 2;

/** Number of local terrain octaves evaluated for a tile of `level` (0..12: 12 down to 0). */
export function octavesForLevel(level: number): number {
  if (Number.isNaN(level)) return 0;
  const o = TERRAIN_OCTAVES - Math.floor(level);
  if (o < 0) return 0;
  if (o > TERRAIN_OCTAVES) return TERRAIN_OCTAVES;
  return o;
}

/**
 * Exact upper bound on the height difference between `coarseLevel` and `fineLevel`
 * (default 0, full detail) from the omitted local terrain octaves, in metres.
 */
export function omittedOctaveBound(ctx: RingContext, coarseLevel: number, fineLevel = 0): number {
  assertValidContext(ctx);
  const start = octavesForLevel(coarseLevel);
  const end = octavesForLevel(fineLevel);
  if (end <= start) return 0;
  let amp = 1;
  for (let i = 0; i < start; i++) amp *= LOCAL_GAIN;
  let omitted = 0;
  for (let i = start; i < end; i++) {
    omitted += amp;
    amp *= LOCAL_GAIN;
  }
  const maxTerrace = posFinite(ctx.maxTerraceDisplacementM) ? ctx.maxTerraceDisplacementM : 0;
  const maxAmp = posFinite(ctx.maxProvinceAmplitudeM) ? ctx.maxProvinceAmplitudeM : 0;
  const terraceMargin = start === 0 ? maxTerrace : 0;
  // Carving to the water changes the ground with slope at most 1 in the base height, so it
  // keeps this bound, except the gullies, which only fine levels draw.
  const gullyMargin = start < GULLY_MIN_OCTAVES && end >= GULLY_MIN_OCTAVES ? GULLY_DEPTH_M : 0;
  const norm = (resolveTerrainVersion(ctx) === 2 ? 1.15 : 1) * (omitted / TOTAL_OCTAVE_NORM);
  return maxAmp * norm + terraceMargin + gullyMargin;
}

/** Row-invariant quadratic rim blend weight for `|uNorm|`. */
export function evalRimScale(uAbs: number): number {
  if (!(uAbs > RIM_START)) return 0;
  if (!Number.isFinite(uAbs)) return 1;
  const rimT = smoothstep(RIM_START, 1.0, uAbs);
  return rimT * rimT;
}

/** Layer 3: rising spill mountains of returned sediment near the rim walls (|uNorm| -> 1). */
export function evalRimHeight(uAbs: number, builderRaw: number): number {
  const scale = evalRimScale(uAbs);
  if (scale === 0) return 0;
  const clamped = Number.isFinite(builderRaw) ? clamp(builderRaw, -1, 1) : 0;
  return scale * (RIM_BASE_HEIGHT_M + RIM_MOD_HEIGHT_M * clamped);
}

/** Snowline elevation in metres for a given normalised across-ring distance `|uNorm|` in [0, 1]. */
export function snowLineForUAbs(uAbs: number): number {
  if (!Number.isFinite(uAbs)) return uAbs === Number.POSITIVE_INFINITY ? 650 : 1100;
  return 1100 - 450 * smoothstep(0.75, 1.0, uAbs);
}

/** Classify M1 surface material using a precomputed row snowline elevation. */
export function classifyMaterialAtSnowLine(
  ctx: RingContext,
  heightM: number,
  slope: number,
  snowLineM: number,
  waterSurfaceM = Number.NaN,
): MaterialId {
  const ids = ctx.materialIds;
  if (!Number.isFinite(heightM)) return ids.water;
  if (heightM <= ctx.waterLevelM || heightM < waterSurfaceM) return ids.water;
  if (!Number.isFinite(slope)) return ids.rock;
  if (ctx.foundationBandM > 0 && heightM <= ctx.foundationBandM && (slope < 0.05 || slope > 1.4)) {
    return ids.foundation;
  }
  if (heightM >= snowLineM && slope < 1.15) return ids.snow;
  if (slope >= 0.55 || heightM >= 700) return ids.rock;
  if (heightM <= 18 && slope < 0.35) return ids.sand;
  return ids.grass;
}

/**
 * Classify M1 surface material from height (m), rise/run slope, and |uNorm| in [0, 1].
 * `waterSurfaceM` is the local water surface (rivers, lakes), NaN where there is none.
 */
export function classifyMaterial(
  ctx: RingContext,
  heightM: number,
  slope: number,
  uAbs: number,
  waterSurfaceM = Number.NaN,
): MaterialId {
  return classifyMaterialAtSnowLine(ctx, heightM, slope, snowLineForUAbs(uAbs), waterSurfaceM);
}

/**
 * Fast-path base height for coarse (`octaveEnd <= 0`) rows using hoisted column `xB`
 * and row `yB` / `bands` / `rimScale` terms; bit-exact with `evalBaseHeightNormalised`.
 */
export function evalCoarseBaseAtHoisted(
  ctx: RingContext,
  xB: number,
  yB: number,
  bands: number,
  rimScale: number,
): number {
  const builderRaw = fbm2(ctx.builderSeed, xB, yB, ctx.builderOctaves) + bands;
  const macroH = (builderRaw - ctx.builderSeaOffset) * BUILDER_HEIGHT_SCALE_M;
  if (rimScale === 0) return macroH;
  const clamped = clamp(builderRaw, -1, 1);
  return macroH + rimScale * (RIM_BASE_HEIGHT_M + RIM_MOD_HEIGHT_M * clamped);
}

/**
 * Ground elevation in metres at an already-normalised coordinate (`ts0` integer in
 * `[0, tilesAround0)`, `s` in `[0, 64)`), stopping local terrain at `octaveEnd` octaves
 * (`0..TERRAIN_OCTAVES`), carved to the rivers and lakes (task worldgen-water-carve).
 */
export function evalHeightNormalised(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaveEnd: number,
): number {
  const base = evalBaseHeightNormalised(ctx, ts0, s, u, octaveEnd);
  return carvePoint(ctx, ts0, s, u, base, octaveEnd >= GULLY_MIN_OCTAVES, null);
}

const scratchProvV2 = {
  amp: 0,
  ridgeW: 0,
  count: 0,
  weights: scratchBlend.weights,
  styleIndices: scratchBlend.styleIndices,
};

function sampleProvinceV2(ctx: RingContext, sNorm: number, uNorm: number): typeof scratchProvV2 {
  sampleProvinceInto(ctx, sNorm, uNorm, scratchBlend);
  scratchProvV2.amp = scratchBlend.heightAmplitudeM;
  scratchProvV2.ridgeW = scratchBlend.ridgeWeight;
  scratchProvV2.count = scratchBlend.count;
  return scratchProvV2;
}

/**
 * As `evalHeightNormalised`, without the carving: the ground the water network is grown on
 * (rivers first, terrain to fit). Allocates nothing; uses the synchronous WAT scalar kernel
 * when available and falls back to `evalBaseHeightNormalisedTs`.
 */
export function evalBaseHeightNormalised(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaveEnd: number,
): number {
  if (resolveTerrainVersion(ctx) === 2) {
    assertValidContext(ctx);
    return evalBaseHeightV2Normalised(ctx, ts0, s, u, octaveEnd, evalRimHeight, sampleProvinceV2);
  }
  const wasmH = evalBaseHeightScalarWasm(ctx, ts0, s, u, octaveEnd);
  if (wasmH !== null) return wasmH;
  return evalBaseHeightNormalisedTs(ctx, ts0, s, u, octaveEnd);
}

function isFusedLocalCommon(ctx: RingContext, octaveEnd: number): boolean {
  return (
    octaveEnd > 0 &&
    octaveEnd <= TERRAIN_OCTAVES &&
    Number.isInteger(octaveEnd) &&
    Number.isInteger(ctx.localPeriodS) &&
    ctx.localPeriodS > 0 &&
    Boolean(ctx.localOctaves) &&
    ctx.localOctaves.octaves === TERRAIN_OCTAVES &&
    ctx.localOctaves.gain === LOCAL_GAIN &&
    ctx.localOctaves.firstPeriodY === 0
  );
}

function evalV1Local(
  ctx: RingContext,
  xL: number,
  yL: number,
  startOct: number,
  endOct: number,
  useFused: boolean,
): number {
  const ridgeW = scratchBlend.ridgeWeight;
  if (useFused) {
    return evalLocalWeightedTs(
      ctx.fbmSeed,
      ctx.ridgedSeed,
      xL,
      yL,
      ctx.localPeriodS,
      startOct,
      endOct,
      ridgeW,
    );
  }
  const fbmVal = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, startOct, endOct);
  const ridgedVal =
    ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, startOct, endOct) : 0;
  return (1 - ridgeW) * fbmVal + ridgeW * ridgedVal;
}

function evalMacroAndRim(ctx: RingContext, sNorm: number, uNorm: number, uAbs: number): number {
  const builderRaw = evalBuilderRaw(
    ctx.builderSeed,
    ctx.builderPeriodS,
    ctx.builderSkew,
    ctx.builderBandPhase,
    ctx.builderBandAmp,
    ctx.builderOctaves,
    sNorm,
    uNorm,
  );
  return (
    (builderRaw - ctx.builderSeaOffset) * BUILDER_HEIGHT_SCALE_M + evalRimHeight(uAbs, builderRaw)
  );
}

function evalBaseHeightV1Point(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaveEnd: number,
  fusedCommon: boolean,
): number {
  const ts0Safe = Number.isFinite(ts0) ? ts0 : 0;
  const sSafe = Number.isFinite(s) ? s : 0;
  const uSafe = Number.isFinite(u) ? u : 0;
  const tilePosS = ts0Safe + sSafe * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  const uNorm = uSafe * ctx.invHalfWidthM;
  const macroRimH = evalMacroAndRim(ctx, sNorm, uNorm, uNorm < 0 ? -uNorm : uNorm);
  if (octaveEnd <= 0) return macroRimH;

  sampleProvinceInto(ctx, sNorm, uNorm, scratchBlend);
  const amp = scratchBlend.heightAmplitudeM;
  let xL = tilePosS * INV_LOCAL_TILES;
  if (xL >= ctx.localPeriodS) xL = 0;
  const yL = uSafe * INV_LOCAL_CELL0;
  const { provinceStyles: styles } = ctx;
  const { count, weights, styleIndices } = scratchBlend;
  let hasTerrace = false;
  for (let i = 0; i < count; i++) {
    const style = styles[styleIndices[i] as number] as ProvinceStyleEntry | undefined;
    if (style && style.terraceStepM > 0) {
      hasTerrace = true;
      break;
    }
  }
  const useFused = fusedCommon && Math.abs(uSafe) < 1e9;
  if (!hasTerrace) return macroRimH + amp * evalV1Local(ctx, xL, yL, 0, octaveEnd, useFused);
  const baseH = macroRimH + amp * evalV1Local(ctx, xL, yL, 0, 1, useFused);
  let terraceDelta = 0;
  for (let i = 0; i < count; i++) {
    const step = (styles[styleIndices[i] as number] as ProvinceStyleEntry | undefined)
      ?.terraceStepM;
    if (step && step > 0) {
      terraceDelta +=
        (weights[i] as number) *
        (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step));
    }
  }
  if (octaveEnd <= 1) return baseH + terraceDelta;
  return baseH + terraceDelta + amp * evalV1Local(ctx, xL, yL, 1, octaveEnd, useFused);
}

/** Pure-TypeScript reference implementation of `evalBaseHeightNormalised`. */
export function evalBaseHeightNormalisedTs(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  octaveEnd: number,
): number {
  assertValidContext(ctx);
  if (resolveTerrainVersion(ctx) === 2) {
    return evalBaseHeightV2Normalised(ctx, ts0, s, u, octaveEnd, evalRimHeight, sampleProvinceV2);
  }
  return evalBaseHeightV1Point(ctx, ts0, s, u, octaveEnd, isFusedLocalCommon(ctx, octaveEnd));
}

/** Pure-TypeScript batch fallback for `evalBaseHeightsInto`, hoisting context validation & invariants. */
export function evalBaseHeightsIntoTs<T extends Float64Array | number[]>(
  ctx: RingContext,
  ts0s: ArrayLike<number>,
  ss: ArrayLike<number>,
  us: ArrayLike<number>,
  count: number,
  octaveEnd: number,
  out: T,
): T {
  assertValidContext(ctx);
  const n = count > 0 ? Math.min(Math.floor(count), ts0s.length, ss.length, us.length) : 0;
  if (n <= 0) return out;
  const isV2 = resolveTerrainVersion(ctx) === 2;
  const fused = isV2 ? false : isFusedLocalCommon(ctx, octaveEnd);
  for (let i = 0; i < n; i++) {
    const t = ts0s[i] as number;
    const s = ss[i] as number;
    const u = us[i] as number;
    out[i] = isV2
      ? evalBaseHeightV2Normalised(ctx, t, s, u, octaveEnd, evalRimHeight, sampleProvinceV2)
      : evalBaseHeightV1Point(ctx, t, s, u, octaveEnd, fused);
  }
  return out;
}

/**
 * Batch `evalBaseHeightNormalised` into `out[0..count-1]` using synchronous chunked WASM
 * when available (`v1`) and `evalBaseHeightsIntoTs` for `v2` or non-WASM runtimes.
 */
export function evalBaseHeightsInto<T extends Float64Array | number[]>(
  ctx: RingContext,
  ts0s: ArrayLike<number>,
  ss: ArrayLike<number>,
  us: ArrayLike<number>,
  count: number,
  octaveEnd: number,
  out: T,
): T {
  if (
    resolveTerrainVersion(ctx) !== 2 &&
    evalBaseHeightBatchWasm(ctx, ts0s, ss, us, count, octaveEnd, out)
  ) {
    return out;
  }
  return evalBaseHeightsIntoTs(ctx, ts0s, ss, us, count, octaveEnd, out);
}

/**
 * Full-detail ground height in metres above sea level (datum = 0 m), without river/lake
 * carving. Dispatches to the active pluggable `WorldGenerator` when `ctx.spec` is non-default.
 * Allocates nothing and never builds province water networks; equals `heightAt` away from
 * carved water features.
 */
export function baseHeightAt(ctx: RingContext, ts0: number, s: number, u: number): number {
  const custom = ctx && typeof ctx === 'object' ? resolveNonDefaultGenerator(ctx.spec) : null;
  if (custom) return custom.heightAt(ctx, ts0, s, u);
  normaliseTsS(ctx, ts0, s);
  const uSafe = Number.isFinite(u) ? u : 0;
  return evalBaseHeightNormalised(ctx, normCoord.ts0, normCoord.s, uSafe, TERRAIN_OCTAVES);
}

/** Non-dispatching canonical `ring-v1` height query (used by `ringV1Generator` to prevent recursion). */
export function ringV1HeightAt(ctx: RingContext, ts0: number, s: number, u: number): number {
  normaliseTsS(ctx, ts0, s);
  const uSafe = Number.isFinite(u) ? u : 0;
  return evalHeightNormalised(ctx, normCoord.ts0, normCoord.s, uSafe, TERRAIN_OCTAVES);
}

/**
 * Full-detail ground height in metres above sea level (datum = 0 m).
 * Dispatches to the active pluggable `WorldGenerator` when `ctx.spec` is non-default.
 * `Math.fround(heightAt(ctx, ts0, s, u))` equals the level-0 tile sample bit for bit.
 */
export function heightAt(ctx: RingContext, ts0: number, s: number, u: number): number {
  const custom = ctx && typeof ctx === 'object' ? resolveNonDefaultGenerator(ctx.spec) : null;
  if (custom) return custom.heightAt(ctx, ts0, s, u);
  return ringV1HeightAt(ctx, ts0, s, u);
}

const scratchInfo: WaterInfo = { kind: 0, surfaceM: Number.NaN, flowS: 0, flowU: 0 };

/**
 * Full-detail ground height at `(ts0, s, u)` (any s; normalised here), with the water there
 * written to `info` (kind id, surface, flow), judged against that ground.
 */
export function groundAndWaterAt(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  info: WaterInfo,
): number {
  const custom = ctx && typeof ctx === 'object' ? resolveNonDefaultGenerator(ctx.spec) : null;
  if (custom) {
    const h = custom.heightAt(ctx, ts0, s, u);
    if (info && !custom.waterAt?.(ctx, ts0, s, u, h, info)) {
      // Recessed structural glass strips (e.g. O'Neill Option B at -8 m) sit below waterLevelM
      // with materialIds.foundation and must remain dry (no phantom sea / swim physics).
      if (
        Number.isFinite(h) &&
        h < ctx.waterLevelM &&
        custom.materialAt(ctx, ts0, s, u, h) !== ctx.materialIds.foundation
      ) {
        info.kind = WATER_KIND_IDS.sea;
        info.surfaceM = ctx.waterLevelM;
      } else {
        info.kind = WATER_KIND_IDS.none;
        info.surfaceM = Number.NaN;
      }
      info.flowS = 0;
      info.flowU = 0;
    }
    return h;
  }
  normaliseTsS(ctx, ts0, s);
  const uSafe = Number.isFinite(u) ? u : 0;
  const base = evalBaseHeightNormalised(ctx, normCoord.ts0, normCoord.s, uSafe, TERRAIN_OCTAVES);
  return carvePoint(ctx, normCoord.ts0, normCoord.s, uSafe, base, true, info ?? null);
}

/** Non-dispatching canonical `ring-v1` material query (used by `ringV1Generator`). */
export function ringV1MaterialAt(ctx: RingContext, ts0: number, s: number, u: number): MaterialId {
  normaliseTsS(ctx, ts0, s);
  const nTs0 = normCoord.ts0;
  const nS = normCoord.s;
  const uSafe = Number.isFinite(u) ? u : 0;
  const h = groundAndWaterAt(ctx, nTs0, nS, uSafe, scratchInfo);
  const surface = scratchInfo.surfaceM;
  const uAbs = Math.abs(uSafe * ctx.invHalfWidthM);
  if (h <= ctx.waterLevelM || h < surface) return ctx.materialIds.water;
  const dhds =
    (ringV1HeightAt(ctx, nTs0, nS + 1, uSafe) - ringV1HeightAt(ctx, nTs0, nS - 1, uSafe)) * 0.5;
  const dhdu =
    (ringV1HeightAt(ctx, nTs0, nS, uSafe + 1) - ringV1HeightAt(ctx, nTs0, nS, uSafe - 1)) * 0.5;
  const sq = dhds * dhds + dhdu * dhdu;
  const slope = Number.isFinite(sq) ? Math.sqrt(sq) : dhypot(dhds, dhdu);
  return classifyMaterial(ctx, h, slope, uAbs, surface);
}

/**
 * Evaluate full-detail surface material at `(ts0, s, u)` using a 1 m central-difference
 * slope matching level-0 tiles. Dispatches to the active pluggable `WorldGenerator`.
 */
export function materialAt(ctx: RingContext, ts0: number, s: number, u: number): MaterialId {
  const custom = ctx && typeof ctx === 'object' ? resolveNonDefaultGenerator(ctx.spec) : null;
  if (custom) return custom.materialAt(ctx, ts0, s, u);
  return ringV1MaterialAt(ctx, ts0, s, u);
}

/** Non-dispatching canonical `ring-v1` coarse sample (used by `ringV1Generator` & overview TS fallback). */
export function ringV1SampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  assertValidContext(ctx);
  const sIn = Number.isFinite(sNorm) ? sNorm : 0;
  const uIn = Number.isFinite(uNorm) ? uNorm : 0;
  const sWrap = sIn >= 0 && sIn < 1 ? sIn : floorMod(sIn, 1);
  const uAbs = uIn < 0 ? -uIn : uIn;
  const heightM = evalMacroAndRim(ctx, sWrap, uIn, uAbs);

  sampleProvinceInto(ctx, sWrap, uIn, scratchBlend);

  const rimSlope = uAbs > RIM_START ? smoothstep(RIM_START, 1.0, uAbs) * 0.45 : 0;
  const matId = classifyMaterial(ctx, heightM, rimSlope, uAbs);
  const mat = ctx.materialsById[matId];
  const base = mat ? mat.baseColorRGB : ([0.5, 0.5, 0.5] as const);

  let dr = 0;
  let dg = 0;
  let db = 0;
  const styles = ctx.provinceStyles;
  const count = scratchBlend.count;
  const weights = scratchBlend.weights;
  const styleIndices = scratchBlend.styleIndices;
  for (let i = 0; i < count; i++) {
    const w = weights[i] as number;
    const entry = styles[styleIndices[i] as number] as ProvinceStyleEntry | undefined;
    if (!entry) continue;
    const oR = entry.offsetR[matId];
    const oG = entry.offsetG[matId];
    const oB = entry.offsetB[matId];
    if (oR !== undefined) dr += w * oR;
    if (oG !== undefined) dg += w * oG;
    if (oB !== undefined) db += w * oB;
  }

  return {
    heightM,
    albedo: [clamp(base[0] + dr, 0, 1), clamp(base[1] + dg, 0, 1), clamp(base[2] + db, 0, 1)],
    water: heightM <= ctx.waterLevelM,
    material: matId,
  };
}

/**
 * Low-detail world function for the arch in the sky and whole-ring overview maps.
 * Dispatches to the active pluggable `WorldGenerator` when `ctx.spec` is non-default.
 *
 * - `sNorm`: normalised position round the ring in `[0, 1)` (wraps modulo 1).
 * - `uNorm`: normalised position across the ring in `[-1, 1]` (`0` on the centre line,
 *   `-1` at `-W/2` rim, `+1` at `+W/2` rim).
 */
export function sampleCoarse(ctx: RingContext, sNorm: number, uNorm: number): CoarseSample {
  const custom = ctx && typeof ctx === 'object' ? resolveNonDefaultGenerator(ctx.spec) : null;
  if (custom) return custom.sampleCoarse(ctx, sNorm, uNorm);
  return ringV1SampleCoarse(ctx, sNorm, uNorm);
}

/** Validate a TileKey's level is in [0, TILE_LEVELS). */
export function assertTileLevel(level: number): void {
  if (!Number.isInteger(level) || level < 0 || level >= TILE_LEVELS) {
    throw new RangeError(`tile level ${level} out of range [0, ${TILE_LEVELS})`);
  }
}
