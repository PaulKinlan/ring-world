// Topopolis cylinder generator (`'topopolis-v1'`, design 36): a very long, narrow closed habitat
// whose interior is crossed lengthwise by four meandering rivers and closed at both ends by
// mountain barriers. Pure deterministic math via @arcward/detmath + @arcward/noise.
// The four river courses stay in fixed circumferential lanes (`1 / 4` of the circumference
// apart) and swing less than half the lane spacing, so they never cross.
import {
  floorMod,
  type MaterialId,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  WATER_KIND_IDS,
} from '@arcward/core';
import { clamp, dcos, dsin, smoothstep } from '@arcward/detmath';
import { fbm2, ridged2 } from '@arcward/noise';
import {
  LOCAL_CELL0_M,
  type RingContext,
  SEA_LEVEL_M,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { assertTileLevel, octavesForLevel } from '../terrain/layers.ts';
import type { WaterInfo } from '../water/carve/valley.ts';
import { createCylinderGenerator } from './cylinder-generator.ts';
import type { WorldGenerator } from './types.ts';
import { getOneillTileRuntime, sumOctaveNorm, wrapBaseTileS0 } from './wasm/runtime.ts';

const TWO_PI = 2 * Math.PI;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const RIVER_COUNT = 4;
/** Number of counter-flowing longitudinal river lanes in a topopolis cylinder. */
export const TOPOPOLIS_RIVER_COUNT = RIVER_COUNT;
/** Peak circumferential swing of a river centre line, in circumference fractions. Below `1 / (2 * RIVER_COUNT)` so lanes never meet. */
const MEANDER_SWING = 0.08;
/** Axial distance over which a river completes one meander, as a multiple of the circumference. */
const MEANDER_WAVELENGTHS_PER_CIRC = 1.5;
/** Fraction of the half length where the end mountain barriers start to rise. */
const BARRIER_START = 0.9;
/** Normalised axial fraction `|uNorm|` where the barrier mountain rings begin rising. */
export const TOPOPOLIS_BARRIER_START = BARRIER_START;
const RIVER_HALF_WIDTH = 0.012;
const RIVER_BANK = 0.03;
const TRANSFER_HALF_AXIAL_M = 120;
const BASE_AXIAL_FLOW_MS = 1.8;
const GORGE_SURGE_DELTA_MS = 1.1;
const TRANSFER_LATERAL_MS = 3.8;
/** River bed depth below the land surface, in relief amplitudes: deep enough that every bed lies below sea level. */
const RIVER_DEPTH_AMPS = 2;
const DEFAULT_RADIUS_M = 88_658;

/** Deterministic river lane & transfer spillway geometry sample for a cylindrical coordinate. */
export interface TopopolisRiverLaneSample {
  readonly lane: number;
  readonly centreNorm: number;
  readonly signedOffsetNorm: number;
  readonly distNorm: number;
  readonly inChannel: boolean;
  readonly inTransfer: boolean;
  readonly bankFactor: number;
  readonly barrierT: number;
  /** `+1` for foreward-flowing lanes (`0, 2`), `-1` for aftward-flowing lanes (`1, 3`). */
  readonly flowSign: 1 | -1;
}

function reliefAmplitudeM(ctx: RingContext): number {
  const r =
    Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : DEFAULT_RADIUS_M;
  return clamp(r * 0.0012, 60, 400);
}

function barrierPeakM(ctx: RingContext): number {
  const r =
    Number.isFinite(ctx.spec.radiusM) && ctx.spec.radiusM > 0 ? ctx.spec.radiusM : DEFAULT_RADIUS_M;
  return clamp(r * 0.02, 600, 4_000);
}

/** Circumferential centre (fraction of the circumference, `[0, 1)`) of river `k` at axial offset `uM`. */
function riverCentre(ctx: RingContext, k: number, uM: number): number {
  const wavelengthM = ctx.spec.circumferenceM * MEANDER_WAVELENGTHS_PER_CIRC;
  const phase = (uM / wavelengthM) * TWO_PI + ctx.builderBandPhase + k * 1.7;
  return (k + 0.5) / RIVER_COUNT + MEANDER_SWING * dsin(phase);
}

/** Wrapped circumferential lane centre in `[0, 1)` for lane index `0..3` at axial offset `uM`. */
export function topopolisRiverCentreNorm(ctx: RingContext, lane: number, uM: number): number {
  const k = floorMod(Math.floor(lane), RIVER_COUNT);
  return floorMod(riverCentre(ctx, k, uM), 1);
}

/** Circular distance (circumference fraction) from `sNorm` to the nearest river centre line at `uM`. */
function nearestRiverDistance(ctx: RingContext, sNorm: number, uM: number): number {
  let best = 1;
  for (let k = 0; k < RIVER_COUNT; k++) {
    const d = Math.abs(floorMod(sNorm - riverCentre(ctx, k, uM) + 0.5, 1) - 0.5);
    if (d < best) best = d;
  }
  return best;
}

/** Samples nearest lane geometry, barrier fade, and transfer spillway proximity at `(sNorm, uM)`. */
export function topopolisRiverLaneSample(
  ctx: RingContext,
  sNorm: number,
  uM: number,
): TopopolisRiverLaneSample {
  const wrappedS = floorMod(Number.isFinite(sNorm) ? sNorm : 0, 1);
  const safeU = Number.isFinite(uM) ? uM : 0;
  let bestLane = 0;
  let bestCentre = 0;
  let bestSigned = 0;
  let bestDist = 1;
  for (let k = 0; k < RIVER_COUNT; k++) {
    const c = riverCentre(ctx, k, safeU);
    const signed = floorMod(wrappedS - c + 0.5, 1) - 0.5;
    const dist = Math.abs(signed);
    if (dist < bestDist) {
      bestDist = dist;
      bestSigned = signed;
      bestCentre = floorMod(c, 1);
      bestLane = k;
    }
  }
  const absU = Math.abs(clamp(safeU * ctx.invHalfWidthM, -1, 1));
  const barrierT = smoothstep(BARRIER_START, 1.0, absU);
  const inChannel = bestDist < RIVER_HALF_WIDTH + RIVER_BANK && barrierT < 0.99;
  const bankFactor = clamp((bestDist - RIVER_HALF_WIDTH) / RIVER_BANK, 0, 1);
  const transferPitchM = Math.max(4 * TRANSFER_HALF_AXIAL_M, ctx.spec.circumferenceM * 0.5);
  const pairOffset = bestLane >= 2 ? 0.375 : 0.125;
  const stationIdx = Math.round(safeU / transferPitchM - pairOffset);
  const stationU = (stationIdx + pairOffset) * transferPitchM;
  const inTransfer =
    inChannel && absU < BARRIER_START - 0.05 && Math.abs(safeU - stationU) <= TRANSFER_HALF_AXIAL_M;
  return {
    lane: bestLane,
    centreNorm: bestCentre,
    signedOffsetNorm: bestSigned,
    distNorm: bestDist,
    inChannel,
    inTransfer,
    bankFactor,
    barrierT,
    flowSign: bestLane % 2 === 0 ? 1 : -1,
  };
}

function evalTopopolisHeight(ctx: RingContext, sAbsM: number, uM: number, octaves: number): number {
  const c = ctx.spec.circumferenceM;
  const sWrapM = floorMod(sAbsM, c);
  const sNorm = sWrapM / c;
  const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
  const absU = Math.abs(uNorm);
  const amp = reliefAmplitudeM(ctx);

  // Rolling interior land kept above sea level (the lowest hill still sits above it), with macro
  // variation periodic around the circumference.
  const macro = fbm2(ctx.builderSeed, sNorm * ctx.builderPeriodS, uNorm * 6.0, ctx.builderOctaves);
  let h = (0.75 + macro * 0.3) * amp;

  let localH = 0;
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  if (safeOct > 0) {
    const lx = sWrapM * INV_LOCAL_CELL0;
    const ly = uM * INV_LOCAL_CELL0;
    const localOct =
      safeOct === TERRAIN_OCTAVES
        ? ctx.localOctaves
        : {
            octaves: safeOct,
            lacunarity: ctx.localOctaves.lacunarity,
            gain: ctx.localOctaves.gain,
            firstPeriodX: ctx.localOctaves.firstPeriodX,
            firstPeriodY: 0,
          };
    const hills = fbm2(ctx.fbmSeed, lx, ly, localOct);
    const ridges = ridged2(ctx.ridgedSeed, lx, ly, localOct) - 0.35;
    localH = (hills * 0.72 + ridges * 0.28) * amp * 0.4;
  }

  // Rivers fade out under the end barriers so every channel ends against the mountains. Local
  // relief is damped inside the channel so a bank falls to the bed in one step and a river never
  // breaks into separate pools.
  const barrierT = smoothstep(BARRIER_START, 1.0, absU);
  const riverD = nearestRiverDistance(ctx, sNorm, uM);
  const channel = 1 - smoothstep(RIVER_HALF_WIDTH, RIVER_HALF_WIDTH + RIVER_BANK, riverD);
  h += localH * (1 - channel);
  h -= channel * (1 - barrierT) * RIVER_DEPTH_AMPS * amp;

  // Mountain barriers closing both ends.
  h += barrierT * barrierPeakM(ctx) * (0.7 + 0.3 * clamp(macro + 0.5, 0, 1));
  return h;
}

function classifyTopopolisMaterial(ctx: RingContext, heightM: number, uNorm: number): MaterialId {
  const ids = ctx.materialIds;
  if (heightM <= SEA_LEVEL_M) return ids.water;
  const amp = reliefAmplitudeM(ctx);
  if (heightM < 3.5) return ids.sand;
  const peak = barrierPeakM(ctx);
  if (Math.abs(uNorm) > BARRIER_START && heightM > peak * 0.85) return ids.snow;
  if (Math.abs(uNorm) > BARRIER_START || heightM > amp * 1.4) return ids.rock;
  return ids.grass;
}

/** Same as `@arcward/noise` `clampUnit` (the final step of `fbm2` / `ridged2`). */
function clampUnit(v: number): number {
  // biome-ignore lint/complexity/useMathMinMax: must match @arcward/noise clampUnit bit-for-bit (NaN passes)
  return v < -1 ? -1 : v > 1 ? 1 : v;
}

/**
 * `floorMod(v, 1)` without the float `%` (fmod) for the `(-1, 2)` range river distances use:
 * `v % 1` is exactly `v` on `(0, 1)` and exactly `v - 1` on `[1, 2)` (Sterbenz), and negative
 * inputs take the same `r + 1` wrap as `floorMod`. Anything else defers to `floorMod`.
 */
function floorModUnit(v: number): number {
  if (v >= 1) return v < 2 ? v - 1 : floorMod(v, 1);
  if (v > 0) return v;
  if (v === 0) return 0;
  if (v > -1) {
    const wrapped = v + 1;
    return wrapped >= 1 ? 0 : wrapped;
  }
  return floorMod(v, 1);
}

const COL_S_NORM = new Float64Array(TILE_HEIGHT_SAMPLES);
const ROW_RIVER_CENTRE = new Float64Array(RIVER_COUNT);

/**
 * WASM-accelerated tile path (#5111). The macro `fbm2` and local `fbm2` / `ridged2` octave sums
 * (all but a few percent of the per-sample cost) run in the shared 0-ULP O'Neill cylinder noise
 * kernel, which takes exactly the same `RingContext` octaves and periodic coordinates; the river,
 * barrier and material combine stays in TypeScript with the four river centres computed once per
 * row. Every operation mirrors `evalTopopolisHeight` in the same order, so heights are bit-identical
 * to the pure-TypeScript path. Returns `null` (caller falls back) when WebAssembly is unavailable.
 */
function topopolisGenerateTileWasm(
  ctx: RingContext,
  key: TileKey,
  step: number,
  octaves: number,
  baseSM: number,
  baseUM: number,
): TileData | null {
  const safeOct = Math.max(0, Math.min(TERRAIN_OCTAVES, Math.floor(octaves)));
  // The TS path uses `ctx.localOctaves` itself at full detail; the kernel needs its octave count.
  if (safeOct === TERRAIN_OCTAVES && ctx.localOctaves.octaves !== TERRAIN_OCTAVES) return null;
  const rt = Math.abs(baseUM) < 1e14 ? getOneillTileRuntime(ctx, safeOct) : null;
  if (rt === null) return null;

  const c = ctx.spec.circumferenceM;
  const amp = reliefAmplitudeM(ctx);
  const peak = barrierPeakM(ctx);
  const builderNorm = sumOctaveNorm(ctx.builderOctaves, ctx.builderOctaves.octaves);
  const localNorm = safeOct > 0 ? sumOctaveNorm(ctx.localOctaves, safeOct) : 1;

  // No window columns, shoulders or edge classes: every sample gets full macro + local noise.
  rt.colWin.fill(0);
  rt.colEdgeClass.fill(0);
  rt.colShoulderT.fill(-1);
  rt.colStreamB.fill(0);
  for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
    const sWrapM = floorMod(baseSM + (col - 1) * step, c);
    const sNorm = sWrapM / c;
    COL_S_NORM[col] = sNorm;
    rt.colMacroX[col] = sNorm * ctx.builderPeriodS;
    rt.colLx[col] = sWrapM * INV_LOCAL_CELL0;
  }
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    rt.rowUNorm[row] = uNorm;
    rt.rowMacroY[row] = uNorm * 6.0;
    rt.rowLy[row] = uM * INV_LOCAL_CELL0;
    rt.rowBaseH[row] = 0;
    rt.rowStreamA[row] = 0;
    rt.rowWinSill[row] = 0;
  }
  const ids = ctx.materialIds;
  // Only the raw noise buffers are used; the kernel's own O'Neill combine output is ignored.
  rt.exports.evalOneillTile(
    ctx.builderOctaves.firstPeriodX,
    ctx.builderOctaves.octaves,
    ctx.builderOctaves.gain,
    builderNorm,
    ctx.localOctaves.firstPeriodX,
    safeOct,
    ctx.localOctaves.gain,
    localNorm,
    amp,
    0.65,
    0,
    0.06,
    0.26,
    0,
    1.0,
    0.4,
    1.4,
    0.95,
    0,
    1,
    ids.water,
    ids.sand,
    ids.grass,
    ids.rock,
    ids.snow,
    ids.foundation,
  );

  const rawMacro = rt.rawMacro;
  const rawHills = rt.rawHills;
  const rawRidges = rt.rawRidges;
  // classifyTopopolisMaterial thresholds, hoisted (same doubles it computes per call).
  const snowAbove = peak * 0.85;
  const rockAbove = amp * 1.4;
  const riverEdge1 = RIVER_HALF_WIDTH + RIVER_BANK;
  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  let idx = 0;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const absU = Math.abs(uNorm);
    const barrierT = smoothstep(BARRIER_START, 1.0, absU);
    const inBarrier = absU > BARRIER_START;
    for (let k = 0; k < RIVER_COUNT; k++) ROW_RIVER_CENTRE[k] = riverCentre(ctx, k, uM);
    const mRow = row - 1;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++, idx++) {
      const sNorm = COL_S_NORM[col] as number;
      const macro = clampUnit((rawMacro[idx] as number) / builderNorm);
      let h = (0.75 + macro * 0.3) * amp;

      let localH = 0;
      if (safeOct > 0) {
        const hills = clampUnit((rawHills[idx] as number) / localNorm);
        const ridges = clampUnit((rawRidges[idx] as number) / localNorm) - 0.35;
        localH = (hills * 0.72 + ridges * 0.28) * amp * 0.4;
      }

      let riverD = 1;
      for (let k = 0; k < RIVER_COUNT; k++) {
        const d = Math.abs(floorModUnit(sNorm - (ROW_RIVER_CENTRE[k] as number) + 0.5) - 0.5);
        if (d < riverD) riverD = d;
      }
      const channel = 1 - smoothstep(RIVER_HALF_WIDTH, riverEdge1, riverD);
      h += localH * (1 - channel);
      h -= channel * (1 - barrierT) * RIVER_DEPTH_AMPS * amp;
      h += barrierT * peak * (0.7 + 0.3 * clamp(macro + 0.5, 0, 1));

      heights[idx] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        let mat: MaterialId;
        if (h <= SEA_LEVEL_M) mat = ids.water;
        else if (h < 3.5) mat = ids.sand;
        else if (inBarrier && h > snowAbove) mat = ids.snow;
        else if (inBarrier || h > rockAbove) mat = ids.rock;
        else mat = ids.grass;
        material[mRow * TILE_MATERIAL_SAMPLES + mCol] = mat;
      }
    }
  }
  return { key, ringKey: ctx.ringKey, heights, material, minH, maxH };
}

function topopolisGenerateTile(ctx: RingContext, key: TileKey): TileData {
  const { level, ts, tu } = key;
  assertTileLevel(level);
  if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(tu)) {
    throw new RangeError(`topopolis-v1: tile coordinates (${ts}, ${tu}) must be safe integers`);
  }
  const step = 1 << level;
  const octaves = octavesForLevel(level);
  const baseSM = wrapBaseTileS0(ts, step, ctx.tilesAround0) * TILE_BASE_M;
  const baseUM = tu * step * TILE_BASE_M;

  const fast = topopolisGenerateTileWasm(ctx, key, step, octaves, baseSM, baseUM);
  if (fast !== null) return fast;

  const heights = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  const material = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (let row = 0; row < TILE_HEIGHT_SAMPLES; row++) {
    const uM = baseUM + (row - 1) * step;
    const uNorm = clamp(uM * ctx.invHalfWidthM, -1, 1);
    const mRow = row - 1;
    for (let col = 0; col < TILE_HEIGHT_SAMPLES; col++) {
      const h = evalTopopolisHeight(ctx, baseSM + (col - 1) * step, uM, octaves);
      heights[row * TILE_HEIGHT_SAMPLES + col] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mCol = col - 1;
      if (mRow >= 0 && mRow < TILE_MATERIAL_SAMPLES && mCol >= 0 && mCol < TILE_MATERIAL_SAMPLES) {
        material[mRow * TILE_MATERIAL_SAMPLES + mCol] = classifyTopopolisMaterial(ctx, h, uNorm);
      }
    }
  }
  return { key, ringKey: ctx.ringKey, heights, material, minH, maxH };
}

function evalTopopolisWater(
  ctx: RingContext,
  sWrapM: number,
  uM: number,
  groundM: number,
  out: WaterInfo,
): boolean {
  const c = ctx.spec.circumferenceM;
  if (!Number.isFinite(groundM) || groundM > ctx.waterLevelM || c <= 0) {
    out.kind = WATER_KIND_IDS.none;
    out.surfaceM = Number.NaN;
    out.flowS = 0;
    out.flowU = 0;
    return true;
  }
  const safeU = Number.isFinite(uM) ? uM : 0;
  const sNorm = floorMod(sWrapM, c) / c;
  const sample = topopolisRiverLaneSample(ctx, sNorm, safeU);
  const absU = Math.abs(clamp(safeU * ctx.invHalfWidthM, -1, 1));
  const gorgeFactor = smoothstep(0.68, BARRIER_START, absU);
  const bankDrag = 1 - 0.28 * sample.bankFactor;
  const axialMag = (BASE_AXIAL_FLOW_MS + GORGE_SURGE_DELTA_MS * gorgeFactor) * bankDrag;
  const flowU = axialMag * sample.flowSign;

  const wavelengthM = c * MEANDER_WAVELENGTHS_PER_CIRC;
  const phase = (safeU / wavelengthM) * TWO_PI + ctx.builderBandPhase + sample.lane * 1.7;
  const dCentreDu = MEANDER_SWING * (TWO_PI / wavelengthM) * dcos(phase);
  let flowS = flowU * dCentreDu * c;
  if (sample.inTransfer) {
    const lateralDir = sample.lane % 2 === 0 ? 1 : -1;
    flowS += lateralDir * TRANSFER_LATERAL_MS * (1 - 0.35 * sample.bankFactor);
  }

  out.kind = WATER_KIND_IDS.river;
  out.surfaceM = ctx.waterLevelM;
  out.flowS = flowS;
  out.flowU = flowU;
  return true;
}

export const topopolisV1Generator: WorldGenerator = createCylinderGenerator({
  id: 'topopolis-v1',
  label: 'Topopolis (Four-River Axial)',
  summary:
    'Very long closed cylinder with four alternating rivers along its length, lateral transfer spillways, and mountain barriers at both ends.',
  supportsEnds: Object.freeze(['caps'] as const),
  evalHeight: evalTopopolisHeight,
  classifyMaterial: classifyTopopolisMaterial,
  evalWater: evalTopopolisWater,
  generateTile: topopolisGenerateTile,
});
