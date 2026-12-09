// Deterministic seeded plant cover and per-species density fields (task `worldgen-plants`).
// Pure exact arithmetic + @arcward/detmath + @arcward/noise + @arcward/rng only.
import { type PlantSpecies, plantSpecies } from '@arcward/content';
import { type MaterialId, PLANT_TILE_LEVEL, TILE_BASE_M } from '@arcward/core';
import { clamp, dtan, floorMod, lerp, smoothstep } from '@arcward/detmath';
import { fbm2, type Octaves } from '@arcward/noise';
import { deriveSeed, seed32 } from '@arcward/rng';
import {
  createProvinceBlend,
  type ProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from '../../context/ring-context.ts';
import {
  classifyMaterial,
  evalHeightNormalised,
  groundAndWaterAt,
  heightAt,
} from '../../terrain/layers.ts';
import { emptyWaterInfo } from '../../water/carve/valley.ts';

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
const DEG_TO_RAD = Math.PI / 180;
const MAX_AFFINITY_GAIN = 1.2;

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

  const provinceCoverFactor = new Float64Array(ctx.provinceStyles.length);
  for (let i = 0; i < ctx.provinceStyles.length; i++) {
    const style = ctx.provinceStyles[i] as ProvinceStyleEntry;
    const base = PROVINCE_COVER_BASE[style.data.id] ?? 0.75;
    provinceCoverFactor[i] = clamp(base * conditionScale, 0, 1);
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
        const c = materialCoverFactor(ctx, id);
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

    const densityPerM2 = sp.densityPerHa * 1e-4;
    const slopeMaxRise = Math.max(0, dtan(clamp(sp.slopeMaxDeg, 0, 89) * DEG_TO_RAD) - 1e-12);
    const altMinM = sp.altitudeM[0];
    const altMaxM = sp.altitudeM[1];
    const altEdgeM = Math.min(20, Math.max(0, (altMaxM - altMinM) * 0.1));
    const maxClumpGain = 1 + clamp(sp.clumping, 0, 1);
    const maxCellProb = isTree
      ? densityPerM2 * maxMatCover * MAX_AFFINITY_GAIN * maxClumpGain * PLANT_CELL_AREA_M2
      : 0;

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
  let nTs0 = ts0 < 0 || ts0 >= tiles ? floorMod(ts0, tiles) : ts0;
  let nS = s;
  if (nS < 0 || nS >= TILE_BASE_M) {
    const C = ctx.spec.circumferenceM;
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
  const h = groundAndWaterAt(ctx, nTs0, nS, u, plantWater);
  if (h <= ctx.waterLevelM) return 0;
  const surfaceM = plantWater.surfaceM;

  const dhds = (heightAt(ctx, nTs0, nS + 1, u) - heightAt(ctx, nTs0, nS - 1, u)) * 0.5;
  const dhdu = (heightAt(ctx, nTs0, nS, u + 1) - heightAt(ctx, nTs0, nS, u - 1)) * 0.5;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);

  const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  const matFactor = materialCoverFactor(ctx, matId);
  if (matFactor <= 0) return 0;

  const slopeFactor = 1 - smoothstep(0.45, 1.15, slope);
  if (slopeFactor <= 0) return 0;

  const altFactor = 1 - smoothstep(1400, 2100, h);
  if (altFactor <= 0) return 0;

  // Soft shoreline factor (still permits littoral species right near sea level > 0 m).
  const shoreFactor = 0.55 + 0.45 * smoothstep(0, 6, h);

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
  if (!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)) return 0;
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
): number {
  if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return 0;
  if (slope > sp.slopeMaxRise) return 0;

  const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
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

  const matFactor = materialCoverFactor(ctx, matId);
  const coverSlopeFactor = 1 - smoothstep(0.45, 1.15, slope);
  const coverAltFactor = 1 - smoothstep(1400, 2100, h);
  const shoreFactor = 0.55 + 0.45 * smoothstep(0, 6, h);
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
  const wetness = (1 - smoothstep(0, 60, h)) * 0.9 - smoothstep(350, 1400, h) * 0.85;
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
  if (!Number.isFinite(ts0) || !Number.isFinite(s) || !Number.isFinite(u)) return 0;

  const uNorm = u * ctx.invHalfWidthM;
  const uAbs = uNorm < 0 ? -uNorm : uNorm;
  if (uAbs > 1) return 0;

  normaliseTS(ctx, ts0, s, normBuf);
  const nTs0 = normBuf[0];
  const nS = normBuf[1];
  const h = groundAndWaterAt(ctx, nTs0, nS, u, plantWater);
  if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return 0;
  const surfaceM = plantWater.surfaceM;

  const dhds = (heightAt(ctx, nTs0, nS + 1, u) - heightAt(ctx, nTs0, nS - 1, u)) * 0.5;
  const dhdu = (heightAt(ctx, nTs0, nS, u + 1) - heightAt(ctx, nTs0, nS, u - 1)) * 0.5;
  const slope = Math.sqrt(dhds * dhds + dhdu * dhdu);
  if (slope > sp.slopeMaxRise) return 0;

  const tilePosS = nTs0 + nS * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;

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
  );
}

export interface TileProvinceBounds {
  readonly mask: Uint8Array;
  readonly sampleWeights: Float64Array;
  readonly sampleCount: number;
  readonly slack: number;
  readonly maxProvCover: number;
}

export function createTileProvinceBounds(ctx: RingContext): TileProvinceBounds {
  const n = ctx.provinceStyles.length;
  return {
    mask: new Uint8Array(n),
    sampleWeights: new Float64Array(5 * n),
    sampleCount: 5,
    slack: 1,
    maxProvCover: 1,
  };
}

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
  const nProv = ctx.provinceStyles.length;
  const bounds: {
    mask: Uint8Array;
    sampleWeights: Float64Array;
    sampleCount: number;
    slack: number;
    maxProvCover: number;
  } = {
    mask: new Uint8Array(nProv),
    sampleWeights: new Float64Array(5 * nProv),
    sampleCount: 5,
    slack: 1,
    maxProvCover: 1,
  };
  updateTileProvinceBounds(ctx, pctx, centerTs0, centerS, centerU, bounds);
  return bounds;
}

export function updateTileProvinceBounds(
  ctx: RingContext,
  pctx: PlantContext,
  centerTs0: number,
  centerS: number,
  centerU: number,
  bounds: {
    mask: Uint8Array;
    sampleWeights: Float64Array;
    sampleCount: number;
    slack: number;
    maxProvCover: number;
  },
): void {
  const nProv = ctx.provinceStyles.length;
  bounds.mask.fill(0);
  bounds.sampleWeights.fill(0);

  const tileHalfDiagS = ((PLANT_TILE_EDGE_M * 0.5) / ctx.spec.circumferenceM) * ctx.provincePeriodS;
  const tileHalfDiagU = PLANT_TILE_EDGE_M * 0.5 * ctx.invHalfWidthM * 2;
  const dr = Math.sqrt(tileHalfDiagS * tileHalfDiagS + tileHalfDiagU * tileHalfDiagU);
  const slack = dr < 0.01 ? 32 * dr : 1;
  bounds.slack = slack;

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

  const tilePosS = centerTs0 + centerS * INV_TILE_BASE;
  let centerSN = tilePosS * ctx.invTilesAround0;
  if (centerSN >= 1) centerSN = 0;
  recordSample(0, centerSN, centerU * ctx.invHalfWidthM);

  const halfEdge = PLANT_TILE_EDGE_M * 0.5;
  let sIdx = 1;
  for (let cu = -1; cu <= 1; cu += 2) {
    const uC = clamp(centerU + cu * halfEdge, -ctx.halfWidthM, ctx.halfWidthM);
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

/**
 * Pass 1 pre-terrain evaluation: evaluates province blend, cover noise, and clumping noise
 * without issuing `heightAt` queries so `@arcward/noise`'s 4-slot seed cache stays hot.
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
): number {
  const tilePosS = nTs0 + nS * INV_TILE_BASE;
  let sNorm = tilePosS * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;

  sampleProvinceInto(ctx, sNorm, uNorm, scratchBlend);
  let provWeight = 0;
  let provCover = 0;
  const count = scratchBlend.count;
  const weights = scratchBlend.weights;
  const styles = scratchBlend.styleIndices;
  for (let i = 0; i < count; i++) {
    const w = weights[i] as number;
    const stIdx = styles[i] as number;
    provCover += w * (pctx.provinceCoverFactor[stIdx] as number);
    if (sp.allowedProv[stIdx] !== 0) provWeight += w;
  }
  if (provWeight <= 0 || provCover <= 0) return 0;

  const upperBase = sp.maxCellProb * provWeight * provCover;
  if (uAccept >= upperBase) return 0;

  const coverNoiseFactor = evalCoverNoiseFactor(pctx, tilePosS, u);
  if (coverNoiseFactor <= 0) return 0;
  if (uAccept >= upperBase * coverNoiseFactor) return 0;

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
  if (clumpFactor <= 0) return 0;

  const preWeight = sp.densityPerM2 * provWeight * clumpFactor * PLANT_CELL_AREA_M2;
  const preCover = provCover * coverNoiseFactor;
  if (uAccept >= preWeight * preCover * sp.maxMatCover * MAX_AFFINITY_GAIN) return 0;

  outFactors[0] = preWeight;
  outFactors[1] = preCover;
  return 1;
}

/**
 * Pass 2 terrain evaluation: evaluates center `heightAt` first, then `dhds` before `dhdu`,
 * rejecting early on height, altitude, best material, and `dhds` slope bounds before computing `dhdu`.
 * Returns terrain `h` on acceptance, or `-1` on rejection.
 */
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
): number {
  const interiorS = nS >= 1 && nS < TILE_BASE_M - 1;
  const h = groundAndWaterAt(ctx, nTs0, nS, u, plantWater);
  if (h <= ctx.waterLevelM || h < sp.altMinM || h > sp.altMaxM) return -1;
  const surfaceM = plantWater.surfaceM;

  const coverAltFactor = h <= 1400 ? 1 : 1 - smoothstep(1400, 2100, h);
  if (coverAltFactor <= 0) return -1;
  const shoreFactor = h >= 6 ? 1 : 0.55 + 0.45 * smoothstep(0, 6, h);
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
  const wetness =
    (h < 60 ? (1 - smoothstep(0, 60, h)) * 0.9 : 0) -
    (h > 350 ? smoothstep(350, 1400, h) * 0.85 : 0);
  const affDiff = wetness - sp.data.waterAffinity;
  const affMatch = clamp(1 - (affDiff < 0 ? -affDiff : affDiff) * 0.5, 0, 1);
  const affinityFactor = 0.65 + 0.55 * affMatch;

  let snowLineM = 1100;
  if (h >= 650 && uAbs > 0.75) {
    snowLineM = 1100 - 450 * smoothstep(0.75, 1.0, uAbs);
  }
  let bestMatForH = 0;
  const ids = ctx.materialIds;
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

  const baseCovAfterH = preCover * coverAltFactor * shoreFactor;
  const baseProbAfterH = preWeight * spAltFade * affinityFactor;
  const upperAfterH = baseProbAfterH * Math.min(1, baseCovAfterH * bestMatForH);
  if (uAccept >= upperAfterH) return -1;

  // Evaluate dhds first: since slope >= |dhds|, we can reject steep cliffs or low-slope-cover cells
  // before evaluating dhdu.
  const dhds = interiorS
    ? (evalHeightNormalised(ctx, nTs0, nS + 1, u, TERRAIN_OCTAVES) -
        evalHeightNormalised(ctx, nTs0, nS - 1, u, TERRAIN_OCTAVES)) *
      0.5
    : (heightAt(ctx, nTs0, nS + 1, u) - heightAt(ctx, nTs0, nS - 1, u)) * 0.5;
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

  const dhdu = interiorS
    ? (evalHeightNormalised(ctx, nTs0, nS, u + 1, TERRAIN_OCTAVES) -
        evalHeightNormalised(ctx, nTs0, nS, u - 1, TERRAIN_OCTAVES)) *
      0.5
    : (heightAt(ctx, nTs0, nS, u + 1) - heightAt(ctx, nTs0, nS, u - 1)) * 0.5;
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
  return h;
}
