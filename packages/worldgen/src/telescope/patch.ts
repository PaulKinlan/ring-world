// `telescopePatch` (idea G4, design 54, task `worldgen-telescope-patch`, #4930): a small
// height, cover, water and cloud picture of any place on the ring.
//
// Close in (texels up to 64 m) the patch is cut from four terrain tiles, so its heights,
// rivers and lakes are the ground's own samples. Further out it samples the uncarved
// terrain function at the octaves that texel size can show, as the overview map does.
// Climate, province colour and cloud are read on a lattice of every 16th texel, fixed to
// the world, and blended between: overlapping patches agree texel for texel.
import {
  floorMod,
  type RingPos,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_LEVELS,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  WATER_KIND_IDS,
} from '@arcward/core';
import { climateInto, createClimateSample } from '../climate/climate.ts';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
} from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import { classifyMaterial, evalBaseHeightNormalised, octavesForLevel } from '../terrain/layers.ts';
import { generateTile } from '../terrain/tile.ts';
import { weatherInto } from '../weather/field.ts';
import { createWeatherSample } from '../weather/types.ts';
import { telescopePatchLayout, telescopeStepM } from './layout.ts';
import {
  TELESCOPE_COVER,
  TELESCOPE_FINE_MAX_LEVEL,
  TELESCOPE_PATCH_SIZE,
  type TelescopeLayout,
  type TelescopePatch,
  type TelescopePlace,
} from './types.ts';
import {
  composeTelescopeWasm,
  fillTelescopeBaseHeightsWasm,
  fillTelescopeCloudWasm,
} from './wasm/runtime.ts';

const N = TELESCOPE_PATCH_SIZE;
const HALF = N / 2;
const COUNT = N * N;
/** Lattice spacing in texels, and nodes each way (0, 16, ... 128). */
const NODE_STEP = 16;
const NODES = N / NODE_STEP + 1;
const NODE_COUNT = NODES * NODES;
const INV_NODE_STEP = 1 / NODE_STEP;
/** Wetness below this is dry country; above the upper one forest closes (`ClimateSample`). */
const DRY_WETNESS = 0.2;
const WET_WETNESS = 0.6;
const MAX_STATIC = 8;
const MAX_TILES = 16;

interface StaticPart {
  heights: Float32Array;
  cover: Uint8Array;
  water: Uint8Array;
  albedo: Uint8Array;
  minHeightM: number;
  maxHeightM: number;
  carved: boolean;
}

// Small caches, newest last. Terrain does not change with time, so only cloud is made anew.
const staticCache = new Map<string, StaticPart>();
const tileCache = new Map<string, TileData>();

/** Forget every cached patch and tile (tests, and a worker short of memory). */
export function clearTelescopeCache(): void {
  staticCache.clear();
  tileCache.clear();
}

function remember<V>(cache: Map<string, V>, key: string, value: V, max: number): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > max) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

function recall<V>(cache: Map<string, V>, key: string): V | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

// Scratch, overwritten by every patch.
const rawMaterial = new Uint8Array(COUNT);
const border = new Float64Array((N + 2) * (N + 2));
const colTs0 = new Float64Array(N + 2);
const colS = new Float64Array(N + 2);
const rowU = new Float64Array(N + 2);
const rowValid = new Uint8Array(N + 2);
const nodeWetness = new Float64Array(NODE_COUNT);
const nodeCloud = new Float64Array(NODE_COUNT);
const zeroCloud = new Float64Array(NODE_COUNT);
let nodeOffsets = new Float64Array(0);
const climate = createClimateSample();
const blend = createProvinceBlend();
const weather = createWeatherSample();
const weatherPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

function tileFor(ctx: RingContext, level: number, ts: number, tu: number): TileData {
  const around = ctx.tilesAround0 / telescopeStepM(level);
  const wrapped = floorMod(ts, around);
  const key = `${ctx.ringKey}|${level}|${wrapped}|${tu}`;
  let tile = recall(tileCache, key);
  if (!tile) {
    tile = generateTile(ctx, { level, ts: wrapped, tu });
    remember(tileCache, key, tile, MAX_TILES);
  }
  return tile;
}

/** Close in: the four terrain tiles round the block corner, sample for sample. */
function fillFromTiles(
  ctx: RingContext,
  lay: TelescopeLayout,
  heights: Float32Array,
  water: Uint8Array,
): void {
  const blockM = HALF * lay.stepM;
  for (let b = 0; b < 2; b++) {
    const tu = lay.blockU - 1 + b;
    // A tile wholly past the edge of the ring is never asked for.
    if (tu * blockM > ctx.halfWidthM || (tu + 1) * blockM < -ctx.halfWidthM) continue;
    for (let a = 0; a < 2; a++) {
      const tile = tileFor(ctx, lay.level, lay.blockS - 1 + a, tu);
      const kinds = tile.waterKind;
      for (let vy = 0; vy < HALF; vy++) {
        const out = (b * HALF + vy) * N + a * HALF;
        const hRow = (vy + 1) * TILE_HEIGHT_SAMPLES + 1;
        const mRow = vy * TILE_MATERIAL_SAMPLES;
        for (let vx = 0; vx < HALF; vx++) {
          heights[out + vx] = tile.heights[hRow + vx] as number;
          rawMaterial[out + vx] = tile.material[mRow + vx] as number;
          water[out + vx] = kinds ? (kinds[mRow + vx] as number) : 0;
        }
      }
    }
  }
}

function finishFunctionSamplesTs(
  ctx: RingContext,
  lay: TelescopeLayout,
  heights: Float32Array,
  water: Uint8Array,
): void {
  const step = lay.stepM;
  const u0 = (lay.blockU - 1) * HALF * step;
  const W = N + 2;
  const invTwoStep = 0.5 / step;
  const waterId = ctx.materialIds.water;
  for (let j = 0; j < N; j++) {
    const u = u0 + j * step;
    if (u > ctx.halfWidthM || u < -ctx.halfWidthM) continue;
    const uAbs = Math.abs(u * ctx.invHalfWidthM);
    const row = (j + 1) * W;
    for (let i = 0; i < N; i++) {
      const at = row + i + 1;
      const h = border[at] as number;
      const dS = ((border[at + 1] as number) - (border[at - 1] as number)) * invTwoStep;
      const dU = ((border[at + W] as number) - (border[at - W] as number)) * invTwoStep;
      const mat = classifyMaterial(ctx, h, Math.sqrt(dS * dS + dU * dU), uAbs);
      const k = j * N + i;
      heights[k] = h;
      rawMaterial[k] = mat;
      water[k] = mat === waterId ? WATER_KIND_IDS.sea : 0;
    }
  }
}

/** Far out: the uncarved terrain function at the octaves this texel size can show. Returns true when `border` only needs WASM composition. */
function fillFromFunction(
  ctx: RingContext,
  lay: TelescopeLayout,
  heights: Float32Array,
  water: Uint8Array,
): boolean {
  const step = lay.stepM;
  const blockM = HALF * step;
  const circM = ctx.tilesAround0 * TILE_BASE_M;
  const octaves = octavesForLevel(Math.min(TILE_LEVELS - 1, lay.level));
  const custom = resolveNonDefaultGenerator(ctx.spec);
  const W = N + 2;
  const s0 = (lay.blockS - 1) * blockM;
  const u0 = (lay.blockU - 1) * blockM;
  for (let c = 0; c < W; c++) {
    const sAbs = floorMod(s0 + (c - 1) * step, circM);
    let ts0 = Math.floor(sAbs / TILE_BASE_M);
    if (ts0 >= ctx.tilesAround0) ts0 = 0;
    colTs0[c] = ts0;
    colS[c] = sAbs - ts0 * TILE_BASE_M;
  }
  // One texel of border each way, so slopes at the patch edge are the neighbour patch's.
  const limit = ctx.halfWidthM + step;
  for (let r = 0; r < W; r++) {
    const u = u0 + (r - 1) * step;
    if (u > limit || u < -limit) {
      rowValid[r] = 0;
      rowU[r] = 0;
    } else {
      rowValid[r] = 1;
      rowU[r] = u;
    }
  }
  if (
    !custom &&
    fillTelescopeBaseHeightsWasm(ctx, W, colTs0, colS, rowU, rowValid, octaves, border)
  ) {
    return true;
  }
  for (let r = 0; r < W; r++) {
    const u = rowU[r] as number;
    const row = r * W;
    if ((rowValid[r] as number) === 0) {
      border.fill(0, row, row + W);
      continue;
    }
    for (let c = 0; c < W; c++) {
      const ts0 = colTs0[c] as number;
      const s = colS[c] as number;
      border[row + c] = custom
        ? custom.heightAt(ctx, ts0, s, u, octaves)
        : evalBaseHeightNormalised(ctx, ts0, s, u, octaves);
    }
  }
  if (!custom) {
    finishFunctionSamplesTs(ctx, lay, heights, water);
    return false;
  }
  const waterId = ctx.materialIds.water;
  for (let j = 0; j < N; j++) {
    const u = u0 + j * step;
    if (u > ctx.halfWidthM || u < -ctx.halfWidthM) continue;
    const row = (j + 1) * W;
    for (let i = 0; i < N; i++) {
      const at = row + i + 1;
      const h = border[at] as number;
      const mat = custom.materialAt(ctx, colTs0[i + 1] as number, colS[i + 1] as number, u, h);
      const k = j * N + i;
      heights[k] = h;
      rawMaterial[k] = mat;
      water[k] = mat === waterId ? WATER_KIND_IDS.sea : 0;
    }
  }
  return false;
}

function clampUnit(v: number): number {
  return v < 0 ? 0 : Math.min(v, 1);
}

function buildStatic(ctx: RingContext, lay: TelescopeLayout): StaticPart {
  const heights = new Float32Array(COUNT);
  const cover = new Uint8Array(COUNT);
  const water = new Uint8Array(COUNT);
  const albedo = new Uint8Array(COUNT * 4);
  const carved = lay.level <= TELESCOPE_FINE_MAX_LEVEL && lay.level < TILE_LEVELS;
  rawMaterial.fill(0);
  let borderOnly = false;
  if (carved) fillFromTiles(ctx, lay, heights, water);
  else borderOnly = fillFromFunction(ctx, lay, heights, water);

  // Climate and province colour at the lattice nodes.
  const ids = ctx.materialIds;
  const materialCount = ctx.maxMaterialId + 1;
  const stride = materialCount * 3;
  if (nodeOffsets.length < NODE_COUNT * stride) nodeOffsets = new Float64Array(NODE_COUNT * stride);
  const circM = ctx.tilesAround0 * TILE_BASE_M;
  const styles = ctx.provinceStyles;
  const blockM = HALF * lay.stepM;
  const s0 = (lay.blockS - 1) * blockM;
  const u0 = (lay.blockU - 1) * blockM;
  const nodeM = NODE_STEP * lay.stepM;
  nodeOffsets.fill(0, 0, NODE_COUNT * stride);
  for (let b = 0; b < NODES; b++) {
    const uNorm = Math.max(-1, Math.min(1, (u0 + b * nodeM) * ctx.invHalfWidthM));
    const rowBase = b * NODES;
    for (let a = 0; a < NODES; a++) {
      const node = rowBase + a;
      const sAbsM = floorMod(s0 + a * nodeM, circM);
      let sNorm = sAbsM / circM;
      if (!(sNorm < 1)) sNorm = 0;
      nodeWetness[node] = climateInto(ctx, sNorm, uNorm, climate).wetness;
      sampleProvinceInto(ctx, sNorm, uNorm, blend);
      const base = node * stride;
      for (let n = 0; n < blend.count; n++) {
        const style = styles[blend.styleIndices[n] as number];
        if (!style) continue;
        const w = blend.weights[n] as number;
        for (let m = 0; m < materialCount; m++) {
          const o = base + m * 3;
          nodeOffsets[o] = (nodeOffsets[o] as number) + w * (style.offsetR[m] ?? 0);
          nodeOffsets[o + 1] = (nodeOffsets[o + 1] as number) + w * (style.offsetG[m] ?? 0);
          nodeOffsets[o + 2] = (nodeOffsets[o + 2] as number) + w * (style.offsetB[m] ?? 0);
        }
      }
    }
  }

  const composed = composeTelescopeWasm({
    ctx,
    N,
    u0,
    stepM: lay.stepM,
    borderH: borderOnly ? border : null,
    flatHeights: borderOnly ? null : heights,
    borderWater: null,
    flatWater: borderOnly ? null : water,
    rawMaterial: borderOnly ? null : rawMaterial,
    nodeWetness,
    nodeCloud: zeroCloud,
    nodeOffsets,
    useF32MinMax: true,
    cloudTopBot: false,
    outHeights: heights,
    outCover: cover,
    outWater: water,
    outCloud: null,
    outAlbedo: albedo,
  });
  if (composed !== null) {
    return {
      heights,
      cover,
      water,
      albedo,
      minHeightM: composed.minHeightM,
      maxHeightM: composed.maxHeightM,
      carved,
    };
  }
  if (borderOnly) {
    finishFunctionSamplesTs(ctx, lay, heights, water);
  }

  const materialsById = ctx.materialsById;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  for (let j = 0; j < N; j++) {
    const u = u0 + j * lay.stepM;
    const rowStart = j * N;
    if (u > ctx.halfWidthM || u < -ctx.halfWidthM) {
      heights.fill(0, rowStart, rowStart + N);
      water.fill(0, rowStart, rowStart + N);
      cover.fill(TELESCOPE_COVER.offRing, rowStart, rowStart + N);
      continue;
    }
    const fy = (j & (NODE_STEP - 1)) * INV_NODE_STEP;
    const nodeRow = (j >> 4) * NODES;
    for (let i = 0; i < N; i++) {
      const k = rowStart + i;
      const h = heights[k] as number;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mat = rawMaterial[k] as number;
      let kind = water[k] as number;
      if (kind === WATER_KIND_IDS.groundwater) kind = WATER_KIND_IDS.none;
      if (kind === WATER_KIND_IDS.none && mat === ids.water) kind = WATER_KIND_IDS.sea;
      water[k] = kind;
      // Blend weights of the four lattice nodes round this texel.
      const fx = (i & (NODE_STEP - 1)) * INV_NODE_STEP;
      const n00 = nodeRow + (i >> 4);
      const n10 = n00 + 1;
      const n01 = n00 + NODES;
      const n11 = n01 + 1;
      const w00 = (1 - fx) * (1 - fy);
      const w10 = fx * (1 - fy);
      const w01 = (1 - fx) * fy;
      const w11 = fx * fy;
      let c: number;
      if (kind === WATER_KIND_IDS.sea) c = TELESCOPE_COVER.sea;
      else if (kind === WATER_KIND_IDS.lake) c = TELESCOPE_COVER.lake;
      else if (kind !== WATER_KIND_IDS.none) c = TELESCOPE_COVER.river;
      else if (mat === ids.sand) c = TELESCOPE_COVER.sand;
      else if (mat === ids.grass) {
        const wet =
          (nodeWetness[n00] as number) * w00 +
          (nodeWetness[n10] as number) * w10 +
          (nodeWetness[n01] as number) * w01 +
          (nodeWetness[n11] as number) * w11;
        c =
          wet < DRY_WETNESS
            ? TELESCOPE_COVER.dryland
            : wet > WET_WETNESS
              ? TELESCOPE_COVER.woodland
              : TELESCOPE_COVER.grass;
      } else if (mat === ids.rock) c = TELESCOPE_COVER.rock;
      else if (mat === ids.snow) c = TELESCOPE_COVER.snow;
      else if (mat === ids.foundation) c = TELESCOPE_COVER.foundation;
      else c = TELESCOPE_COVER.other;
      cover[k] = c;

      // Albedo as `sampleCoarse` makes it: the material's colour shifted by the province.
      const wet = kind !== WATER_KIND_IDS.none;
      const colourMat = wet ? ids.water : mat;
      const baseColour = materialsById[colourMat]?.baseColorRGB;
      const o = k * 4;
      const m3 = colourMat < materialCount ? colourMat * 3 : -1;
      for (let ch = 0; ch < 3; ch++) {
        let v = baseColour?.[ch] ?? 0.5;
        if (m3 >= 0) {
          const at = m3 + ch;
          v +=
            (nodeOffsets[n00 * stride + at] as number) * w00 +
            (nodeOffsets[n10 * stride + at] as number) * w10 +
            (nodeOffsets[n01 * stride + at] as number) * w01 +
            (nodeOffsets[n11 * stride + at] as number) * w11;
        }
        albedo[o + ch] = Math.round(clampUnit(v) * 255);
      }
      albedo[o + 3] = wet ? 255 : 0;
    }
  }
  return {
    heights,
    cover,
    water,
    albedo,
    minHeightM: Number.isFinite(minH) ? minH : 0,
    maxHeightM: Number.isFinite(maxH) ? maxH : 0,
    carved,
  };
}

function fillCloud(
  ctx: RingContext,
  lay: TelescopeLayout,
  timeS: number,
  cover: Uint8Array,
): Uint8Array {
  const cloud = new Uint8Array(COUNT);
  const blockM = HALF * lay.stepM;
  const circM = ctx.tilesAround0 * TILE_BASE_M;
  const s0 = (lay.blockS - 1) * blockM;
  const u0 = (lay.blockU - 1) * blockM;
  const nodeM = NODE_STEP * lay.stepM;
  weatherPos.h = 0;
  for (let b = 0; b < NODES; b++) {
    weatherPos.u = Math.max(-ctx.halfWidthM, Math.min(ctx.halfWidthM, u0 + b * nodeM));
    const rowBase = b * NODES;
    for (let a = 0; a < NODES; a++) {
      const sAbsM = floorMod(s0 + a * nodeM, circM);
      const ts0 = Math.floor(sAbsM / TILE_BASE_M);
      weatherPos.ts0 = ts0;
      weatherPos.s = sAbsM - ts0 * TILE_BASE_M;
      const c = weatherInto(ctx, weatherPos, timeS, weather).cloudCover;
      nodeCloud[rowBase + a] = Number.isFinite(c) ? clampUnit(c) : 0;
    }
  }
  if (fillTelescopeCloudWasm(N, cover, nodeCloud, cloud)) {
    return cloud;
  }
  for (let j = 0; j < N; j++) {
    const rowStart = j * N;
    if (cover[rowStart] === TELESCOPE_COVER.offRing) continue;
    const fy = (j & (NODE_STEP - 1)) * INV_NODE_STEP;
    const nodeRow = (j >> 4) * NODES;
    for (let i = 0; i < N; i++) {
      const fx = (i & (NODE_STEP - 1)) * INV_NODE_STEP;
      const n00 = nodeRow + (i >> 4);
      const top = (nodeCloud[n00] as number) * (1 - fx) + (nodeCloud[n00 + 1] as number) * fx;
      const bottom =
        (nodeCloud[n00 + NODES] as number) * (1 - fx) + (nodeCloud[n00 + NODES + 1] as number) * fx;
      cloud[rowStart + i] = Math.round((top * (1 - fy) + bottom * fy) * 255);
    }
  }
  return cloud;
}

/**
 * A small picture of the place `widthM` wide round `centre` at ring time `timeS`: 128 by
 * 128 texels of height, cover class, water, cloud and albedo, from the same functions as
 * the ground. The patch snaps to the terrain tile grid (`telescopePatchLayout`), so it
 * covers at least the asked square and its texel positions come from `telescopeTexelPos`.
 * The arrays are the caller's own; terrain is cached for the last few places.
 *
 * Pass the ring's own time (`ringTimeS`), never a previewed clock: only cloud reads it.
 * A world with a pluggable generator must have it loaded (`ensureGeneratorForSpec`).
 */
export function telescopePatch(
  ctx: RingContext,
  centre: TelescopePlace,
  widthM: number,
  timeS: number,
): TelescopePatch {
  const lay = telescopePatchLayout(ctx, centre, widthM);
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const key = `${ctx.ringKey}|${lay.level}|${lay.blockS}|${lay.blockU}`;
  let part = recall(staticCache, key);
  if (!part) {
    part = buildStatic(ctx, lay);
    remember(staticCache, key, part, MAX_STATIC);
  }
  return {
    ...lay,
    ringKey: ctx.ringKey,
    size: TELESCOPE_PATCH_SIZE,
    requestedWidthM: widthM,
    timeS: safeTimeS,
    carved: part.carved,
    heights: part.heights.slice(),
    cover: part.cover.slice(),
    water: part.water.slice(),
    cloud: fillCloud(ctx, lay, safeTimeS, part.cover),
    albedo: part.albedo.slice(),
    minHeightM: part.minHeightM,
    maxHeightM: part.maxHeightM,
  };
}
