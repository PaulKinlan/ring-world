// Compiled PlantContext, scalar plantCover, and speciesDensity evaluators (#6903).
import { type PlantSpecies, plantSpecies } from '@arcward/content';
import { type MaterialId, TILE_BASE_M } from '@arcward/core';
import { clamp, dtan, floorMod, lerp, smoothstep } from '@arcward/detmath';
import { fbm2, type Octaves } from '@arcward/noise';
import { deriveSeed, seed32 } from '@arcward/rng';
import {
  createProvinceBlend,
  type ProvinceBlend,
  type ProvinceStyleEntry,
  type RingContext,
  sampleProvinceInto,
} from '../../context/ring-context.ts';
import { worldgenRootSeed } from '../../context/seed-lineage.ts';
import { resolveNonDefaultGenerator } from '../../generators/dispatch.ts';
import { classifyMaterial, groundAndWaterAt, heightAt } from '../../terrain/layers.ts';
import { emptyWaterInfo } from '../../water/carve/valley.ts';
import {
  type GeneratorCanopyProfile,
  isOptionBPhaseInWindow,
  resolveGeneratorCanopyProfileForSpec,
  resolvePlantOptionBBandPairs,
} from './profiles.ts';

const PLANT_CELL_AREA_M2 = 16;
const COVER_TILES_PER_CELL0 = 16;
const INV_COVER_TILES = 1 / COVER_TILES_PER_CELL0;
const INV_COVER_CELL0_M = 1 / (COVER_TILES_PER_CELL0 * TILE_BASE_M);
const COVER_OCTAVE_COUNT = 3;
const CLUMP_TILES_PER_CELL0 = 2;
const INV_CLUMP_TILES = 1 / CLUMP_TILES_PER_CELL0;
const INV_CLUMP_CELL0_M = 1 / (CLUMP_TILES_PER_CELL0 * TILE_BASE_M);
const CLUMP_OCTAVE_COUNT = 2;
const INV_TILE_BASE = 1 / TILE_BASE_M;
const DEG_TO_RAD = Math.PI / 180;
const MAX_AFFINITY_GAIN = 1.2;

const plantWater = emptyWaterInfo();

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
export function materialCoverFactor(ctx: RingContext, matId: MaterialId): number {
  const ids = ctx.materialIds;
  if (matId === ids.water || matId === ids.foundation) return 0;
  if (matId === ids.grass) return 1.0;
  if (matId === ids.sand) return 0.45;
  if (matId === ids.rock) return 0.25;
  if (matId === ids.snow) return 0.15;
  return 0.5;
}

/** Generator-profiled material suitability multiplier (`null` profile = bit-exact `ring-v1`). */
export function materialCoverFactorFor(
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

  const worldSeed = worldgenRootSeed(ctx.spec);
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
export const scratchBlend: ProvinceBlend = createProvinceBlend();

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

export const normBuf: [number, number] = [0, 0];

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
