// Deterministic seeded plant cover and per-species density fields (task `worldgen-plants`).
// Pure exact arithmetic + @arcward/detmath + @arcward/noise + @arcward/rng only.
import { type PlantSpecies, plantSpecies } from '@arcward/content';
import { type MaterialId, PLANT_TILE_LEVEL, TILE_BASE_M } from '@arcward/core';
import { clamp, dcos, dsin, dtan, floorMod, lerp, smoothstep } from '@arcward/detmath';
import { fbm2, type Octaves, ridged2 } from '@arcward/noise';
import { deriveSeed, hash2, seed32 } from '@arcward/rng';
import {
  BUILDER_HEIGHT_SCALE_M,
  createProvinceBlend,
  evalBuilderRowTerms,
  LOCAL_CELL0_M,
  LOCAL_TILES_PER_CELL0,
  PROVINCE_BLEND_WIDTH,
  PROVINCE_U_CELLS,
  type ProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceInto,
  TERRACE_STRENGTH,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../../generators/dispatch.ts';
import type { WorldGenerator } from '../../generators/types.ts';
import {
  classifyMaterial,
  evalBaseHeightNormalised,
  evalCoarseBaseAtHoisted,
  evalRimScale,
  groundAndWaterAt,
  heightAt,
} from '../../terrain/layers.ts';
import type { ProvinceCarve } from '../../water/carve/prepare.ts';
import { gullyDepth } from '../../water/carve/streams.ts';
import { type CarveSet, carveInSet, carvePoint, emptyWaterInfo } from '../../water/carve/valley.ts';
import {
  getLifePass2Kernel,
  type LifePass2Kernel,
  MAX_LIFE_HABITAT_BATCH,
} from '../wasm/runtime.ts';
import {
  type GeneratorCanopyProfile,
  isOptionBPhaseInWindow,
  resolveGeneratorCanopyProfileForSpec,
  resolvePlantOptionBBandPairs,
} from './profiles.ts';
import type { PlacementNoiseKernel } from './wasm/runtime.ts';

/**
 * Ground height and the local water surface (rivers, lakes; NaN where none) at the centre of a
 * plant sample: plants never grow under a river or lake, as `materialAt` says water there.
 */
const plantWater = emptyWaterInfo();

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

// Low-frequency cover noise: 1,024 m first octave (16 level-0 tiles -> exact wrapping integer period).
const COVER_TILES_PER_CELL0 = 16;
const INV_COVER_TILES = 1 / COVER_TILES_PER_CELL0;
const INV_COVER_CELL0_M = 1 / (COVER_TILES_PER_CELL0 * TILE_BASE_M);
const COVER_OCTAVE_COUNT = 3;

// Per-species clumping noise: 128 m first octave (2 level-0 tiles -> exact wrapping integer period).
const CLUMP_TILES_PER_CELL0 = 2;
const INV_CLUMP_TILES = 1 / CLUMP_TILES_PER_CELL0;
const INV_CLUMP_CELL0_M = 1 / (CLUMP_TILES_PER_CELL0 * TILE_BASE_M);
const CLUMP_OCTAVE_COUNT = 2;

const INV_TILE_BASE = 1 / TILE_BASE_M;
const INV_LOCAL_TILES = 1 / LOCAL_TILES_PER_CELL0;
const INV_LOCAL_CELL0 = 1 / LOCAL_CELL0_M;
const TWO_PI = 2 * Math.PI;
const INV_TWO_PI = 1 / TWO_PI;
const PROVINCE_JITTER_SCALE = 0.5 / 1024;
const PROVINCE_STYLE_SCALE = 1 / 4096;
const INV_PROVINCE_BLEND = 1 / PROVINCE_BLEND_WIDTH;
const RIM_BASE_HEIGHT_M = 2600;
const RIM_MOD_HEIGHT_M = 600;
const MAX_ACTIVE_VORONOI_SITES = 16;
const DEG_TO_RAD = Math.PI / 180;
const MAX_AFFINITY_GAIN = 1.2;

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

/** Base canopy cover [0, 1] by province style id (modulates tree density per biome theme). */
const PROVINCE_COVER_BASE: Readonly<Record<string, number>> = {
  redwold: 0.95,
  'needle-sea': 0.85,
  'bloom-downs': 0.78,
  'stillwater-pans': 0.75,
  'banded-reach': 0.7,
  'blue-shelf': 0.62,
};

/** Material suitability multiplier for `plantCover`. Water and foundation are hard 0. */
function materialCoverFactor(ctx: RingContext, matId: MaterialId): number {
  const ids = ctx.materialIds;
  if (matId === ids.water || matId === ids.foundation) return 0;
  if (matId === ids.grass) return 1.0;
  if (matId === ids.sand) return 0.45;
  if (matId === ids.rock) return 0.25;
  if (matId === ids.snow) return 0.15;
  return 0.5;
}

/** Generator-profiled material suitability multiplier (`null` profile = bit-exact `ring-v1`). */
function materialCoverFactorFor(
  ctx: RingContext,
  matId: MaterialId,
  profile: GeneratorCanopyProfile | null,
): number {
  if (profile === null) return materialCoverFactor(ctx, matId);
  const ids = ctx.materialIds;
  if (matId === ids.water || matId === ids.foundation) return 0;
  if (matId === ids.grass) return clamp(1.0 * profile.materialScale.grass, 0, 1);
  if (matId === ids.sand) return clamp(0.45 * profile.materialScale.sand, 0, 1);
  if (matId === ids.rock) return clamp(0.25 * profile.materialScale.rock, 0, 1);
  if (matId === ids.snow) return clamp(0.15 * profile.materialScale.snow, 0, 1);
  return 0.5;
}

export interface CompiledPlantSpecies {
  readonly index: number;
  readonly isTree: boolean;
  readonly data: PlantSpecies;
  readonly densityPerM2: number;
  readonly slopeMaxRise: number;
  readonly altMinM: number;
  readonly altMaxM: number;
  readonly altEdgeM: number;
  readonly clumpSeed: number;
  readonly cellSeed: number;
  readonly attrSeed: number;
  /** Non-zero if MaterialId is listed in `data.materials` (indexed by MaterialId). */
  readonly allowedMat: Uint8Array;
  /** Bitmask for fast Pass-2 WASM material filtering (`1=snow, 2=rock, 4=sand, 8=grass`). */
  readonly allowedMatMask: number;
  /** Non-zero if province style `i` in `ctx.provinceStyles` is listed in `data.provinceStyles`. */
  readonly allowedProv: Uint8Array;
  /** Upper bound on `speciesDensity * PLANT_CELL_AREA_M2` for fast rejection sampling. */
  readonly maxCellProb: number;
  /** Maximum cover factor achievable for this species across its allowed materials. */
  readonly maxMatCover: number;
}

export interface PlantContext {
  readonly coverSeed: number;
  readonly coverPeriodS: number;
  readonly coverOctaves: Octaves;
  readonly clumpPeriodS: number;
  readonly clumpOctaves: Octaves;
  readonly placeSeed: number;
  readonly conditionScale: number;
  /** Active O'Neill Option B land/window pair count (`0` for open rings & Option A cylinders). */
  readonly optionBBandPairs: number;
  /** Tailored non-`'ring-v1'` botanical canopy profile (`null` for bit-exact `'ring-v1'`). */
  readonly generatorProfile: GeneratorCanopyProfile | null;
  readonly provinceCoverFactor: Float64Array;
  readonly species: readonly CompiledPlantSpecies[];
  readonly treeIndices: readonly number[];
}

const contextCache = new WeakMap<RingContext, PlantContext>();

export function getPlantContext(ctx: RingContext): PlantContext {
  const cached = contextCache.get(ctx);
  if (cached) return cached;

  const worldSeed = deriveSeed(ctx.spec.seed, 'worldgen', ctx.spec.gen);
  const plantSeed64 = deriveSeed(worldSeed, 'plants');
  const coverSeed = seed32(deriveSeed(plantSeed64, 'cover'));
  const placeSeed = seed32(deriveSeed(plantSeed64, 'place'));

  const coverPeriodS = Math.round(ctx.tilesAround0 / COVER_TILES_PER_CELL0);
  const clumpPeriodS = Math.round(ctx.tilesAround0 / CLUMP_TILES_PER_CELL0);
  const coverOctaves: Octaves = {
    octaves: COVER_OCTAVE_COUNT,
    lacunarity: 2,
    gain: 0.5,
    firstPeriodX: coverPeriodS,
    firstPeriodY: 0,
  };
  const clumpOctaves: Octaves = {
    octaves: CLUMP_OCTAVE_COUNT,
    lacunarity: 2,
    gain: 0.5,
    firstPeriodX: clumpPeriodS,
    firstPeriodY: 0,
  };

  const conditionScale =
    ctx.spec.condition === 'pristine'
      ? 1.0
      : ctx.spec.condition === 'weathered'
        ? 0.95
        : ctx.spec.condition === 'failing'
          ? 0.78
          : 0.45;

  const optionBBandPairs = resolvePlantOptionBBandPairs(ctx.spec);
  const generatorProfile = resolveGeneratorCanopyProfileForSpec(ctx.spec);

  const provinceCoverFactor = new Float64Array(ctx.provinceStyles.length);
  for (let i = 0; i < ctx.provinceStyles.length; i++) {
    const style = ctx.provinceStyles[i] as ProvinceStyleEntry;
    const base = PROVINCE_COVER_BASE[style.data.id] ?? 0.75;
    provinceCoverFactor[i] = generatorProfile
      ? clamp(base * conditionScale * generatorProfile.canopyCoverScale, 0, 1)
      : clamp(base * conditionScale, 0, 1);
  }

  const keyToId = new Map<string, MaterialId>();
  for (const m of ctx.materialsById) {
    if (m) keyToId.set(m.key, m.id);
  }

  const allSpecies = plantSpecies();
  const compiled: CompiledPlantSpecies[] = [];
  const treeIndices: number[] = [];

  for (let i = 0; i < allSpecies.length; i++) {
    const sp = allSpecies[i] as PlantSpecies;
    const isTree = sp.kind === 'tree';
    if (isTree) treeIndices.push(i);

    const allowedMat = new Uint8Array(ctx.maxMaterialId + 1);
    let maxMatCover = 0;
    for (const key of sp.materials) {
      const id = keyToId.get(key);
      if (id !== undefined) {
        allowedMat[id] = 1;
        const c = materialCoverFactorFor(ctx, id, generatorProfile);
        if (c > maxMatCover) maxMatCover = c;
      }
    }

    const allowedProv = new Uint8Array(ctx.provinceStyles.length);
    const provSet = new Set(sp.provinceStyles);
    for (let p = 0; p < ctx.provinceStyles.length; p++) {
      if (provSet.has((ctx.provinceStyles[p] as ProvinceStyleEntry).data.id)) {
        allowedProv[p] = 1;
      }
    }

    const spProfileWeight = generatorProfile ? (generatorProfile.speciesWeights[sp.id] ?? 1) : 1;
    const densityPerM2 = generatorProfile
      ? sp.densityPerHa * 1e-4 * spProfileWeight
      : sp.densityPerHa * 1e-4;
    const slopeMaxRise = Math.max(0, dtan(clamp(sp.slopeMaxDeg, 0, 89) * DEG_TO_RAD) - 1e-12);
    const altMinM = sp.altitudeM[0];
    const altMaxM = sp.altitudeM[1];
    const altEdgeM = Math.min(20, Math.max(0, (altMaxM - altMinM) * 0.1));
    const maxClumpGain = 1 + clamp(sp.clumping, 0, 1);
    const maxCellProb = isTree
      ? densityPerM2 * maxMatCover * MAX_AFFINITY_GAIN * maxClumpGain * PLANT_CELL_AREA_M2
      : 0;

    const ids = ctx.materialIds;
    const allowedMatMask =
      (allowedMat[ids.snow] ? 1 : 0) |
      (allowedMat[ids.rock] ? 2 : 0) |
      (allowedMat[ids.sand] ? 4 : 0) |
      (allowedMat[ids.grass] ? 8 : 0);

    compiled.push({
      index: i,
      isTree,
      data: sp,
      densityPerM2,
      slopeMaxRise,
      altMinM,
      altMaxM,
      altEdgeM,
      clumpSeed: seed32(deriveSeed(plantSeed64, 'clump', sp.id)),
      cellSeed: seed32(deriveSeed(plantSeed64, 'cell', sp.id)),
      attrSeed: seed32(deriveSeed(plantSeed64, 'attr', sp.id)),
      allowedMat,
      allowedMatMask,
      allowedProv,
      maxCellProb,
      maxMatCover,
    });
  }

  const pctx: PlantContext = {
    coverSeed,
    coverPeriodS,
    coverOctaves,
    clumpPeriodS,
    clumpOctaves,
    placeSeed,
    conditionScale,
    optionBBandPairs,
    generatorProfile,
    provinceCoverFactor,
    species: compiled,
    treeIndices,
  };
  contextCache.set(ctx, pctx);
  return pctx;
}

// Module-level transient scratch for allocation-free sampling.
const scratchBlend: ProvinceBlend = createProvinceBlend();

/** Normalise (ts0, s) into canonical ring coordinates [0, tilesAround0) x [0, TILE_BASE_M). */
export function normaliseTS(ctx: RingContext, ts0: number, s: number, out: [number, number]): void {
  const tiles = ctx.tilesAround0;
  const C = ctx.spec.circumferenceM;
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(tiles) ||
    tiles <= 0 ||
    !Number.isFinite(C) ||
    C <= 0
  ) {
    out[0] = 0;
    out[1] = 0;
    return;
  }
  let nTs0 = ts0 < 0 || ts0 >= tiles ? floorMod(ts0, tiles) : ts0;
  let nS = s;
  if (nS < 0 || nS >= TILE_BASE_M) {
    if (Math.abs(nS) >= C) {
      nS = floorMod(nS, C);
    }
    let carry = Math.floor(nS * INV_TILE_BASE);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0) {
      nS = 0;
    }
    nTs0 += carry < 0 || carry >= tiles ? floorMod(carry, tiles) : carry;
  }
  if (nTs0 < 0 || nTs0 >= tiles) {
    nTs0 = floorMod(nTs0, tiles);
  }
  out[0] = nTs0;
  out[1] = nS;
}

const normBuf: [number, number] = [0, 0];

function evalCoverNoiseFactor(pctx: PlantContext, tilePosS: number, u: number): number {
  let xCover = tilePosS * INV_COVER_TILES;
  if (xCover >= pctx.coverPeriodS) xCover = 0;
  const yCover = u * INV_COVER_CELL0_M;
  const n = fbm2(pctx.coverSeed, xCover, yCover, pctx.coverOctaves);
  // Maps [-0.22, 0.28] to smooth forest clearings (0) -> forest edges -> interior (1).
  return smoothstep(-0.22, 0.28, n);
}

function evalProvinceCover(pctx: PlantContext, blend: ProvinceBlend): number {
  let sum = 0;
  const n = blend.count;
  const weights = blend.weights;
  const styles = blend.styleIndices;
  const table = pctx.provinceCoverFactor;
  for (let i = 0; i < n; i++) {
    sum += (weights[i] as number) * (table[styles[i] as number] as number);
  }
  return sum;
}

function evalTerrainFactors(
  ctx: RingContext,
  pctx: PlantContext,
  nTs0: number,
  nS: number,
  u: number,
  uAbs: number,
  tilePosS: number,
  blend: ProvinceBlend,
): number {
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const h = customGen
    ? customGen.heightAt(ctx, nTs0, nS, u)
    : groundAndWaterAt(ctx, nTs0, nS, u, plantWater);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM) return 0;
  const surfaceM = customGen ? Number.NaN : plantWater.surfaceM;

  const dhds = (heightAt(ctx, nTs0, nS + 1, u) - heightAt(ctx, nTs0, nS - 1, u)) * 0.5;
  const dhdu = (heightAt(ctx, nTs0, nS, u + 1) - heightAt(ctx, nTs0, nS, u - 1)) * 0.5;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);

  const profile = pctx.generatorProfile;
  const matId = customGen
    ? customGen.materialAt(ctx, nTs0, nS, u, h)
    : classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  const matFactor = materialCoverFactorFor(ctx, matId, profile);
  if (matFactor <= 0) return 0;

  const slopeFactor = profile
    ? 1 - smoothstep(profile.slopeFadeStart, profile.slopeFadeEnd, slope)
    : 1 - smoothstep(0.45, 1.15, slope);
  if (slopeFactor <= 0) return 0;

  const altFactor = profile
    ? 1 - smoothstep(profile.altFadeStartM, profile.altFadeEndM, h)
    : 1 - smoothstep(1400, 2100, h);
  if (altFactor <= 0) return 0;

  // Soft shoreline factor (still permits littoral species right near sea level > 0 m).
  const shoreFactor = profile
    ? profile.shoreMinFactor + (1 - profile.shoreMinFactor) * smoothstep(0, profile.shoreBlendM, h)
    : 0.55 + 0.45 * smoothstep(0, 6, h);

  const provCover = evalProvinceCover(pctx, blend);
  if (provCover <= 0) return 0;

  const noiseFactor = evalCoverNoiseFactor(pctx, tilePosS, u);
  if (noiseFactor <= 0) return 0;

  return clamp(provCover * matFactor * slopeFactor * altFactor * shoreFactor * noiseFactor, 0, 1);
}

/**
 * Total tree cover 0..1 at `(ts0, s, u)`, driven by province style, surface material,
 * slope, altitude, water proximity, and low-frequency clearing/forest-edge noise.
 */
export function plantCover(ctx: RingContext, ts0: number, s: number, u: number): number {
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(ctx.invTilesAround0) ||
    ctx.invTilesAround0 <= 0 ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0 ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    ctx.invHalfWidthM <= 0 ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0
  ) {
    return 0;
  }
  const uNorm = u * ctx.invHalfWidthM;
  const uAbs = uNorm < 0 ? -uNorm : uNorm;
  if (uAbs > 1) return 0;

  const pctx = getPlantContext(ctx);
  normaliseTS(ctx, ts0, s, normBuf);
  const nTs0 = normBuf[0];
  const nS = normBuf[1];
  const tilePosS = nTs0 + nS * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  if (pctx.optionBBandPairs > 0 && isOptionBPhaseInWindow(sNorm, pctx.optionBBandPairs)) {
    return 0;
  }

  sampleProvinceInto(ctx, sNorm, uNorm, scratchBlend);
  return evalTerrainFactors(ctx, pctx, nTs0, nS, u, uAbs, tilePosS, scratchBlend);
}

function evalSpeciesCore(
  ctx: RingContext,
  pctx: PlantContext,
  sp: CompiledPlantSpecies,
  u: number,
  uAbs: number,
  tilePosS: number,
  blend: ProvinceBlend,
  h: number,
  slope: number,
  coverNoiseFactor: number,
  surfaceM: number,
  matIdOverride?: MaterialId,
): number {
  if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return 0;
  if (slope > sp.slopeMaxRise) return 0;

  const matId = matIdOverride ?? classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) return 0;
  if (sp.allowedMat[matId] === 0) return 0;

  // Province weighting: smooth blend across borders between provinces.
  let provWeight = 0;
  let provCover = 0;
  const count = blend.count;
  const weights = blend.weights;
  const styles = blend.styleIndices;
  for (let i = 0; i < count; i++) {
    const w = weights[i] as number;
    const stIdx = styles[i] as number;
    provCover += w * (pctx.provinceCoverFactor[stIdx] as number);
    if (sp.allowedProv[stIdx] !== 0) provWeight += w;
  }
  if (provWeight <= 0 || provCover <= 0) return 0;

  const profile = pctx.generatorProfile;
  const matFactor = materialCoverFactorFor(ctx, matId, profile);
  const coverSlopeFactor = profile
    ? 1 - smoothstep(profile.slopeFadeStart, profile.slopeFadeEnd, slope)
    : 1 - smoothstep(0.45, 1.15, slope);
  const coverAltFactor = profile
    ? 1 - smoothstep(profile.altFadeStartM, profile.altFadeEndM, h)
    : 1 - smoothstep(1400, 2100, h);
  const shoreFactor = profile
    ? profile.shoreMinFactor + (1 - profile.shoreMinFactor) * smoothstep(0, profile.shoreBlendM, h)
    : 0.55 + 0.45 * smoothstep(0, 6, h);
  const cover = clamp(
    provCover * matFactor * coverSlopeFactor * coverAltFactor * shoreFactor * coverNoiseFactor,
    0,
    1,
  );
  if (cover <= 0) return 0;

  // Species altitude and slope edges inside habitat range.
  const spSlopeFade = 1 - smoothstep(sp.slopeMaxRise * 0.85, sp.slopeMaxRise, slope);
  let spAltFade = 1;
  if (sp.altEdgeM > 0) {
    spAltFade =
      smoothstep(sp.altMinM, sp.altMinM + sp.altEdgeM, h) *
      (1 - smoothstep(sp.altMaxM - sp.altEdgeM, sp.altMaxM, h));
  }

  // Moisture proxy from elevation above sea level: wet shorelines (+0.9) to dry ridges (-0.85).
  const baseWetness = (1 - smoothstep(0, 60, h)) * 0.9 - smoothstep(350, 1400, h) * 0.85;
  const wetness = profile ? clamp(baseWetness + profile.moistureBias, -1, 1) : baseWetness;
  const affDiff = wetness - sp.data.waterAffinity;
  const affMatch = clamp(1 - (affDiff < 0 ? -affDiff : affDiff) * 0.5, 0, 1);
  const affinityFactor = 0.65 + 0.55 * affMatch;

  // Second noise field: species clumping (mean-preserving modulation around 1.0).
  let clumpFactor = 1;
  const clump = sp.data.clumping;
  if (clump > 0) {
    let xClump = tilePosS * INV_CLUMP_TILES;
    if (xClump >= pctx.clumpPeriodS) xClump = 0;
    const yClump = u * INV_CLUMP_CELL0_M;
    const cn = fbm2(sp.clumpSeed, xClump, yClump, pctx.clumpOctaves);
    const rawClump = smoothstep(-0.35, 0.45, cn) * 2.0;
    clumpFactor = lerp(1, rawClump, clump);
  }

  return (
    sp.densityPerM2 * provWeight * cover * spSlopeFade * spAltFade * affinityFactor * clumpFactor
  );
}

/**
 * Expected trees per square metre for species `speciesIndex` (index into `plantSpecies()`)
 * at `(ts0, s, u)`. Returns `0` for non-tree species (`groundcover`).
 */
export function speciesDensity(
  ctx: RingContext,
  speciesIndex: number,
  ts0: number,
  s: number,
  u: number,
): number {
  const pctx = getPlantContext(ctx);
  if (!Number.isInteger(speciesIndex) || speciesIndex < 0 || speciesIndex >= pctx.species.length) {
    throw new RangeError(
      `speciesDensity: speciesIndex ${speciesIndex} out of range [0, ${pctx.species.length})`,
    );
  }
  const sp = pctx.species[speciesIndex] as CompiledPlantSpecies;
  if (!sp.isTree) return 0;
  if (
    !Number.isFinite(ts0) ||
    !Number.isFinite(s) ||
    !Number.isFinite(u) ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(ctx.invTilesAround0) ||
    ctx.invTilesAround0 <= 0 ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0 ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    ctx.invHalfWidthM <= 0 ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0
  ) {
    return 0;
  }

  const uNorm = u * ctx.invHalfWidthM;
  const uAbs = uNorm < 0 ? -uNorm : uNorm;
  if (uAbs > 1) return 0;

  normaliseTS(ctx, ts0, s, normBuf);
  const nTs0 = normBuf[0];
  const nS = normBuf[1];
  const tilePosS = nTs0 + nS * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  if (pctx.optionBBandPairs > 0 && isOptionBPhaseInWindow(sNorm, pctx.optionBBandPairs)) {
    return 0;
  }

  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const h = customGen
    ? customGen.heightAt(ctx, nTs0, nS, u)
    : groundAndWaterAt(ctx, nTs0, nS, u, plantWater);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return 0;
  const surfaceM = customGen ? Number.NaN : plantWater.surfaceM;
  const matIdOverride = customGen ? customGen.materialAt(ctx, nTs0, nS, u, h) : undefined;

  const dhds = (heightAt(ctx, nTs0, nS + 1, u) - heightAt(ctx, nTs0, nS - 1, u)) * 0.5;
  const dhdu = (heightAt(ctx, nTs0, nS, u + 1) - heightAt(ctx, nTs0, nS, u - 1)) * 0.5;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
  if (slope > sp.slopeMaxRise) return 0;

  sampleProvinceInto(ctx, sNorm, uNorm, scratchBlend);
  const coverNoiseFactor = evalCoverNoiseFactor(pctx, tilePosS, u);
  if (coverNoiseFactor <= 0) return 0;

  return evalSpeciesCore(
    ctx,
    pctx,
    sp,
    u,
    uAbs,
    tilePosS,
    scratchBlend,
    h,
    slope,
    coverNoiseFactor,
    surfaceM,
    matIdOverride,
  );
}

export interface TileProvinceBounds {
  readonly mask: Uint8Array;
  readonly sampleWeights: Float64Array;
  sampleCount: number;
  slack: number;
  maxProvCover: number;
  /**
   * Non-negative province style index when the entire padded tile (`+-1 m` border for central
   * differences) is mathematically guaranteed by the Voronoi triangle inequality to evaluate to a
   * single province with weight `1.0`; `-1` near province borders or wrap seams.
   */
  singleStyle: number;
  /**
   * True when the exact set of Voronoi sites that can ever enter `PROVINCE_BLEND_WIDTH` inside
   * the padded `258 m x 258 m` tile was precomputed into `active*` (stored in ascending row-major
   * `(cy, cx)` order matching `sampleProvinceInto`).
   */
  activeExact: boolean;
  activeCount: number;
  activeAnyRidge: boolean;
  activeAnyTerrace: boolean;
  /** True when the padded tile touches the s=0 / s=periodS wrap seam. */
  activeWrap: boolean;
  /** Tile center x in province cell coordinates for unwrapping +-1 m neighbours across s=0. */
  activeCenterX: number;
  /** Twice the 1 m Voronoi coordinate step plus epsilon for per-candidate single-province proof. */
  stencilMargin: number;
  readonly activeSx: Float64Array;
  readonly activeSy: Float64Array;
  readonly activeStyle: Int32Array;
  readonly activeAmp: Float64Array;
  readonly activeRidgeW: Float64Array;
  readonly activeTerrace: Float64Array;
  readonly activeProvCover: Float64Array;
}

export function createTileProvinceBounds(ctx: RingContext): TileProvinceBounds {
  const n = ctx.provinceStyles.length;
  return {
    mask: new Uint8Array(n),
    sampleWeights: new Float64Array(5 * n),
    sampleCount: 5,
    slack: 1,
    maxProvCover: 1,
    singleStyle: -1,
    activeExact: false,
    activeCount: 0,
    activeAnyRidge: true,
    activeAnyTerrace: true,
    activeWrap: false,
    activeCenterX: 0,
    stencilMargin: 1,
    activeSx: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeSy: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeStyle: new Int32Array(MAX_ACTIVE_VORONOI_SITES),
    activeAmp: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeRidgeW: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeTerrace: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
    activeProvCover: new Float64Array(MAX_ACTIVE_VORONOI_SITES),
  };
}

function pickStyleFromCdf(cdf: Float64Array, u: number): number {
  const last = cdf.length - 1;
  for (let i = 0; i < last; i++) {
    if (u < (cdf[i] as number)) return i;
  }
  return last;
}

// Transient scratch for tile Voronoi site scanning (<= 16 sites in a 4x4 neighbourhood).
const scanSx = new Float64Array(MAX_ACTIVE_VORONOI_SITES);
const scanSy = new Float64Array(MAX_ACTIVE_VORONOI_SITES);
const scanD2 = new Float64Array(MAX_ACTIVE_VORONOI_SITES);
const scanHash = new Uint32Array(MAX_ACTIVE_VORONOI_SITES);
const activeDistSq = new Float64Array(MAX_ACTIVE_VORONOI_SITES);
const activeMatchSlot = new Int32Array(MAX_ACTIVE_VORONOI_SITES);

/**
 * Compute tile-wide province bitmask and conservative upper bounds over center + 4 corners.
 */
export function computeTileProvinceBounds(
  ctx: RingContext,
  pctx: PlantContext,
  centerTs0: number,
  centerS: number,
  centerU: number,
): TileProvinceBounds {
  const bounds = createTileProvinceBounds(ctx);
  updateTileProvinceBounds(ctx, pctx, centerTs0, centerS, centerU, bounds);
  return bounds;
}

export function updateTileProvinceBounds(
  ctx: RingContext,
  pctx: PlantContext,
  centerTs0: number,
  centerS: number,
  centerU: number,
  bounds: TileProvinceBounds,
): void {
  const nProv = ctx.provinceStyles.length;
  bounds.mask.fill(0);
  bounds.sampleWeights.fill(0);
  bounds.singleStyle = -1;
  bounds.activeExact = false;
  bounds.activeCount = 0;
  bounds.activeAnyRidge = true;
  bounds.activeAnyTerrace = true;
  bounds.activeWrap = false;
  bounds.activeCenterX = 0;

  // Scan the union of 3x3 Voronoi neighbourhoods covering the entire padded tile (`+-129 m`,
  // including `nS+-1` and `u+-1` central-difference neighbours). Because `sampleProvinceInto`'s
  // 3x3 search is C1 continuous across cell lines, triangle-inequality pruning over this <= 4x4
  // box yields the exact active site list (1..4 sites in row-major order) for both interior and
  // border tiles, eliminating `bounds.slack` for absent species and eliminating per-sample hashing.
  const halfPadM = PLANT_TILE_EDGE_M * 0.5 + 1;
  const periodS = ctx.provincePeriodS;
  const tilePosS = centerTs0 + centerS * INV_TILE_BASE;
  let centerSN = tilePosS * ctx.invTilesAround0;
  if (centerSN >= 1) centerSN = 0;
  const xCenter = centerSN * periodS;
  const halfDxP = (halfPadM / ctx.spec.circumferenceM) * periodS;
  const yScale = PROVINCE_U_CELLS * 0.5;
  const yCenter = centerU * ctx.invHalfWidthM * yScale;
  const halfDyP = halfPadM * ctx.invHalfWidthM * yScale;
  const xMin = xCenter - halfDxP;
  const xMax = xCenter + halfDxP;
  // Support both interior tiles and s=0 / s=periodS wrap-seam tiles (`activeWrap` unwraps +-1 m
  // neighbours in Pass 2 relative to `activeCenterX` while Pass 1 points stay strictly inside the tile).
  if (periodS >= 5 && halfDxP < 0.25 && halfDyP < 0.25) {
    const ixMin = Math.floor(xMin) - 1;
    const ixMax = Math.floor(xMax) + 1;
    const iyMin = Math.floor(yCenter - halfDyP) - 1;
    const iyMax = Math.floor(yCenter + halfDyP) + 1;
    const pSeed = ctx.provinceSeed;
    let scanCount = 0;
    let d2First = Number.POSITIVE_INFINITY;
    for (let cy = iyMin; cy <= iyMax; cy++) {
      for (let cx = ixMin; cx <= ixMax; cx++) {
        let wx = cx;
        if (wx < 0) wx += periodS;
        else if (wx >= periodS) wx -= periodS;
        const h = hash2(pSeed, wx, cy);
        const sx = cx + 0.25 + (h & 0x3ff) * PROVINCE_JITTER_SCALE;
        const sy = cy + 0.25 + ((h >>> 10) & 0x3ff) * PROVINCE_JITTER_SCALE;
        const ddx = xCenter - sx;
        const ddy = yCenter - sy;
        const d2 = ddx * ddx + ddy * ddy;
        scanSx[scanCount] = sx;
        scanSy[scanCount] = sy;
        scanD2[scanCount] = d2;
        scanHash[scanCount] = h;
        if (d2 < d2First) d2First = d2;
        scanCount++;
      }
    }
    const tileR = Math.sqrt(halfDxP * halfDxP + halfDyP * halfDyP);
    const maxActiveD = Math.sqrt(d2First) + PROVINCE_BLEND_WIDTH + 2 * tileR + 1e-6;
    const maxActiveD2 = maxActiveD * maxActiveD;
    const cdf = ctx.provinceCdf;
    const styles = ctx.provinceStyles;
    let activeCount = 0;
    let anyRidge = false;
    let anyTerrace = false;
    let maxCov = 0;
    for (let i = 0; i < scanCount; i++) {
      if ((scanD2[i] as number) <= maxActiveD2) {
        const st = pickStyleFromCdf(cdf, ((scanHash[i] as number) >>> 20) * PROVINCE_STYLE_SCALE);
        const entry = styles[st] as ProvinceStyleEntry;
        const cov = pctx.provinceCoverFactor[st] as number;
        bounds.activeSx[activeCount] = scanSx[i] as number;
        bounds.activeSy[activeCount] = scanSy[i] as number;
        bounds.activeStyle[activeCount] = st;
        bounds.activeAmp[activeCount] = entry.heightAmplitudeM;
        bounds.activeRidgeW[activeCount] = entry.ridgeWeight;
        bounds.activeTerrace[activeCount] = entry.terraceStepM;
        bounds.activeProvCover[activeCount] = cov;
        bounds.mask[st] = 1;
        if (entry.ridgeWeight > 0) anyRidge = true;
        if (entry.terraceStepM > 0) anyTerrace = true;
        if (cov > maxCov) maxCov = cov;
        activeCount++;
      }
    }
    if (activeCount > 0) {
      bounds.activeExact = true;
      bounds.activeCount = activeCount;
      bounds.activeAnyRidge = anyRidge;
      bounds.activeAnyTerrace = anyTerrace;
      bounds.activeWrap = xMin <= 1e-9 || xMax >= periodS - 1e-9;
      bounds.activeCenterX = xCenter;
      const step1S = (1 / ctx.spec.circumferenceM) * periodS;
      const step1U = ctx.invHalfWidthM * yScale;
      bounds.stencilMargin = 2 * Math.sqrt(step1S * step1S + step1U * step1U) + 1e-6;
      bounds.maxProvCover = maxCov;
      if (activeCount === 1) {
        const st = bounds.activeStyle[0] as number;
        bounds.singleStyle = st;
        bounds.sampleWeights[st] = 1;
        bounds.sampleCount = 1;
        bounds.slack = 0;
        return;
      }
      // Compute tight per-species max weight across 5 tile samples using the exact active sites,
      // keeping conservative weight slack for active styles only (absent styles stay strictly 0).
      const dS = ((PLANT_TILE_EDGE_M * 0.5) / ctx.spec.circumferenceM) * periodS;
      const dU = PLANT_TILE_EDGE_M * 0.5 * ctx.invHalfWidthM * 2;
      const dr = Math.sqrt(dS * dS + dU * dU);
      bounds.slack = dr < 0.01 ? 32 * dr : 1;
      bounds.sampleCount = 5;
      const clampedCenterU = clamp(centerU, -ctx.halfWidthM, ctx.halfWidthM);
      const recordActive = (sampleIdx: number, xP: number, yP: number): void => {
        evalActiveProvinceInto(bounds, xP, yP, scratchBlend);
        const offset = sampleIdx * nProv;
        for (let i = 0; i < scratchBlend.count; i++) {
          const st = scratchBlend.styleIndices[i] as number;
          bounds.sampleWeights[offset + st] =
            (bounds.sampleWeights[offset + st] as number) + (scratchBlend.weights[i] as number);
        }
      };
      recordActive(0, xCenter, clampedCenterU * ctx.invHalfWidthM * yScale);
      const halfEdge = PLANT_TILE_EDGE_M * 0.5;
      const halfDxEdge = (halfEdge / ctx.spec.circumferenceM) * periodS;
      let sIdx = 1;
      for (let cu = -1; cu <= 1; cu += 2) {
        const yN =
          clamp(clampedCenterU + cu * halfEdge, -ctx.halfWidthM, ctx.halfWidthM) *
          ctx.invHalfWidthM *
          yScale;
        for (let cs = -1; cs <= 1; cs += 2) {
          recordActive(sIdx++, xCenter + cs * halfDxEdge, yN);
        }
      }
      return;
    }
  }

  bounds.sampleCount = 5;
  const tileHalfDiagS = ((PLANT_TILE_EDGE_M * 0.5) / ctx.spec.circumferenceM) * periodS;
  const tileHalfDiagU = PLANT_TILE_EDGE_M * 0.5 * ctx.invHalfWidthM * 2;
  const dr = Math.sqrt(tileHalfDiagS * tileHalfDiagS + tileHalfDiagU * tileHalfDiagU);
  const slack = dr < 0.01 ? 32 * dr : 1;
  bounds.slack = slack;

  const clampedCenterU = clamp(centerU, -ctx.halfWidthM, ctx.halfWidthM);
  let maxSampleCover = 0;
  const recordSample = (sampleIdx: number, sNorm: number, uNorm: number): void => {
    sampleProvinceInto(ctx, sNorm, uNorm, scratchBlend);
    const offset = sampleIdx * nProv;
    let cov = 0;
    for (let i = 0; i < scratchBlend.count; i++) {
      const st = scratchBlend.styleIndices[i] as number;
      const w = scratchBlend.weights[i] as number;
      bounds.mask[st] = 1;
      bounds.sampleWeights[offset + st] = (bounds.sampleWeights[offset + st] as number) + w;
      cov += w * (pctx.provinceCoverFactor[st] as number);
    }
    if (cov > maxSampleCover) maxSampleCover = cov;
  };

  recordSample(0, centerSN, clampedCenterU * ctx.invHalfWidthM);

  const halfEdge = PLANT_TILE_EDGE_M * 0.5;
  let sIdx = 1;
  for (let cu = -1; cu <= 1; cu += 2) {
    const uC = clamp(clampedCenterU + cu * halfEdge, -ctx.halfWidthM, ctx.halfWidthM);
    const uN = uC * ctx.invHalfWidthM;
    for (let cs = -1; cs <= 1; cs += 2) {
      normaliseTS(ctx, centerTs0, centerS + cs * halfEdge, normBuf);
      let sN = (normBuf[0] + normBuf[1] * INV_TILE_BASE) * ctx.invTilesAround0;
      if (sN >= 1) sN = 0;
      recordSample(sIdx++, sN, uN);
    }
  }

  // Bound cover across all styles (not only the 5 sampled points) so junction styles cannot under-bound.
  let rawMaxCover = 0;
  for (let p = 0; p < nProv; p++) {
    const c = pctx.provinceCoverFactor[p] as number;
    if (c > rawMaxCover) rawMaxCover = c;
  }
  bounds.maxProvCover = Math.min(rawMaxCover, maxSampleCover + slack);
}

/**
 * Bit-exact province blend evaluation using only the `bounds.activeCount` (1..4) pre-filtered
 * Voronoi sites in row-major order. Allocates nothing and performs zero hashes.
 * Returns the single province style index if every other active site lies outside
 * `PROVINCE_BLEND_WIDTH + bounds.stencilMargin` (proving all 5 central-difference stencil points
 * evaluate to that exact single province with weight 1.0), or `-1` otherwise.
 */
function evalActiveProvinceInto(
  bounds: TileProvinceBounds,
  xP: number,
  yP: number,
  out: ProvinceBlend,
): number {
  const n = bounds.activeCount;
  const sxArr = bounds.activeSx;
  const syArr = bounds.activeSy;
  let d2Min = Number.POSITIVE_INFINITY;
  let d2Second = Number.POSITIVE_INFINITY;
  let bestK = 0;
  for (let i = 0; i < n; i++) {
    const ddx = xP - (sxArr[i] as number);
    const ddy = yP - (syArr[i] as number);
    const d2 = ddx * ddx + ddy * ddy;
    activeDistSq[i] = d2;
    if (d2 < d2Min) {
      d2Second = d2Min;
      d2Min = d2;
      bestK = i;
    } else if (d2 < d2Second) {
      d2Second = d2;
    }
  }
  const dMin = Math.sqrt(d2Min);
  const dMax = dMin + PROVINCE_BLEND_WIDTH;
  const d2Max = dMax * dMax;

  if (d2Second >= d2Max) {
    // Fast single-site interior point (zero sqrt/smoothstep/normalization loop!)
    const stIdx = bounds.activeStyle[bestK] as number;
    out.weights[0] = 1;
    out.styleIndices[0] = stIdx;
    out.dominantIndex = stIdx;
    out.heightAmplitudeM = bounds.activeAmp[bestK] as number;
    out.ridgeWeight = bounds.activeRidgeW[bestK] as number;
    out.count = 1;
    const dStencil = dMax + bounds.stencilMargin;
    return d2Second >= dStencil * dStencil ? stIdx : -1;
  }

  const weights = out.weights;
  const styleIndices = out.styleIndices;
  const stArr = bounds.activeStyle;
  const ampArr = bounds.activeAmp;
  const ridgeArr = bounds.activeRidgeW;
  let sumW = 0;
  let count = 0;
  let dominantIndex = 0;

  for (let i = 0; i < n; i++) {
    const d2 = activeDistSq[i] as number;
    if (d2 >= d2Max) continue;
    const d = i === bestK ? dMin : Math.sqrt(d2);
    const diff = d - dMin;
    if (diff < PROVINCE_BLEND_WIDTH) {
      const t = 1 - diff * INV_PROVINCE_BLEND;
      const w = t * t * (3 - 2 * t);
      const stIdx = stArr[i] as number;
      if (i === bestK) dominantIndex = stIdx;
      weights[count] = w;
      styleIndices[count] = stIdx;
      activeMatchSlot[count] = i;
      sumW += w;
      count++;
    }
  }

  const invSumW = 1 / sumW;
  let amp = 0;
  let ridge = 0;
  for (let i = 0; i < count; i++) {
    const nw = (weights[i] as number) * invSumW;
    weights[i] = nw;
    const slot = activeMatchSlot[i] as number;
    amp += nw * (ampArr[slot] as number);
    ridge += nw * (ridgeArr[slot] as number);
  }
  out.dominantIndex = dominantIndex;
  out.heightAmplitudeM = amp;
  out.ridgeWeight = ridge;
  out.count = count;
  return -1;
}

/**
 * Compute bitmask/array of province style indices in `ctx.provinceStyles` that can have nonzero
 * weight anywhere inside the 256 m × 256 m tile centered at `(centerTs0, centerS, centerU)`.
 */
export function activeProvinceStylesInTile(
  ctx: RingContext,
  centerTs0: number,
  centerS: number,
  centerU: number,
  outMask: Uint8Array,
): void {
  const b = computeTileProvinceBounds(ctx, getPlantContext(ctx), centerTs0, centerS, centerU);
  outMask.set(b.mask);
}

const rowBuilder = { yB: 0, bands: 0 };

/**
 * Bit-exact single-province evaluation of `evalBaseHeightNormalised(..., TERRAIN_OCTAVES)` with
 * row-invariant builder/rim terms hoisted across `(nS, u)` and `(nS+-1, u)`.
 */
function evalBaseHeightSingleProvHoisted(
  ctx: RingContext,
  ts0: number,
  s: number,
  yB: number,
  bands: number,
  rimScale: number,
  yL: number,
  amp: number,
  ridgeW: number,
  terraceStepM: number,
): number {
  const tilePosS = ts0 + s * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  const coarseH = evalCoarseBaseAtHoisted(ctx, sNorm * ctx.builderPeriodS, yB, bands, rimScale);
  let xL = tilePosS * INV_LOCAL_TILES;
  if (xL >= ctx.localPeriodS) xL = 0;

  if (terraceStepM <= 0) {
    const fbmVal = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 0, TERRAIN_OCTAVES);
    const ridgedVal =
      ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 0, TERRAIN_OCTAVES) : 0;
    return coarseH + amp * ((1 - ridgeW) * fbmVal + ridgeW * ridgedVal);
  }

  const fbm0 = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 0, 1);
  const ridged0 = ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 0, 1) : 0;
  const baseH = coarseH + amp * ((1 - ridgeW) * fbm0 + ridgeW * ridged0);
  const terraceDelta =
    -TERRACE_STRENGTH * (terraceStepM * INV_TWO_PI) * dsin((TWO_PI * baseH) / terraceStepM);
  const fbmRest = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 1, TERRAIN_OCTAVES);
  const ridgedRest =
    ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 1, TERRAIN_OCTAVES) : 0;
  return baseH + terraceDelta + amp * ((1 - ridgeW) * fbmRest + ridgeW * ridgedRest);
}

function evalBaseHeightSingleProvAtU(
  ctx: RingContext,
  xB: number,
  xL: number,
  u: number,
  amp: number,
  ridgeW: number,
  terraceStepM: number,
): number {
  const uNorm = u * ctx.invHalfWidthM;
  const uAbs = uNorm < 0 ? -uNorm : uNorm;
  evalBuilderRowTerms(ctx.builderSkew, ctx.builderBandPhase, ctx.builderBandAmp, uNorm, rowBuilder);
  const coarseH = evalCoarseBaseAtHoisted(
    ctx,
    xB,
    rowBuilder.yB,
    rowBuilder.bands,
    evalRimScale(uAbs),
  );
  const yL = u * INV_LOCAL_CELL0;

  if (terraceStepM <= 0) {
    const fbmVal = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 0, TERRAIN_OCTAVES);
    const ridgedVal =
      ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 0, TERRAIN_OCTAVES) : 0;
    return coarseH + amp * ((1 - ridgeW) * fbmVal + ridgeW * ridgedVal);
  }

  const fbm0 = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 0, 1);
  const ridged0 = ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 0, 1) : 0;
  const baseH = coarseH + amp * ((1 - ridgeW) * fbm0 + ridgeW * ridged0);
  const terraceDelta =
    -TERRACE_STRENGTH * (terraceStepM * INV_TWO_PI) * dsin((TWO_PI * baseH) / terraceStepM);
  const fbmRest = fbm2(ctx.fbmSeed, xL, yL, ctx.localOctaves, 1, TERRAIN_OCTAVES);
  const ridgedRest =
    ridgeW > 0 ? ridged2(ctx.ridgedSeed, xL, yL, ctx.localOctaves, 1, TERRAIN_OCTAVES) : 0;
  return baseH + terraceDelta + amp * ((1 - ridgeW) * fbmRest + ridgeW * ridgedRest);
}

/**
 * Combine WASM-evaluated `(builderFbm, fbm, ridged[, fbmRest, ridgedRest])` with hoisted
 * `bands`/`rimScale` and province blend `(amp, ridgeW, terrace)` identically to
 * `evalBaseHeightNormalised(..., TERRAIN_OCTAVES)`.
 */
function combineWasmBaseHeight(
  ctx: RingContext,
  out: Float64Array,
  off: number,
  bands: number,
  rimScale: number,
  amp: number,
  ridgeW: number,
  hasTerrace: boolean,
  singleTerraceStep: number,
  blend: ProvinceBlend | null,
): number {
  const builderRaw = (out[off] as number) + bands;
  const macroH = (builderRaw - ctx.builderSeaOffset) * BUILDER_HEIGHT_SCALE_M;
  const coarseH =
    rimScale === 0
      ? macroH
      : macroH + rimScale * (RIM_BASE_HEIGHT_M + RIM_MOD_HEIGHT_M * clamp(builderRaw, -1, 1));
  const fbm0 = out[off + 1] as number;
  const ridged0 = ridgeW > 0 ? (out[off + 2] as number) : 0;
  if (!hasTerrace) {
    return coarseH + amp * ((1 - ridgeW) * fbm0 + ridgeW * ridged0);
  }
  const baseH = coarseH + amp * ((1 - ridgeW) * fbm0 + ridgeW * ridged0);
  let terraceDelta = 0;
  if (blend === null) {
    terraceDelta =
      -TERRACE_STRENGTH *
      (singleTerraceStep * INV_TWO_PI) *
      dsin((TWO_PI * baseH) / singleTerraceStep);
  } else {
    const styles = ctx.provinceStyles;
    const count = blend.count;
    const weights = blend.weights;
    const styleIndices = blend.styleIndices;
    for (let i = 0; i < count; i++) {
      const step = (styles[styleIndices[i] as number] as ProvinceStyleEntry).terraceStepM;
      if (step > 0) {
        const w = weights[i] as number;
        terraceDelta +=
          w * (-TERRACE_STRENGTH * (step * INV_TWO_PI) * dsin((TWO_PI * baseH) / step));
      }
    }
  }
  const fbmRest = out[off + 3] as number;
  const ridgedRest = ridgeW > 0 ? (out[off + 4] as number) : 0;
  return baseH + terraceDelta + amp * ((1 - ridgeW) * fbmRest + ridgeW * ridgedRest);
}

function blendHasTerrace(ctx: RingContext, blend: ProvinceBlend): boolean {
  const styles = ctx.provinceStyles;
  const count = blend.count;
  const styleIndices = blend.styleIndices;
  for (let i = 0; i < count; i++) {
    if ((styles[styleIndices[i] as number] as ProvinceStyleEntry).terraceStepM > 0) return true;
  }
  return false;
}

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
        scratchBlend,
      );
    } else {
      sampleProvinceInto(ctx, sNorm, uNorm, scratchBlend);
    }
    provWeight = 0;
    provCover = 0;
    const count = scratchBlend.count;
    const weights = scratchBlend.weights;
    const styles = scratchBlend.styleIndices;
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

const rowBuilderP = { yB: 0, bands: 0 };
const rowBuilderM = { yB: 0, bands: 0 };
const scratchBlendP: ProvinceBlend = createProvinceBlend();
const scratchBlendM: ProvinceBlend = createProvinceBlend();

/**
 * Tile-level carving fast-path state derived once per tile from `CarveSet`:
 * - `mode = 0`: full `carveInSet` (tile overlaps a segment reach box, lake corner, or wrap seam).
 * - `mode = 1`: dry upland, zero segments, zero lakes, zero gullies (`carve = base`).
 * - `mode = 2`: dry upland, single gully cell covering the entire padded `258 m x 258 m` tile.
 * - `mode = 3`: dry upland, single `ProvinceCarve` block with 2..4 overlapping gully cells.
 * - `mode = 4`: dry upland straddling two vertically adjacent `fineGrid` blocks at `splitU`.
 */
export interface TileCarveFast {
  mode: 0 | 1 | 2 | 3 | 4;
  block: ProvinceCarve | null;
  blockB: ProvinceCarve | null;
  sShift: number;
  sShiftB: number;
  splitU: number;
  invCellM: number;
  invCellMB: number;
  cell: number;
  dir: number;
  /** Precomputed single-cell gully projection constants (valid when `mode === 2`). */
  cellOriginX: number;
  cellOriginY: number;
  gullyNegEy: number;
  gullyEx: number;
  gullySeed: number;
}

const GULLY_SPACING_M = 160;
const INV_GULLY_SPACING_M = 1 / GULLY_SPACING_M;
/** Maximum |c - (line + 0.5 + jitter) * 160| where gullyDepth can be nonzero: 0.18*160 + 2.5 = 31.3 m. */
const GULLY_BAND_HALF_M = 0.18 * GULLY_SPACING_M + 2.5 + 1e-6;
/** Margin added so a +-1 m stencil neighbour cannot enter the gully band when center is outside. */
const GULLY_STENCIL_BAND_HALF_M = GULLY_BAND_HALF_M + 1.01;
const GULLY_DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const GULLY_DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;
const INV_2_32 = 1 / 0x1_0000_0000;

export function createTileCarveFast(): TileCarveFast {
  return {
    mode: 0,
    block: null,
    blockB: null,
    sShift: 0,
    sShiftB: 0,
    splitU: 0,
    invCellM: 0,
    invCellMB: 0,
    cell: 0,
    dir: 255,
    cellOriginX: 0,
    cellOriginY: 0,
    gullyNegEy: 0,
    gullyEx: 0,
    gullySeed: 0,
  };
}

function relSOffset(p: ProvinceCarve, sAbs: number, C: number): number {
  const r = sAbs - p.originS;
  if (r > (p.spanS + C) * 0.5) return -C;
  if (r < (p.spanS - C) * 0.5) return C;
  return 0;
}

function blockHasAnyGullyInBox(
  p: ProvinceCarve,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  sShift: number,
): boolean {
  const invCM = 1 / p.cellM;
  const iMin = Math.max(0, Math.floor((sMin - p.originS + sShift) * invCM));
  const iMax = Math.min(p.nx - 1, Math.floor((sMax - p.originS + sShift) * invCM));
  const jMin = Math.max(0, Math.floor((uMin - p.originU) * invCM));
  const jMax = Math.min(p.ny - 1, Math.floor((uMax - p.originU) * invCM));
  for (let j = jMin; j <= jMax; j++) {
    const row = j * p.nx;
    for (let i = iMin; i <= iMax; i++) {
      if (p.gullyDir[row + i] !== 255) return true;
    }
  }
  return false;
}

/**
 * Inspect `set` once for the padded tile `[sMin, sMax] x [uMin, uMax]` to prove whether rivers
 * and lakes can reach the tile. When mathematically absent, classifies the tile's gully cells
 * so Pass 2 bypasses `carveInSet`'s per-sample block/segment/lake lookups with 0-ULP parity.
 */
export function prepareTileCarveFast(
  ctx: RingContext,
  set: CarveSet,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  out: TileCarveFast,
): void {
  out.mode = 0;
  out.block = null;
  out.blockB = null;
  const C = ctx.spec.circumferenceM;
  if (
    sMin < 0 ||
    sMax >= C ||
    uMax >= ctx.halfWidthM ||
    !Number.isFinite(sMin) ||
    !Number.isFinite(sMax)
  ) {
    return;
  }
  const provinces = set.provinces;
  const np = provinces.length;
  const fg = set.fineGrid;
  if (np === 0 && !fg) {
    out.mode = 1;
    return;
  }

  // Verify zero segments and zero lakes can touch any point in [sMin, sMax] x [uMin, uMax].
  for (let pi = 0; pi < np; pi++) {
    const p = provinces[pi] as ProvinceCarve;
    const sh0 = relSOffset(p, sMin, C);
    const sh1 = relSOffset(p, sMax, C);
    if (sh0 !== sh1) return;
    const rs0 = sMin - p.originS + sh0;
    const rs1 = sMax - p.originS + sh0;
    const ru0 = uMin - p.originU;
    const ru1 = uMax - p.originU;
    const cM = p.cellM;
    const invCM = 1 / cM;

    if (p.count > 0) {
      const pad = p.bucketPad ?? 0;
      const stride = p.nx + 2 * pad;
      const iMin = Math.max(-pad, Math.floor(rs0 * invCM));
      const iMax = Math.min(p.nx - 1 + pad, Math.floor(rs1 * invCM));
      const jMin = Math.max(-pad, Math.floor(ru0 * invCM));
      const jMax = Math.min(p.ny - 1 + pad, Math.floor(ru1 * invCM));
      const bStart = p.bucketStart;
      const bItems = p.bucketItems;
      for (let j = jMin; j <= jMax; j++) {
        const row = (j + pad) * stride + pad;
        for (let i = iMin; i <= iMax; i++) {
          const bk = row + i;
          const start = bStart[bk] as number;
          const end = bStart[bk + 1] as number;
          for (let m = start; m < end; m++) {
            const k = bItems[m] as number;
            const ax = p.ax[k] as number;
            const ay = p.ay[k] as number;
            const bx = p.bx[k] as number;
            const by = p.by[k] as number;
            const reach = p.reach[k] as number;
            const minX = Math.min(ax, bx) - reach;
            const maxX = Math.max(ax, bx) + reach;
            const minY = Math.min(ay, by) - reach;
            const maxY = Math.max(ay, by) + reach;
            if (rs1 >= minX && rs0 <= maxX && ru1 >= minY && ru0 <= maxY) {
              return;
            }
          }
        }
      }
    }

    if (p.lakeLevel.length > 0) {
      const liMin = Math.max(0, Math.floor(rs0 * invCM - 0.5));
      const liMax = Math.min(p.nx - 1, Math.floor(rs1 * invCM - 0.5) + 1);
      const ljMin = Math.max(0, Math.floor(ru0 * invCM - 0.5));
      const ljMax = Math.min(p.ny - 1, Math.floor(ru1 * invCM - 0.5) + 1);
      const lIdx = p.lakeIndex;
      for (let j = ljMin; j <= ljMax; j++) {
        const row = j * p.nx;
        for (let i = liMin; i <= liMax; i++) {
          if (lIdx[row + i] !== 0xffff) return;
        }
      }
    }
  }

  // Resolve the 1 (or 2 vertically adjacent across u = bj1 * blockM) gully blocks covering the tile.
  let gullyBlock: ProvinceCarve | null = null;
  if (fg && fg.cols > 0 && fg.rows > 0) {
    const bi0 = Math.floor(sMin / fg.blockM);
    const bi1 = Math.floor(sMax / fg.blockM);
    const bj0 = Math.floor(uMin / fg.blockM);
    const bj1 = Math.floor(uMax / fg.blockM);
    if (bi0 !== bi1 || bj1 - bj0 > 1) return;
    let di = bi0 - fg.bi0;
    if (di < 0 || di >= fg.cols) di = floorMod(di, fg.blocksAround);
    if (di < 0 || di >= fg.cols) return;
    const dj0 = bj0 - fg.bj0;
    const blkA =
      dj0 >= 0 && dj0 < fg.rows
        ? ((fg.blocks[dj0 * fg.cols + di] as ProvinceCarve | null | undefined) ?? null)
        : null;
    if (bj1 === bj0 + 1) {
      const dj1 = bj1 - fg.bj0;
      const blkB =
        dj1 >= 0 && dj1 < fg.rows
          ? ((fg.blocks[dj1 * fg.cols + di] as ProvinceCarve | null | undefined) ?? null)
          : null;
      const splitU = bj1 * fg.blockM;
      const shA = blkA ? relSOffset(blkA, sMin, C) : 0;
      const shB = blkB ? relSOffset(blkB, sMin, C) : 0;
      const hasA = blkA ? blockHasAnyGullyInBox(blkA, sMin, sMax, uMin, splitU, shA) : false;
      const hasB = blkB ? blockHasAnyGullyInBox(blkB, sMin, sMax, splitU, uMax, shB) : false;
      if (!hasA && !hasB) {
        out.mode = 1;
        return;
      }
      out.block = hasA ? blkA : null;
      out.blockB = hasB ? blkB : null;
      out.sShift = shA;
      out.sShiftB = shB;
      out.splitU = splitU;
      out.invCellM = blkA ? 1 / blkA.cellM : 0;
      out.invCellMB = blkB ? 1 / blkB.cellM : 0;
      out.mode = 4;
      return;
    }
    gullyBlock = blkA;
  } else if (np === 1) {
    gullyBlock = provinces[0] as ProvinceCarve;
  } else {
    return;
  }

  if (!gullyBlock) {
    out.mode = 1;
    return;
  }

  const sShift = relSOffset(gullyBlock, sMin, C);
  const rs0 = sMin - gullyBlock.originS + sShift;
  const rs1 = sMax - gullyBlock.originS + sShift;
  const ru0 = uMin - gullyBlock.originU;
  const ru1 = uMax - gullyBlock.originU;
  const invCM = 1 / gullyBlock.cellM;
  const iMin = Math.floor(rs0 * invCM);
  const iMax = Math.floor(rs1 * invCM);
  const jMin = Math.floor(ru0 * invCM);
  const jMax = Math.floor(ru1 * invCM);

  if (iMax < 0 || iMin >= gullyBlock.nx || jMax < 0 || jMin >= gullyBlock.ny) {
    out.mode = 1;
    return;
  }
  if (!blockHasAnyGullyInBox(gullyBlock, sMin, sMax, uMin, uMax, sShift)) {
    out.mode = 1;
    return;
  }

  out.block = gullyBlock;
  out.sShift = sShift;
  out.invCellM = invCM;
  if (iMin === iMax && jMin === jMax) {
    const cell = jMin * gullyBlock.nx + iMin;
    const dir = gullyBlock.gullyDir[cell] as number;
    out.cell = cell;
    out.dir = dir;
    out.cellOriginX = iMin * gullyBlock.cellM;
    out.cellOriginY = jMin * gullyBlock.cellM;
    const diag = (dir & 1) === 1;
    const ex = diag ? (GULLY_DI[dir] as number) * Math.SQRT1_2 : (GULLY_DI[dir] as number);
    const ey = diag ? (GULLY_DJ[dir] as number) * Math.SQRT1_2 : (GULLY_DJ[dir] as number);
    out.gullyNegEy = -ey;
    out.gullyEx = ex;
    out.gullySeed = (gullyBlock.provinceId * 0x9e37_79b1 + cell) | 0;
    out.mode = 2;
  } else {
    out.mode = 3;
  }
}

/**
 * Check whether `(sAbs, u)` in a single-cell dry upland tile (`mode === 2`) lies strictly outside
 * every possible gully band (including `+-1 m` stencil neighbours when `stencilMargin` is true).
 * Returns `true` when guaranteed `gullyDepth === 0` (eliminating `vnoise` hashes on ~61% of points).
 */
function isOutsideSingleCellGullyBand(
  fast: TileCarveFast,
  sAbs: number,
  u: number,
  bandHalfM: number,
  pass2Kernel?: LifePass2Kernel | null,
): boolean {
  const p = fast.block as ProvinceCarve;
  const lx = sAbs - p.originS + fast.sShift - fast.cellOriginX;
  const ly = u - p.originU - fast.cellOriginY;
  if (pass2Kernel) {
    return (
      pass2Kernel.isOutsideGullyBand(
        lx,
        ly,
        fast.gullyNegEy,
        fast.gullyEx,
        fast.gullySeed,
        bandHalfM,
      ) !== 0
    );
  }
  const c = lx * fast.gullyNegEy + ly * fast.gullyEx;
  const line = Math.floor(c * INV_GULLY_SPACING_M);
  const jitter = ((hash2(fast.gullySeed, line, 7) >>> 0) * INV_2_32 - 0.5) * 0.4;
  const off = c - (line + 0.5 + jitter) * GULLY_SPACING_M;
  return (off < 0 ? -off : off) >= bandHalfM;
}

function evalCarveFast(fast: TileCarveFast, sAbs: number, u: number, base: number): number {
  const mode = fast.mode;
  if (mode === 1) return base;
  if (mode === 2) {
    const p = fast.block as ProvinceCarve;
    const rs = sAbs - p.originS + fast.sShift;
    const ru = u - p.originU;
    const g = gullyDepth(p, fast.cell, fast.dir, rs, ru);
    return g > 0 ? base - g : base;
  }
  let p: ProvinceCarve | null;
  let shift: number;
  let invCM: number;
  if (mode === 4) {
    if (u < fast.splitU) {
      p = fast.block;
      shift = fast.sShift;
      invCM = fast.invCellM;
    } else {
      p = fast.blockB;
      shift = fast.sShiftB;
      invCM = fast.invCellMB;
    }
    if (!p) return base;
  } else {
    p = fast.block as ProvinceCarve;
    shift = fast.sShift;
    invCM = fast.invCellM;
  }
  const rs = sAbs - p.originS + shift;
  const ru = u - p.originU;
  const ci = Math.floor(rs * invCM);
  const cj = Math.floor(ru * invCM);
  if (ci >= 0 && cj >= 0 && ci < p.nx && cj < p.ny) {
    const cell = cj * p.nx + ci;
    const dir = p.gullyDir[cell] as number;
    if (dir !== 255) {
      const g = gullyDepth(p, cell, dir, rs, ru);
      if (g > 0) return base - g;
    }
  }
  return base;
}

/**
 * Batch evaluate expected tree density (`trees/m^2`) for `speciesIndex` over `count` terrain
 * samples `(h, slope, uAbs, provWeight, provCover, coverNoiseFactor, clumpFactor, surfaceM)`
 * packed at stride `8` in `inputs`. Uses `life-pass2-kernel` WASM when available (`0`-ULP parity
 * with `speciesDensity`), falling back cleanly to pure TypeScript.
 */
export function evalSpeciesHabitatBatch(
  ctx: RingContext,
  speciesIndex: number,
  inputs: Float64Array,
  count: number,
  out: Float64Array,
): void {
  const pctx = getPlantContext(ctx);
  if (!Number.isInteger(speciesIndex) || speciesIndex < 0 || speciesIndex >= pctx.species.length) {
    throw new RangeError(
      `evalSpeciesHabitatBatch: speciesIndex ${speciesIndex} out of range [0, ${pctx.species.length})`,
    );
  }
  const n = Math.max(0, Math.min(count | 0, Math.floor(inputs.length / 8), out.length));
  if (n === 0) return;
  const sp = pctx.species[speciesIndex] as CompiledPlantSpecies;
  if (!sp.isTree) {
    out.fill(0, 0, n);
    return;
  }

  const pass2 = getLifePass2Kernel();
  if (pass2) {
    ensureLifePass2RingParams(ctx, pass2);
    pass2.ensureSpeciesParams(
      ctx.ringKey,
      sp.index,
      sp.altMinM,
      sp.altMaxM,
      sp.altEdgeM,
      sp.data.waterAffinity,
      sp.slopeMaxRise,
      sp.allowedMatMask,
    );
    let offset = 0;
    while (offset < n) {
      const chunk = Math.min(MAX_LIFE_HABITAT_BATCH, n - offset);
      pass2.batchInF64.set(inputs.subarray(offset * 8, (offset + chunk) * 8));
      pass2.evalSpeciesHabitatBatch(chunk, sp.densityPerM2);
      out.set(pass2.batchOutF64.subarray(0, chunk), offset);
      offset += chunk;
    }
    return;
  }

  const ids = ctx.materialIds;
  const slope085 = sp.slopeMaxRise * 0.85;
  for (let i = 0; i < n; i++) {
    const base = i * 8;
    const h = inputs[base] as number;
    const slope = inputs[base + 1] as number;
    if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM || slope > sp.slopeMaxRise) {
      out[i] = 0;
      continue;
    }
    const provWeight = inputs[base + 3] as number;
    const provCover = inputs[base + 4] as number;
    if (provWeight <= 0 || provCover <= 0) {
      out[i] = 0;
      continue;
    }
    const uAbs = inputs[base + 2] as number;
    const surfaceM = inputs[base + 7] as number;
    const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
    if (matId === ids.water || matId === ids.foundation || sp.allowedMat[matId] === 0) {
      out[i] = 0;
      continue;
    }
    const matFactor = materialCoverFactor(ctx, matId);
    const coverSlopeFactor = 1 - smoothstep(0.45, 1.15, slope);
    const coverAltFactor = 1 - smoothstep(1400, 2100, h);
    const shoreFactor = 0.55 + 0.45 * smoothstep(0, 6, h);
    const coverNoiseFactor = inputs[base + 5] as number;
    const cover = clamp(
      provCover * matFactor * coverSlopeFactor * coverAltFactor * shoreFactor * coverNoiseFactor,
      0,
      1,
    );
    if (cover <= 0) {
      out[i] = 0;
      continue;
    }
    const spSlopeFade = 1 - smoothstep(slope085, sp.slopeMaxRise, slope);
    let spAltFade = 1;
    if (sp.altEdgeM > 0) {
      spAltFade =
        smoothstep(sp.altMinM, sp.altMinM + sp.altEdgeM, h) *
        (1 - smoothstep(sp.altMaxM - sp.altEdgeM, sp.altMaxM, h));
    }
    const wetness = (1 - smoothstep(0, 60, h)) * 0.9 - smoothstep(350, 1400, h) * 0.85;
    const affDiff = wetness - sp.data.waterAffinity;
    const affMatch = clamp(1 - (affDiff < 0 ? -affDiff : affDiff) * 0.5, 0, 1);
    const affinityFactor = 0.65 + 0.55 * affMatch;
    const altAff = spAltFade * affinityFactor;
    const clumpFactor = inputs[base + 6] as number;
    out[i] = sp.densityPerM2 * provWeight * cover * spSlopeFade * altAff * clumpFactor;
  }
}

/** Populate `LifePass2Kernel` ring-invariant material cover & water constants cleanly. */
export function ensureLifePass2RingParams(ctx: RingContext, pass2Kernel: LifePass2Kernel): void {
  const ids = ctx.materialIds;
  pass2Kernel.ensureRingParams(
    ctx.ringKey,
    ctx.builderSeaOffset,
    ctx.waterLevelM,
    ctx.foundationBandM,
    materialCoverFactor(ctx, ids.snow),
    materialCoverFactor(ctx, ids.rock),
    materialCoverFactor(ctx, ids.sand),
    materialCoverFactor(ctx, ids.grass),
  );
}

/**
 * Pass 2 terrain evaluation: evaluates center ground/water first, then `dhds` before `dhdu`,
 * rejecting early on height, submerged river/lake surface, altitude, best material, and `dhds`
 * slope bounds before computing `dhdu`. Uses a hoisted tile `CarveSet`, active-site Voronoi
 * province bounds, and the WASM shared-cell stencil noise kernel when available while remaining
 * bit-identical to `groundAndWaterAt` / `heightAt`.
 * Returns terrain `h` on acceptance, or `-1` on rejection.
 */
/**
 * Slope- and convex-ridge-aware downward trunk base embed (`#5432`).
 * Seats flared collars flush on steep slopes and convex ridge crests even under coarser
 * terrain clipmap LODs while preserving `h > waterLevelM` and leaving flat ground untouched.
 */
function applySlopeRidgeEmbed(
  h: number,
  lapS: number,
  lapU: number,
  slope: number,
  waterLevelM: number,
): number {
  const ridgeDrop = (lapS + lapU) * 0.5;
  const slopeEmbed = Math.min(0.45, Math.max(0, (slope - 0.15) * 0.45));
  const ridgeEmbed = Math.min(0.55, Math.max(0, (ridgeDrop - 0.05) * 0.85));
  const totalEmbed = Math.min(0.75, slopeEmbed + ridgeEmbed);
  const waterCap = Math.max(0, (h - waterLevelM) * 0.5);
  return h - Math.min(totalEmbed, waterCap);
}

function evalCustomGeneratorTerrainProb(
  ctx: RingContext,
  customGen: WorldGenerator,
  profile: GeneratorCanopyProfile | null,
  sp: CompiledPlantSpecies,
  nTs0: number,
  nS: number,
  u: number,
  uAccept: number,
  preWeight: number,
  preCover: number,
): number {
  const h = customGen.heightAt(ctx, nTs0, nS, u);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return -1;

  const ids = ctx.materialIds;
  const matId = customGen.materialAt(ctx, nTs0, nS, u, h);
  if (matId === ids.water || matId === ids.foundation || sp.allowedMat[matId] === 0) return -1;

  const matFactor = materialCoverFactorFor(ctx, matId, profile);
  if (matFactor <= 0) return -1;

  const altStartM = profile ? profile.altFadeStartM : 1400;
  const altEndM = profile ? profile.altFadeEndM : 2100;
  const coverAltFactor = h <= altStartM ? 1 : 1 - smoothstep(altStartM, altEndM, h);
  if (coverAltFactor <= 0) return -1;

  const shoreMin = profile ? profile.shoreMinFactor : 0.55;
  const shoreBlend = profile ? profile.shoreBlendM : 6;
  const shoreFactor =
    h >= shoreBlend ? 1 : shoreMin + (1 - shoreMin) * smoothstep(0, shoreBlend, h);

  let spAltFade = 1;
  if (sp.altEdgeM > 0) {
    const lowEnd = sp.altMinM + sp.altEdgeM;
    const highStart = sp.altMaxM - sp.altEdgeM;
    if (h < lowEnd || h > highStart) {
      spAltFade =
        (h < lowEnd ? smoothstep(sp.altMinM, lowEnd, h) : 1) *
        (h > highStart ? 1 - smoothstep(highStart, sp.altMaxM, h) : 1);
    }
  }
  const baseWetness =
    (h < 60 ? (1 - smoothstep(0, 60, h)) * 0.9 : 0) -
    (h > 350 ? smoothstep(350, 1400, h) * 0.85 : 0);
  const wetness = profile ? clamp(baseWetness + profile.moistureBias, -1, 1) : baseWetness;
  const affDiff = wetness - sp.data.waterAffinity;
  const affMatch = clamp(1 - (affDiff < 0 ? -affDiff : affDiff) * 0.5, 0, 1);
  const affinityFactor = 0.65 + 0.55 * affMatch;

  const baseCovAfterH = preCover * coverAltFactor * shoreFactor;
  const baseProbAfterH = preWeight * spAltFade * affinityFactor;
  if (uAccept >= baseProbAfterH * Math.min(1, baseCovAfterH * matFactor)) return -1;

  let tsP = nTs0;
  let sP = nS + 1;
  let tsM = nTs0;
  let sM = nS - 1;
  if (sP >= TILE_BASE_M) {
    sP -= TILE_BASE_M;
    tsP += 1;
    if (tsP >= ctx.tilesAround0) tsP = 0;
  }
  if (sM < 0) {
    sM += TILE_BASE_M;
    tsM -= 1;
    if (tsM < 0) tsM = ctx.tilesAround0 - 1;
  }

  const hPlusS = customGen.heightAt(ctx, tsP, sP, u);
  const hMinusS = customGen.heightAt(ctx, tsM, sM, u);
  const dhds = (hPlusS - hMinusS) * 0.5;
  const absDhds = dhds < 0 ? -dhds : dhds;
  if (absDhds > sp.slopeMaxRise) return -1;

  const hPlusU = customGen.heightAt(ctx, nTs0, nS, u + 1);
  const hMinusU = customGen.heightAt(ctx, nTs0, nS, u - 1);
  const dhdu = (hPlusU - hMinusU) * 0.5;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
  if (slope > sp.slopeMaxRise) return -1;

  const slopeStart = profile ? profile.slopeFadeStart : 0.45;
  const slopeEnd = profile ? profile.slopeFadeEnd : 1.15;
  const coverSlopeFactor = slope <= slopeStart ? 1 : 1 - smoothstep(slopeStart, slopeEnd, slope);
  const cover = clamp(baseCovAfterH * matFactor * coverSlopeFactor, 0, 1);
  if (cover <= 0) return -1;

  const spSlopeFade =
    slope <= sp.slopeMaxRise * 0.85
      ? 1
      : 1 - smoothstep(sp.slopeMaxRise * 0.85, sp.slopeMaxRise, slope);
  const exactP = baseProbAfterH * cover * spSlopeFade;
  if (uAccept >= exactP) return -1;
  const lapS = Math.max(0, h - (hPlusS + hMinusS) * 0.5);
  const lapU = Math.max(0, h - (hPlusU + hMinusU) * 0.5);
  return applySlopeRidgeEmbed(h, lapS, lapU, slope, ctx.waterLevelM);
}

export function evalCellTerrainProb(
  ctx: RingContext,
  sp: CompiledPlantSpecies,
  nTs0: number,
  nS: number,
  u: number,
  uAbs: number,
  uAccept: number,
  preWeight: number,
  preCover: number,
  carveSet?: CarveSet,
  bounds?: TileProvinceBounds,
  kernel?: PlacementNoiseKernel | null,
  carveFast?: TileCarveFast,
  pass2Kernel: LifePass2Kernel | null = null,
): number {
  if (ctx.spec.ends === 'caps') {
    const optBands = getPlantContext(ctx).optionBBandPairs;
    if (optBands > 0) {
      let optSNorm = (nTs0 + nS * INV_TILE_BASE) * ctx.invTilesAround0;
      if (optSNorm >= 1) optSNorm = 0;
      if (isOptionBPhaseInWindow(optSNorm, optBands)) return -1;
    }
  }
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  if (customGen !== null) {
    return evalCustomGeneratorTerrainProb(
      ctx,
      customGen,
      getPlantContext(ctx).generatorProfile,
      sp,
      nTs0,
      nS,
      u,
      uAccept,
      preWeight,
      preCover,
    );
  }
  const pass2 = pass2Kernel;
  if (pass2) {
    ensureLifePass2RingParams(ctx, pass2);
    pass2.ensureSpeciesParams(
      ctx.ringKey,
      sp.index,
      sp.altMinM,
      sp.altMaxM,
      sp.altEdgeM,
      sp.data.waterAffinity,
      sp.slopeMaxRise,
      sp.allowedMatMask,
    );
  }
  const interiorS = nS >= 1 && nS < TILE_BASE_M - 1;
  const sAbs = nTs0 * TILE_BASE_M + nS;
  let singleStyle = bounds ? bounds.singleStyle : -1;
  let useSingle = singleStyle >= 0;
  const useActive = Boolean(bounds?.activeExact);
  const wasm = kernel ?? null;

  let spAmp = 0;
  let spRidgeW = 0;
  let spTerraceStep = 0;
  let centerHasTerrace = false;
  let doRidgedWasm = 1;
  let rowYB = 0;
  let rowBands = 0;
  let rowRimScale = 0;
  let rowYL = 0;
  let centerXB = 0;
  let centerXL = 0;

  const uNorm = u * ctx.invHalfWidthM;
  const tilePosS = nTs0 + nS * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;

  // On border tiles, promote candidates well inside one province's interior (>= 1 m stencil
  // margin from the blend zone) to the single-province fast path so dx/dy skip Voronoi evals
  // and non-ridged provinces skip the 12 ridged noise octaves.
  let centerBlendReady = false;
  if (!useSingle && useActive && bounds) {
    const candSingle = evalActiveProvinceInto(
      bounds,
      sNorm * ctx.provincePeriodS,
      uNorm * (PROVINCE_U_CELLS * 0.5),
      scratchBlend,
    );
    centerBlendReady = true;
    if (candSingle >= 0) {
      singleStyle = candSingle;
      useSingle = true;
    }
  }

  let baseCenter: number;
  if (wasm) {
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNorm,
      rowBuilder,
    );
    rowYB = rowBuilder.yB;
    rowBands = rowBuilder.bands;
    rowRimScale = evalRimScale(uAbs);
    rowYL = u * INV_LOCAL_CELL0;
    centerXB = sNorm * ctx.builderPeriodS;
    centerXL = tilePosS * INV_LOCAL_TILES;
    if (centerXL >= ctx.localPeriodS) centerXL = 0;

    if (useSingle) {
      const entry = ctx.provinceStyles[singleStyle] as ProvinceStyleEntry;
      spAmp = entry.heightAmplitudeM;
      spRidgeW = entry.ridgeWeight;
      spTerraceStep = entry.terraceStepM;
      centerHasTerrace = spTerraceStep > 0;
      doRidgedWasm = spRidgeW > 0 ? 1 : 0;
    } else {
      if (!centerBlendReady) {
        sampleProvinceInto(ctx, sNorm, uNorm, scratchBlend);
      }
      doRidgedWasm = useActive && bounds ? (bounds.activeAnyRidge ? 1 : 0) : 1;
      centerHasTerrace =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, scratchBlend) : false;
      spAmp = scratchBlend.heightAmplitudeM;
      spRidgeW = scratchBlend.ridgeWeight;
    }

    wasm.evalCenter(
      centerXL,
      rowYL,
      centerXB,
      rowYB,
      ctx.localPeriodS,
      ctx.builderPeriodS,
      doRidgedWasm,
      centerHasTerrace ? 1 : 0,
    );
    baseCenter = combineWasmBaseHeight(
      ctx,
      wasm.out,
      0,
      rowBands,
      rowRimScale,
      spAmp,
      spRidgeW,
      centerHasTerrace,
      spTerraceStep,
      useSingle ? null : scratchBlend,
    );
  } else if (useSingle) {
    const entry = ctx.provinceStyles[singleStyle] as ProvinceStyleEntry;
    spAmp = entry.heightAmplitudeM;
    spRidgeW = entry.ridgeWeight;
    spTerraceStep = entry.terraceStepM;
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNorm,
      rowBuilder,
    );
    rowYB = rowBuilder.yB;
    rowBands = rowBuilder.bands;
    rowRimScale = evalRimScale(uAbs);
    rowYL = u * INV_LOCAL_CELL0;
    centerXB = sNorm * ctx.builderPeriodS;
    centerXL = tilePosS * INV_LOCAL_TILES;
    if (centerXL >= ctx.localPeriodS) centerXL = 0;
    baseCenter = evalBaseHeightSingleProvHoisted(
      ctx,
      nTs0,
      nS,
      rowYB,
      rowBands,
      rowRimScale,
      rowYL,
      spAmp,
      spRidgeW,
      spTerraceStep,
    );
  } else {
    baseCenter = evalBaseHeightNormalised(ctx, nTs0, nS, u, TERRAIN_OCTAVES);
  }

  const useFastCarve = carveFast !== undefined && carveFast.mode !== 0;
  let stencilNoGully = false;
  let h: number;
  let surfaceM: number;
  if (useFastCarve) {
    if (carveFast.mode === 1) {
      h = baseCenter;
      stencilNoGully = true;
    } else if (
      carveFast.mode === 2 &&
      isOutsideSingleCellGullyBand(carveFast, sAbs, u, GULLY_STENCIL_BAND_HALF_M, pass2)
    ) {
      h = baseCenter;
      stencilNoGully = true;
    } else {
      h = evalCarveFast(carveFast, sAbs, u, baseCenter);
    }
    if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return -1;
    surfaceM = Number.NaN;
  } else {
    h = carveSet
      ? carveInSet(carveSet, sAbs, u, baseCenter, true, plantWater)
      : carvePoint(ctx, nTs0, nS, u, baseCenter, true, plantWater);
    if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return -1;
    surfaceM = plantWater.surfaceM;
    if (h < surfaceM) return -1;
  }

  let coverAltFactor = 0;
  let shoreFactor = 0;
  let spAltFade = 1;
  let affinityFactor = 0;
  let snowLineM = 1100;
  let bestMatForH = 0;
  let baseCovAfterH = 0;
  let baseProbAfterH = 0;
  const ids = ctx.materialIds;

  if (pass2) {
    if (pass2.evalPostH(h, uAbs, uAccept, preWeight, preCover) === 0) return -1;
  } else {
    coverAltFactor = h <= 1400 ? 1 : 1 - smoothstep(1400, 2100, h);
    if (coverAltFactor <= 0) return -1;
    shoreFactor = h >= 6 ? 1 : 0.55 + 0.45 * smoothstep(0, 6, h);
    if (sp.altEdgeM > 0) {
      const lowEnd = sp.altMinM + sp.altEdgeM;
      const highStart = sp.altMaxM - sp.altEdgeM;
      if (h < lowEnd || h > highStart) {
        spAltFade =
          (h < lowEnd ? smoothstep(sp.altMinM, lowEnd, h) : 1) *
          (h > highStart ? 1 - smoothstep(highStart, sp.altMaxM, h) : 1);
      }
    }
    const wetness =
      (h < 60 ? (1 - smoothstep(0, 60, h)) * 0.9 : 0) -
      (h > 350 ? smoothstep(350, 1400, h) * 0.85 : 0);
    const affDiff = wetness - sp.data.waterAffinity;
    const affMatch = clamp(1 - (affDiff < 0 ? -affDiff : affDiff) * 0.5, 0, 1);
    affinityFactor = 0.65 + 0.55 * affMatch;

    if (h >= 650 && uAbs > 0.75) {
      snowLineM = 1100 - 450 * smoothstep(0.75, 1.0, uAbs);
    }
    if (h >= snowLineM && sp.allowedMat[ids.snow] !== 0) {
      const c = materialCoverFactor(ctx, ids.snow);
      if (c > bestMatForH) bestMatForH = c;
    }
    if (sp.allowedMat[ids.rock] !== 0) {
      const c = materialCoverFactor(ctx, ids.rock);
      if (c > bestMatForH) bestMatForH = c;
    }
    if (h < 700) {
      if (h <= 18 && sp.allowedMat[ids.sand] !== 0) {
        const c = materialCoverFactor(ctx, ids.sand);
        if (c > bestMatForH) bestMatForH = c;
      }
      if (sp.allowedMat[ids.grass] !== 0) {
        const c = materialCoverFactor(ctx, ids.grass);
        if (c > bestMatForH) bestMatForH = c;
      }
    }
    if (bestMatForH <= 0) return -1;

    baseCovAfterH = preCover * coverAltFactor * shoreFactor;
    baseProbAfterH = preWeight * spAltFade * affinityFactor;
    const upperAfterH = baseProbAfterH * Math.min(1, baseCovAfterH * bestMatForH);
    if (uAccept >= upperAfterH) return -1;
  }

  // Evaluate dhds first: since slope >= |dhds|, we can reject steep cliffs or low-slope-cover cells
  // before evaluating dhdu.
  let tsP = nTs0;
  let sP = nS + 1;
  let tsM = nTs0;
  let sM = nS - 1;
  if (!interiorS) {
    if (sP >= TILE_BASE_M) {
      sP -= TILE_BASE_M;
      tsP += 1;
      if (tsP >= ctx.tilesAround0) tsP = 0;
    }
    if (sM < 0) {
      sM += TILE_BASE_M;
      tsM -= 1;
      if (tsM < 0) tsM = ctx.tilesAround0 - 1;
    }
  }

  let bP: number;
  let bM: number;
  if (wasm) {
    const tilePosSP = tsP + sP * INV_TILE_BASE;
    let sNormP = tilePosSP * ctx.invTilesAround0;
    if (sNormP >= 1) sNormP = 0;
    let xLP = tilePosSP * INV_LOCAL_TILES;
    if (xLP >= ctx.localPeriodS) xLP = 0;
    const xBP = sNormP * ctx.builderPeriodS;

    const tilePosSM = tsM + sM * INV_TILE_BASE;
    let sNormM = tilePosSM * ctx.invTilesAround0;
    if (sNormM >= 1) sNormM = 0;
    let xLM = tilePosSM * INV_LOCAL_TILES;
    if (xLM >= ctx.localPeriodS) xLM = 0;
    const xBM = sNormM * ctx.builderPeriodS;

    if (useSingle) {
      wasm.evalDxPair(
        xLP,
        xLM,
        xBP,
        xBM,
        ctx.localPeriodS,
        ctx.builderPeriodS,
        doRidgedWasm,
        centerHasTerrace ? 1 : 0,
      );
      bP = combineWasmBaseHeight(
        ctx,
        wasm.out,
        0,
        rowBands,
        rowRimScale,
        spAmp,
        spRidgeW,
        centerHasTerrace,
        spTerraceStep,
        null,
      );
      bM = combineWasmBaseHeight(
        ctx,
        wasm.out,
        5,
        rowBands,
        rowRimScale,
        spAmp,
        spRidgeW,
        centerHasTerrace,
        spTerraceStep,
        null,
      );
    } else {
      const yP = uNorm * (PROVINCE_U_CELLS * 0.5);
      if (useActive && bounds) {
        let xPP = sNormP * ctx.provincePeriodS;
        let xPM = sNormM * ctx.provincePeriodS;
        if (bounds.activeWrap) {
          const halfP = ctx.provincePeriodS * 0.5;
          const cx = bounds.activeCenterX;
          if (xPP - cx > halfP) xPP -= ctx.provincePeriodS;
          else if (xPP - cx < -halfP) xPP += ctx.provincePeriodS;
          if (xPM - cx > halfP) xPM -= ctx.provincePeriodS;
          else if (xPM - cx < -halfP) xPM += ctx.provincePeriodS;
        }
        evalActiveProvinceInto(bounds, xPP, yP, scratchBlendP);
        evalActiveProvinceInto(bounds, xPM, yP, scratchBlendM);
      } else {
        sampleProvinceInto(ctx, sNormP, uNorm, scratchBlendP);
        sampleProvinceInto(ctx, sNormM, uNorm, scratchBlendM);
      }
      const terP =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, scratchBlendP) : false;
      const terM =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, scratchBlendM) : false;
      if (terP === terM) {
        wasm.evalDxPair(
          xLP,
          xLM,
          xBP,
          xBM,
          ctx.localPeriodS,
          ctx.builderPeriodS,
          doRidgedWasm,
          terP ? 1 : 0,
        );
        bP = combineWasmBaseHeight(
          ctx,
          wasm.out,
          0,
          rowBands,
          rowRimScale,
          scratchBlendP.heightAmplitudeM,
          scratchBlendP.ridgeWeight,
          terP,
          0,
          scratchBlendP,
        );
        bM = combineWasmBaseHeight(
          ctx,
          wasm.out,
          5,
          rowBands,
          rowRimScale,
          scratchBlendM.heightAmplitudeM,
          scratchBlendM.ridgeWeight,
          terM,
          0,
          scratchBlendM,
        );
      } else {
        bP = evalBaseHeightNormalised(ctx, tsP, sP, u, TERRAIN_OCTAVES);
        bM = evalBaseHeightNormalised(ctx, tsM, sM, u, TERRAIN_OCTAVES);
      }
    }
  } else if (useSingle) {
    bP = evalBaseHeightSingleProvHoisted(
      ctx,
      tsP,
      sP,
      rowYB,
      rowBands,
      rowRimScale,
      rowYL,
      spAmp,
      spRidgeW,
      spTerraceStep,
    );
    bM = evalBaseHeightSingleProvHoisted(
      ctx,
      tsM,
      sM,
      rowYB,
      rowBands,
      rowRimScale,
      rowYL,
      spAmp,
      spRidgeW,
      spTerraceStep,
    );
  } else {
    bP = evalBaseHeightNormalised(ctx, tsP, sP, u, TERRAIN_OCTAVES);
    bM = evalBaseHeightNormalised(ctx, tsM, sM, u, TERRAIN_OCTAVES);
  }

  const sAbsP = interiorS ? sAbs + 1 : tsP * TILE_BASE_M + sP;
  const sAbsM = interiorS ? sAbs - 1 : tsM * TILE_BASE_M + sM;
  const hPlusS = stencilNoGully
    ? bP
    : useFastCarve
      ? evalCarveFast(carveFast, sAbsP, u, bP)
      : carveSet
        ? carveInSet(carveSet, sAbsP, u, bP, true, null)
        : carvePoint(ctx, tsP, sP, u, bP, true, null);
  const hMinusS = stencilNoGully
    ? bM
    : useFastCarve
      ? evalCarveFast(carveFast, sAbsM, u, bM)
      : carveSet
        ? carveInSet(carveSet, sAbsM, u, bM, true, null)
        : carvePoint(ctx, tsM, sM, u, bM, true, null);
  let dhds = 0;
  if (pass2) {
    if (pass2.evalDhdsUpper(hPlusS, hMinusS, h, uAccept) === 0) return -1;
  } else {
    dhds = (hPlusS - hMinusS) * 0.5;
    const absDhds = dhds < 0 ? -dhds : dhds;
    if (absDhds > sp.slopeMaxRise) return -1;

    if (absDhds > 0.35 || sp.slopeMaxRise > 0) {
      const covSlopeUB = absDhds <= 0.45 ? 1 : 1 - smoothstep(0.45, 1.15, absDhds);
      const spSlopeUB =
        absDhds <= sp.slopeMaxRise * 0.85
          ? 1
          : 1 - smoothstep(sp.slopeMaxRise * 0.85, sp.slopeMaxRise, absDhds);
      let matUB = bestMatForH;
      if (absDhds >= 0.55) {
        matUB = 0;
        if (h >= snowLineM && sp.allowedMat[ids.snow] !== 0) {
          const c = materialCoverFactor(ctx, ids.snow);
          if (c > matUB) matUB = c;
        }
        if (sp.allowedMat[ids.rock] !== 0) {
          const c = materialCoverFactor(ctx, ids.rock);
          if (c > matUB) matUB = c;
        }
      } else if (absDhds >= 0.35 && h <= 18 && bestMatForH === materialCoverFactor(ctx, ids.sand)) {
        matUB = sp.allowedMat[ids.rock] !== 0 ? materialCoverFactor(ctx, ids.rock) : 0;
        if (sp.allowedMat[ids.grass] !== 0) {
          const gc = materialCoverFactor(ctx, ids.grass);
          if (gc > matUB) matUB = gc;
        }
      }
      const upperAfterDhds =
        baseProbAfterH * Math.min(1, baseCovAfterH * matUB * covSlopeUB) * spSlopeUB;
      if (uAccept >= upperAfterDhds) return -1;
    }
  }

  const uP = u + 1;
  const uM = u - 1;
  let bPU: number;
  let bMU: number;
  if (wasm) {
    const uNormP = uP * ctx.invHalfWidthM;
    const uNormM = uM * ctx.invHalfWidthM;
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNormP,
      rowBuilderP,
    );
    evalBuilderRowTerms(
      ctx.builderSkew,
      ctx.builderBandPhase,
      ctx.builderBandAmp,
      uNormM,
      rowBuilderM,
    );
    const rimP = evalRimScale(uNormP < 0 ? -uNormP : uNormP);
    const rimM = evalRimScale(uNormM < 0 ? -uNormM : uNormM);
    const yLP = uP * INV_LOCAL_CELL0;
    const yLM = uM * INV_LOCAL_CELL0;

    if (useSingle) {
      wasm.evalDyPair(
        yLP,
        yLM,
        rowBuilderP.yB,
        rowBuilderM.yB,
        doRidgedWasm,
        centerHasTerrace ? 1 : 0,
      );
      bPU = combineWasmBaseHeight(
        ctx,
        wasm.out,
        0,
        rowBuilderP.bands,
        rimP,
        spAmp,
        spRidgeW,
        centerHasTerrace,
        spTerraceStep,
        null,
      );
      bMU = combineWasmBaseHeight(
        ctx,
        wasm.out,
        5,
        rowBuilderM.bands,
        rimM,
        spAmp,
        spRidgeW,
        centerHasTerrace,
        spTerraceStep,
        null,
      );
    } else {
      const xP = sNorm * ctx.provincePeriodS;
      const yScale = PROVINCE_U_CELLS * 0.5;
      if (useActive && bounds) {
        evalActiveProvinceInto(bounds, xP, uNormP * yScale, scratchBlendP);
        evalActiveProvinceInto(bounds, xP, uNormM * yScale, scratchBlendM);
      } else {
        sampleProvinceInto(ctx, sNorm, uNormP, scratchBlendP);
        sampleProvinceInto(ctx, sNorm, uNormM, scratchBlendM);
      }
      const terP =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, scratchBlendP) : false;
      const terM =
        !useActive || bounds?.activeAnyTerrace ? blendHasTerrace(ctx, scratchBlendM) : false;
      if (terP === terM) {
        wasm.evalDyPair(yLP, yLM, rowBuilderP.yB, rowBuilderM.yB, doRidgedWasm, terP ? 1 : 0);
        bPU = combineWasmBaseHeight(
          ctx,
          wasm.out,
          0,
          rowBuilderP.bands,
          rimP,
          scratchBlendP.heightAmplitudeM,
          scratchBlendP.ridgeWeight,
          terP,
          0,
          scratchBlendP,
        );
        bMU = combineWasmBaseHeight(
          ctx,
          wasm.out,
          5,
          rowBuilderM.bands,
          rimM,
          scratchBlendM.heightAmplitudeM,
          scratchBlendM.ridgeWeight,
          terM,
          0,
          scratchBlendM,
        );
      } else {
        bPU = evalBaseHeightNormalised(ctx, nTs0, nS, uP, TERRAIN_OCTAVES);
        bMU = evalBaseHeightNormalised(ctx, nTs0, nS, uM, TERRAIN_OCTAVES);
      }
    }
  } else if (useSingle) {
    bPU = evalBaseHeightSingleProvAtU(ctx, centerXB, centerXL, uP, spAmp, spRidgeW, spTerraceStep);
    bMU = evalBaseHeightSingleProvAtU(ctx, centerXB, centerXL, uM, spAmp, spRidgeW, spTerraceStep);
  } else {
    bPU = evalBaseHeightNormalised(ctx, nTs0, nS, uP, TERRAIN_OCTAVES);
    bMU = evalBaseHeightNormalised(ctx, nTs0, nS, uM, TERRAIN_OCTAVES);
  }

  const hPlusU = stencilNoGully
    ? bPU
    : useFastCarve
      ? evalCarveFast(carveFast, sAbs, uP, bPU)
      : carveSet
        ? carveInSet(carveSet, sAbs, uP, bPU, true, null)
        : carvePoint(ctx, nTs0, nS, uP, bPU, true, null);
  const hMinusU = stencilNoGully
    ? bMU
    : useFastCarve
      ? evalCarveFast(carveFast, sAbs, uM, bMU)
      : carveSet
        ? carveInSet(carveSet, sAbs, uM, bMU, true, null)
        : carvePoint(ctx, nTs0, nS, uM, bMU, true, null);
  if (pass2) {
    return pass2.evalFinalAccept(hPlusU, hMinusU, h, uAbs, uAccept, surfaceM);
  }
  const dhdu = (hPlusU - hMinusU) * 0.5;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
  if (slope > sp.slopeMaxRise) return -1;

  const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  if (matId === ids.water || matId === ids.foundation || sp.allowedMat[matId] === 0) return -1;

  const matFactor = materialCoverFactor(ctx, matId);
  const coverSlopeFactor = slope <= 0.45 ? 1 : 1 - smoothstep(0.45, 1.15, slope);
  const cover = clamp(baseCovAfterH * matFactor * coverSlopeFactor, 0, 1);
  if (cover <= 0) return -1;

  const spSlopeFade =
    slope <= sp.slopeMaxRise * 0.85
      ? 1
      : 1 - smoothstep(sp.slopeMaxRise * 0.85, sp.slopeMaxRise, slope);
  const exactP = baseProbAfterH * cover * spSlopeFade;
  if (uAccept >= exactP) return -1;
  const lapS = Math.max(0, h - (hPlusS + hMinusS) * 0.5);
  const lapU = Math.max(0, h - (hPlusU + hMinusU) * 0.5);
  return applySlopeRidgeEmbed(h, lapS, lapU, slope, ctx.waterLevelM);
}
