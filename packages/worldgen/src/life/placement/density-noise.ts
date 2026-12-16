// Tile-cached cover/clump gradient noise, Pass-1 evalCellPreTerrain, and shared placement constants (#6903).
import { PLANT_TILE_LEVEL, TILE_BASE_M } from '@arcward/core';
import { clamp, dcos, dsin, lerp, smoothstep } from '@arcward/detmath';
import { hash2 } from '@arcward/rng';
import {
  createProvinceBlend,
  LOCAL_CELL0_M,
  LOCAL_TILES_PER_CELL0,
  PROVINCE_BLEND_WIDTH,
  PROVINCE_U_CELLS,
  type RingContext,
  sampleProvinceInto,
} from '../../context/ring-context.ts';
import type { CompiledPlantSpecies, PlantContext } from './density-context.ts';
import { evalActiveProvinceInto, type TileProvinceBounds } from './density-province.ts';

/** Edge of a level-2 plant placement tile, metres (256 m). */
export const PLANT_TILE_EDGE_M = TILE_BASE_M * (1 << PLANT_TILE_LEVEL);
/** Jittered grid cell size for tree placement, metres (4 m -> 64x64 = 4,096 cells/tile). */
export const PLANT_CELL_SIZE_M = 4;
/** Candidate grid cells along each axis of a 256 m plant tile (64). */
export const PLANT_CELLS_PER_TILE = PLANT_TILE_EDGE_M / PLANT_CELL_SIZE_M;
/** Cell area in square metres (16 m^2). */
export const PLANT_CELL_AREA_M2 = PLANT_CELL_SIZE_M * PLANT_CELL_SIZE_M;
/** Maximum number of trees emitted per 256 m tile (lowest ranks kept). */
export const PLANT_TILE_CAP = 4096;

export const COVER_TILES_PER_CELL0 = 16;
export const INV_COVER_TILES = 1 / COVER_TILES_PER_CELL0;
export const INV_COVER_CELL0_M = 1 / (COVER_TILES_PER_CELL0 * TILE_BASE_M);
export const COVER_OCTAVE_COUNT = 3;

export const CLUMP_TILES_PER_CELL0 = 2;
export const INV_CLUMP_TILES = 1 / CLUMP_TILES_PER_CELL0;
export const INV_CLUMP_CELL0_M = 1 / (CLUMP_TILES_PER_CELL0 * TILE_BASE_M);
export const CLUMP_OCTAVE_COUNT = 2;

export const INV_TILE_BASE = 1 / TILE_BASE_M;
export const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
export const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
export const TWO_PI = 2 * Math.PI;
export const INV_TWO_PI = 1 / TWO_PI;
export const PROVINCE_JITTER_SCALE = 0.5 / 1024;
export const PROVINCE_STYLE_SCALE = 1 / 4096;
export const INV_PROVINCE_BLEND = 1 / PROVINCE_BLEND_WIDTH;
export const RIM_BASE_HEIGHT_M = 2600;
export const RIM_MOD_HEIGHT_M = 600;
export const MAX_ACTIVE_VORONOI_SITES = 16;
export const DEG_TO_RAD = Math.PI / 180;
export const MAX_AFFINITY_GAIN = 1.2;

// Bit-exact tile-cached gradient noise evaluators for cover (3 octaves, 1 cell/tile) and
// clumping (2 octaves, 2x2 and 4x4 cells/tile). Identical tables and arithmetic to @arcward/noise.
const NOISE_GRADIENTS = 256;
const NOISE_GRAD_X = new Float64Array(NOISE_GRADIENTS);
const NOISE_GRAD_Y = new Float64Array(NOISE_GRADIENTS);
for (let i = 0; i < NOISE_GRADIENTS; i++) {
  const a = (i * TWO_PI) / NOISE_GRADIENTS;
  NOISE_GRAD_X[i] = dcos(a) * Math.SQRT2;
  NOISE_GRAD_Y[i] = dsin(a) * Math.SQRT2;
}
const OCTAVE_SEED_TAG = 0x6f63_7476;
const COVER_NORM = 1.75; // 1 + 0.5 + 0.25 (exact binary64)
const CLUMP_NORM = 1.5; // 1 + 0.5 (exact binary64)

let cachedCoverSeed = 0;
let cachedCoverPx = -1;
const coverOctSeeds = new Int32Array(COVER_OCTAVE_COUNT);
const coverCellFx = new Float64Array(COVER_OCTAVE_COUNT).fill(Number.NaN);
const coverCellFy = new Float64Array(COVER_OCTAVE_COUNT);
const coverCellGrad = new Float64Array(COVER_OCTAVE_COUNT * 8);

let cachedClumpSeed = 0;
let cachedClumpPx = -1;
const clumpOctSeeds = new Int32Array(CLUMP_OCTAVE_COUNT);
const clump0Fx = new Float64Array(4).fill(Number.NaN);
const clump0Fy = new Float64Array(4);
const clump0Grad = new Float64Array(4 * 8);
const clump1Fx = new Float64Array(16).fill(Number.NaN);
const clump1Fy = new Float64Array(16);
const clump1Grad = new Float64Array(16 * 8);

function wrapPeriodicX(x: number, px: number): number {
  if (px === 0) return x;
  if (x >= 0 && x < px) return x + 0;
  let r = x - Math.floor(x / px) * px;
  if (r < 0) r += px;
  if (r >= px) r -= px;
  return r + 0;
}

function fillGradSlot(
  octSeed: number,
  fx: number,
  fy: number,
  px: number,
  gradBuf: Float64Array,
  off: number,
): void {
  let x1 = fx + 1;
  if (x1 === px) x1 = 0;
  const x0i = fx | 0;
  const x1i = x1 | 0;
  const y0i = fy | 0;
  const y1i = (fy + 1) | 0;
  const i00 = hash2(octSeed, x0i, y0i) >>> 24;
  const i10 = hash2(octSeed, x1i, y0i) >>> 24;
  const i01 = hash2(octSeed, x0i, y1i) >>> 24;
  const i11 = hash2(octSeed, x1i, y1i) >>> 24;
  gradBuf[off] = NOISE_GRAD_X[i00] as number;
  gradBuf[off + 1] = NOISE_GRAD_Y[i00] as number;
  gradBuf[off + 2] = NOISE_GRAD_X[i10] as number;
  gradBuf[off + 3] = NOISE_GRAD_Y[i10] as number;
  gradBuf[off + 4] = NOISE_GRAD_X[i01] as number;
  gradBuf[off + 5] = NOISE_GRAD_Y[i01] as number;
  gradBuf[off + 6] = NOISE_GRAD_X[i11] as number;
  gradBuf[off + 7] = NOISE_GRAD_Y[i11] as number;
}

function evalGradSlot(gradBuf: Float64Array, off: number, tx: number, ty: number): number {
  const sx = tx - 1;
  const sy = ty - 1;
  const d00 = (gradBuf[off] as number) * tx + (gradBuf[off + 1] as number) * ty;
  const d10 = (gradBuf[off + 2] as number) * sx + (gradBuf[off + 3] as number) * ty;
  const d01 = (gradBuf[off + 4] as number) * tx + (gradBuf[off + 5] as number) * sy;
  const d11 = (gradBuf[off + 6] as number) * sx + (gradBuf[off + 7] as number) * sy;
  const u = tx * tx * tx * (tx * (tx * 6 - 15) + 10);
  const v = ty * ty * ty * (ty * (ty * 6 - 15) + 10);
  const a = d00 + u * (d10 - d00);
  const b = d01 + u * (d11 - d01);
  return a + v * (b - a);
}

/** Bit-exact 3-octave cover fbm2 with 1-slot per-octave tile cell cache (3 hashes/tile). */
export function evalCoverCached(seed: number, xIn: number, yIn: number, pxIn: number): number {
  if (!Number.isFinite(xIn) || !Number.isFinite(yIn) || !Number.isFinite(pxIn) || pxIn < 0) {
    return 0;
  }
  if (seed !== cachedCoverSeed || pxIn !== cachedCoverPx) {
    cachedCoverSeed = seed;
    cachedCoverPx = pxIn;
    for (let i = 0; i < COVER_OCTAVE_COUNT; i++) {
      coverOctSeeds[i] = hash2(seed, i, OCTAVE_SEED_TAG) | 0;
      coverCellFx[i] = Number.NaN;
    }
  }
  let x = wrapPeriodicX(xIn, pxIn);
  let y = yIn;
  let px = pxIn;

  // Octave 0 (amp = 1.0)
  let fx = Math.floor(x);
  let fy = Math.floor(y);
  if (fx !== coverCellFx[0] || fy !== coverCellFy[0]) {
    fillGradSlot(coverOctSeeds[0] as number, fx, fy, px, coverCellGrad, 0);
    coverCellFx[0] = fx;
    coverCellFy[0] = fy;
  }
  let s = evalGradSlot(coverCellGrad, 0, x - fx, y - fy);

  // Octave 1 (amp = 0.5)
  x *= 2;
  y *= 2;
  px *= 2;
  fx = Math.floor(x);
  fy = Math.floor(y);
  if (fx !== coverCellFx[1] || fy !== coverCellFy[1]) {
    fillGradSlot(coverOctSeeds[1] as number, fx, fy, px, coverCellGrad, 8);
    coverCellFx[1] = fx;
    coverCellFy[1] = fy;
  }
  s += 0.5 * evalGradSlot(coverCellGrad, 8, x - fx, y - fy);

  // Octave 2 (amp = 0.25)
  x *= 2;
  y *= 2;
  px *= 2;
  fx = Math.floor(x);
  fy = Math.floor(y);
  if (fx !== coverCellFx[2] || fy !== coverCellFy[2]) {
    fillGradSlot(coverOctSeeds[2] as number, fx, fy, px, coverCellGrad, 16);
    coverCellFx[2] = fx;
    coverCellFy[2] = fy;
  }
  s += 0.25 * evalGradSlot(coverCellGrad, 16, x - fx, y - fy);

  return clamp(s / COVER_NORM, -1, 1);
}

/** Bit-exact 2-octave clump fbm2 with direct-mapped 2x2 + 4x4 tile cell cache (<=20 hashes/species). */
export function evalClumpCached(seed: number, xIn: number, yIn: number, pxIn: number): number {
  if (!Number.isFinite(xIn) || !Number.isFinite(yIn) || !Number.isFinite(pxIn) || pxIn < 0) {
    return 0;
  }
  if (seed !== cachedClumpSeed || pxIn !== cachedClumpPx) {
    cachedClumpSeed = seed;
    cachedClumpPx = pxIn;
    clumpOctSeeds[0] = hash2(seed, 0, OCTAVE_SEED_TAG) | 0;
    clumpOctSeeds[1] = hash2(seed, 1, OCTAVE_SEED_TAG) | 0;
    clump0Fx.fill(Number.NaN);
    clump1Fx.fill(Number.NaN);
  }
  let x = wrapPeriodicX(xIn, pxIn);
  let y = yIn;
  let px = pxIn;

  // Octave 0 (128 m cells -> 2x2 across tile, amp = 1.0)
  let fx = Math.floor(x);
  let fy = Math.floor(y);
  const slot0 = (fx & 1) | ((fy & 1) << 1);
  const off0 = slot0 << 3;
  if (fx !== clump0Fx[slot0] || fy !== clump0Fy[slot0]) {
    fillGradSlot(clumpOctSeeds[0] as number, fx, fy, px, clump0Grad, off0);
    clump0Fx[slot0] = fx;
    clump0Fy[slot0] = fy;
  }
  let s = evalGradSlot(clump0Grad, off0, x - fx, y - fy);

  // Octave 1 (64 m cells -> 4x4 across tile, amp = 0.5)
  x *= 2;
  y *= 2;
  px *= 2;
  fx = Math.floor(x);
  fy = Math.floor(y);
  const slot1 = (fx & 3) | ((fy & 3) << 2);
  const off1 = slot1 << 3;
  if (fx !== clump1Fx[slot1] || fy !== clump1Fy[slot1]) {
    fillGradSlot(clumpOctSeeds[1] as number, fx, fy, px, clump1Grad, off1);
    clump1Fx[slot1] = fx;
    clump1Fy[slot1] = fy;
  }
  s += 0.5 * evalGradSlot(clump1Grad, off1, x - fx, y - fy);

  return clamp(s / CLUMP_NORM, -1, 1);
}

const preScratchBlend = createProvinceBlend();

/**
 * Pass 1 pre-terrain evaluation: evaluates province blend, cover noise, and clumping noise
 * without issuing `heightAt` queries. Uses pre-filtered active Voronoi sites and the WASM
 * placement noise kernel when available.
 * Returns `1` on survival (writing `outFactors[0] = preWeight`, `outFactors[1] = preCover`)
 * or `0` on rejection.
 */
export function evalCellPreTerrain(
  ctx: RingContext,
  pctx: PlantContext,
  sp: CompiledPlantSpecies,
  nTs0: number,
  nS: number,
  u: number,
  uNorm: number,
  uAccept: number,
  outFactors: Float64Array,
  bounds?: TileProvinceBounds,
): number {
  const tilePosS = nTs0 + nS * INV_TILE_BASE;
  let provWeight: number;
  let provCover: number;

  if (bounds && bounds.singleStyle >= 0) {
    const st = bounds.singleStyle;
    if (sp.allowedProv[st] === 0) return 0;
    provWeight = 1;
    provCover = pctx.provinceCoverFactor[st] as number;
  } else {
    let sNorm = tilePosS * ctx.invTilesAround0;
    if (sNorm >= 1) sNorm = 0;

    if (bounds?.activeExact) {
      evalActiveProvinceInto(
        bounds,
        sNorm * ctx.provincePeriodS,
        uNorm * (PROVINCE_U_CELLS * 0.5),
        preScratchBlend,
      );
    } else {
      sampleProvinceInto(ctx, sNorm, uNorm, preScratchBlend);
    }
    provWeight = 0;
    provCover = 0;
    const count = preScratchBlend.count;
    const weights = preScratchBlend.weights;
    const styles = preScratchBlend.styleIndices;
    for (let i = 0; i < count; i++) {
      const w = weights[i] as number;
      const stIdx = styles[i] as number;
      provCover += w * (pctx.provinceCoverFactor[stIdx] as number);
      if (sp.allowedProv[stIdx] !== 0) provWeight += w;
    }
  }
  if (provWeight <= 0 || provCover <= 0) return 0;

  const upperBase = sp.maxCellProb * provWeight * provCover;
  if (uAccept >= upperBase) return 0;

  let xCover = tilePosS * INV_COVER_TILES;
  if (xCover >= pctx.coverPeriodS) xCover = 0;
  const yCover = u * INV_COVER_CELL0_M;
  const coverN = evalCoverCached(pctx.coverSeed, xCover, yCover, pctx.coverPeriodS);
  const coverNoiseFactor = smoothstep(-0.22, 0.28, coverN);
  if (coverNoiseFactor <= 0) return 0;
  if (uAccept >= upperBase * coverNoiseFactor) return 0;

  let clumpFactor = 1;
  const clump = sp.data.clumping;
  if (clump > 0) {
    let xClump = tilePosS * INV_CLUMP_TILES;
    if (xClump >= pctx.clumpPeriodS) xClump = 0;
    const yClump = u * INV_CLUMP_CELL0_M;
    const cn = evalClumpCached(sp.clumpSeed, xClump, yClump, pctx.clumpPeriodS);
    const rawClump = smoothstep(-0.35, 0.45, cn) * 2.0;
    clumpFactor = lerp(1, rawClump, clump);
  }
  if (clumpFactor <= 0) return 0;

  const preWeight = sp.densityPerM2 * provWeight * clumpFactor * PLANT_CELL_AREA_M2;
  const preCover = provCover * coverNoiseFactor;
  if (uAccept >= preWeight * preCover * sp.maxMatCover * MAX_AFFINITY_GAIN) return 0;

  outFactors[0] = preWeight;
  outFactors[1] = preCover;
  return 1;
}
