// `telescopeView`: the arch telescope's picture of the far place, centred on the aim and
// exactly as wide as the eyepiece sees (idea G4, design 54). It replaces the tile-snapped
// `telescopePatch` for drawing: that one showed only 32 to 64 of its 128 texels inside the
// eyepiece, so a far place on a big ring came out as a few dozen blurred squares.
//
// Far out (texels wider than 64 m) it samples the uncarved terrain function at the
// octaves that texel size can show: 256 by 256 texels. Close in it samples the carved
// ground with its rivers and lakes (`groundAndWaterAt`), the ground you arrive on: 128 by
// 128, because each of those samples costs about 16 microseconds.
//
// Run it off the page's main thread: a far view takes tens of milliseconds, a close one a
// few hundred.
import { floorMod, TILE_BASE_M, TILE_LEVELS, WATER_KIND_IDS } from '@arcward/core';
import { climateInto, createClimateSample } from '../climate/climate.ts';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import {
  classifyMaterial,
  evalBaseHeightNormalised,
  groundAndWaterAt,
  octavesForLevel,
} from '../terrain/layers.ts';
import { clearCarveSet } from '../water/carve/point-cache.ts';
import { carveInSet, createCarveSet, emptyWaterInfo, gatherRegion } from '../water/carve/valley.ts';
import { weatherInto } from '../weather/field.ts';
import { createWeatherSample } from '../weather/types.ts';
import { TELESCOPE_COVER, type TelescopePlace } from './types.ts';
import { carveFineTelescopeBorderWasm } from './view-carve.ts';
import { scrWasmBorder, scrWasmWater } from './view-carve-mask.ts';
import { composeTelescopeWasm, fillTelescopeBaseHeightsWasm } from './wasm/runtime.ts';

/** Texels each way of a far view. */
export const TELESCOPE_VIEW_SIZE = 256;
/** Texels each way of a close view (carved ground, rivers and lakes). */
export const TELESCOPE_VIEW_FINE_SIZE = 128;
/** A view whose texels would be this many metres or less is a close view. */
export const TELESCOPE_VIEW_FINE_STEP_M = 64;
/** The narrowest view, metres: a texel of about a metre. */
export const TELESCOPE_VIEW_MIN_WIDTH_M = 128;

/** Lattice spacing for climate, province colour and cloud, in texels. */
const NODE_STEP = 16;
const DRY_WETNESS = 0.2;
const WET_WETNESS = 0.6;

/** The picture of the far place. Arrays are row-major, `j * size + i`, i along s. */
export interface TelescopeView {
  readonly ringKey: string;
  /** The ring's level 0 tile count round the ring, for the wrap. */
  readonly tilesAround0: number;
  /** Texels each way: 256 far out, 128 close in. */
  readonly size: number;
  /** Metres between texel centres. */
  readonly stepM: number;
  /** `size * stepM`. */
  readonly widthM: number;
  /** The centre of texel (0, 0). Normalised. */
  readonly origin: TelescopePlace;
  /** The place the view was asked for: the middle of the picture. */
  readonly centre: TelescopePlace;
  readonly timeS: number;
  /** True when heights, rivers and lakes are the carved ground's own. */
  readonly carved: boolean;
  readonly heights: Float32Array;
  readonly cover: Uint8Array;
  readonly water: Uint8Array;
  readonly cloud: Uint8Array;
  /** RGBA8: albedo, A 255 on water. */
  readonly albedo: Uint8Array;
  readonly minHeightM: number;
  readonly maxHeightM: number;
}

const climate = createClimateSample();
const blend = createProvinceBlend();
const weather = createWeatherSample();
const waterInfo = emptyWaterInfo();
const viewCarveSet = createCarveSet();
const viewWeatherPos = { ts0: 0, s: 0, u: 0, h: 0 };

// Reusable scratch buffers for `telescopeView` (overwritten every call; output arrays are fresh).
const MAX_VIEW_W = TELESCOPE_VIEW_SIZE + 2;
const viewColTs0 = new Float64Array(MAX_VIEW_W);
const viewColS = new Float64Array(MAX_VIEW_W);
const viewColSAbs = new Float64Array(MAX_VIEW_W);
const viewRowU = new Float64Array(MAX_VIEW_W);
const viewRowValid = new Uint8Array(MAX_VIEW_W);
const viewBorder = new Float64Array(MAX_VIEW_W * MAX_VIEW_W);
const viewBorderWater = new Uint8Array(MAX_VIEW_W * MAX_VIEW_W);
const viewRawMat = new Uint8Array(TELESCOPE_VIEW_SIZE * TELESCOPE_VIEW_SIZE);
const MAX_VIEW_NODE_DIM = TELESCOPE_VIEW_SIZE / NODE_STEP + 1;
const MAX_VIEW_NODES = MAX_VIEW_NODE_DIM * MAX_VIEW_NODE_DIM;
const viewNodeWetness = new Float64Array(MAX_VIEW_NODES);
const viewNodeCloud = new Float64Array(MAX_VIEW_NODES);
let viewNodeOffsets = new Float64Array(0);

function clampUnit(v: number): number {
  return v < 0 ? 0 : Math.min(v, 1);
}

/** The terrain tile level whose texel is closest to `stepM` from below (0 to 12). */
function levelForStep(stepM: number): number {
  let level = 0;
  let size = 1;
  while (level < TILE_LEVELS - 1 && size * 2 <= stepM) {
    size *= 2;
    level += 1;
  }
  return level;
}

/**
 * The picture of the place `widthM` wide centred on `centre`, at ring time `timeS` (only
 * cloud reads it: pass the ring's own time, never a previewed clock). A world with a
 * pluggable generator must have it loaded (`ensureGeneratorForSpec`).
 */
export function telescopeView(
  ctx: RingContext,
  centre: TelescopePlace,
  widthM: number,
  timeS: number,
): TelescopeView {
  if (!ctx?.spec || !(ctx.tilesAround0 > 0) || !(ctx.halfWidthM > 0)) {
    throw new RangeError('telescopeView: ctx must be a valid RingContext');
  }
  if (!centre || !Number.isFinite(centre.ts0) || !Number.isFinite(centre.s)) {
    throw new RangeError('telescopeView: centre must be a finite place');
  }
  if (!Number.isFinite(centre.u)) throw new RangeError('telescopeView: centre.u must be finite');
  if (!Number.isFinite(widthM) || !(widthM > 0)) {
    throw new RangeError(`telescopeView: widthM (${widthM}) must be finite and > 0`);
  }
  const circM = ctx.tilesAround0 * TILE_BASE_M;
  // Never wider than half the ring: past that the picture would meet itself.
  const width = Math.min(circM / 2, Math.max(TELESCOPE_VIEW_MIN_WIDTH_M, widthM));
  const custom = resolveNonDefaultGenerator(ctx.spec);
  const fine = !custom && width / TELESCOPE_VIEW_FINE_SIZE <= TELESCOPE_VIEW_FINE_STEP_M;
  const N = fine ? TELESCOPE_VIEW_FINE_SIZE : TELESCOPE_VIEW_SIZE;
  const step = width / N;
  const count = N * N;
  const W = N + 2;

  const centreAbs = floorMod(centre.ts0 * TILE_BASE_M + centre.s, circM);
  // Texel i's centre is half a texel in from the edge.
  const s0 = centreAbs + (0.5 - N / 2) * step;
  const u0 = centre.u + (0.5 - N / 2) * step;

  // Ring position of each column, with one texel of border each side for slopes.
  const colTs0 = viewColTs0;
  const colS = viewColS;
  const colSAbs = viewColSAbs;
  for (let c = 0; c < W; c++) {
    const sAbs = floorMod(s0 + (c - 1) * step, circM);
    let ts0 = Math.floor(sAbs / TILE_BASE_M);
    if (ts0 >= ctx.tilesAround0) ts0 = 0;
    const sRem = sAbs - ts0 * TILE_BASE_M;
    colTs0[c] = ts0;
    colS[c] = sRem;
    colSAbs[c] = ts0 * TILE_BASE_M + sRem;
  }

  const border = viewBorder;
  const borderWater = viewBorderWater;
  const octaves = octavesForLevel(levelForStep(step));
  const limit = ctx.halfWidthM + step;
  const rowU = viewRowU;
  const rowValid = viewRowValid;
  for (let r = 0; r < W; r++) {
    const u = u0 + (r - 1) * step;
    if (u <= limit && u >= -limit) {
      rowValid[r] = 1;
      rowU[r] = Math.max(-ctx.halfWidthM, Math.min(ctx.halfWidthM, u));
    } else {
      rowValid[r] = 0;
      rowU[r] = 0;
    }
  }

  let borderReady = false;
  let wasmCarved = false;
  if (!custom) {
    if (fine) {
      const halfS = (N / 2 + 2) * step;
      if (
        halfS < circM * 0.25 &&
        fillTelescopeBaseHeightsWasm(ctx, W, colTs0, colS, rowU, rowValid, TERRAIN_OCTAVES, border)
      ) {
        const uMin = Math.max(-ctx.halfWidthM, u0 - step);
        const uMax = Math.min(ctx.halfWidthM, u0 + (N + 1) * step);
        gatherRegion(ctx, centreAbs, halfS, uMin, uMax, viewCarveSet);
        wasmCarved = carveFineTelescopeBorderWasm(
          ctx,
          viewCarveSet,
          W,
          s0,
          u0,
          step,
          colSAbs,
          rowU,
          rowValid,
          border,
          borderWater,
        );
        if (!wasmCarved) {
          clearCarveSet(viewCarveSet);
        }
        borderReady = true;
      }
    } else if (
      fillTelescopeBaseHeightsWasm(ctx, W, colTs0, colS, rowU, rowValid, octaves, border)
    ) {
      borderReady = true;
    }
  }

  if (!borderReady) {
    for (let r = 0; r < W; r++) {
      const row = r * W;
      if ((rowValid[r] as number) === 0) {
        border.fill(0, row, row + W);
        if (fine) borderWater.fill(0, row, row + W);
        continue;
      }
      const uc = rowU[r] as number;
      for (let c = 0; c < W; c++) {
        const ts0 = colTs0[c] as number;
        const s = colS[c] as number;
        if (fine) {
          border[row + c] = groundAndWaterAt(ctx, ts0, s, uc, waterInfo);
          borderWater[row + c] = waterInfo.kind;
        } else {
          border[row + c] = custom
            ? custom.heightAt(ctx, ts0, s, uc, octaves)
            : evalBaseHeightNormalised(ctx, ts0, s, uc, octaves);
        }
      }
    }
  }

  // Climate and province colour on a lattice every 16 texels, blended between.
  const nodes = N / NODE_STEP + 1;
  const nodeCount = nodes * nodes;
  const materialCount = ctx.maxMaterialId + 1;
  const stride = materialCount * 3;
  const nodeWetness = viewNodeWetness;
  const nodeCloud = viewNodeCloud;
  if (viewNodeOffsets.length < nodeCount * stride) {
    viewNodeOffsets = new Float64Array(nodeCount * stride);
  }
  const nodeOffsets = viewNodeOffsets;
  nodeOffsets.fill(0, 0, nodeCount * stride);
  const styles = ctx.provinceStyles;
  const weatherPos = viewWeatherPos;
  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  for (let b = 0; b < nodes; b++) {
    const u = Math.max(-ctx.halfWidthM, Math.min(ctx.halfWidthM, u0 + b * NODE_STEP * step));
    const uNorm = Math.max(-1, Math.min(1, u * ctx.invHalfWidthM));
    for (let a = 0; a < nodes; a++) {
      const node = b * nodes + a;
      const sAbs = floorMod(s0 + a * NODE_STEP * step, circM);
      let sNorm = sAbs / circM;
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
      const ts0 = Math.floor(sAbs / TILE_BASE_M);
      weatherPos.ts0 = ts0;
      weatherPos.s = sAbs - ts0 * TILE_BASE_M;
      weatherPos.u = u;
      const cc = weatherInto(ctx, weatherPos, safeTimeS, weather).cloudCover;
      nodeCloud[node] = Number.isFinite(cc) ? clampUnit(cc) : 0;
    }
  }

  const heights = new Float32Array(count);
  const cover = new Uint8Array(count);
  const water = new Uint8Array(count);
  const cloud = new Uint8Array(count);
  const albedo = new Uint8Array(count * 4);
  if (custom) {
    for (let j = 0; j < N; j++) {
      const u = u0 + j * step;
      if (u > ctx.halfWidthM || u < -ctx.halfWidthM) continue;
      const row = (j + 1) * W;
      const outRow = j * N;
      for (let i = 0; i < N; i++) {
        viewRawMat[outRow + i] = custom.materialAt(
          ctx,
          colTs0[i + 1] as number,
          colS[i + 1] as number,
          u,
          border[row + i + 1] as number,
        );
      }
    }
  }

  try {
    const composed = composeTelescopeWasm({
      ctx,
      N,
      u0,
      stepM: step,
      borderH: wasmCarved ? scrWasmBorder : border,
      flatHeights: null,
      borderWater: fine ? (wasmCarved ? scrWasmWater : borderWater) : null,
      flatWater: null,
      rawMaterial: custom ? viewRawMat : null,
      nodeWetness,
      nodeCloud,
      nodeOffsets,
      useF32MinMax: false,
      cloudTopBot: false,
      outHeights: heights,
      outCover: cover,
      outWater: water,
      outCloud: cloud,
      outAlbedo: albedo,
    });

    if (composed !== null) {
      let minHeightM = composed.minHeightM;
      let maxHeightM = composed.maxHeightM;
      if (wasmCarved) {
        const minF32 = minHeightM;
        const maxF32 = maxHeightM;
        let exactMin = Number.POSITIVE_INFINITY;
        let exactMax = Number.NEGATIVE_INFINITY;
        for (let k = 0; k < count; k++) {
          const hf = heights[k] as number;
          if (hf !== minF32 && hf !== maxF32) continue;
          const j = (k / N) | 0;
          const i = k - j * N;
          const h64 = carveInSet(
            viewCarveSet,
            colSAbs[i + 1] as number,
            rowU[j + 1] as number,
            border[(j + 1) * W + i + 1] as number,
            true,
            null,
          );
          if (hf === minF32 && h64 < exactMin) exactMin = h64;
          if (hf === maxF32 && h64 > exactMax) exactMax = h64;
        }
        if (exactMin < Number.POSITIVE_INFINITY) minHeightM = exactMin;
        if (exactMax > Number.NEGATIVE_INFINITY) maxHeightM = exactMax;
      }
      const originAbs = floorMod(s0, circM);
      let originTs0 = Math.floor(originAbs / TILE_BASE_M);
      if (originTs0 >= ctx.tilesAround0) originTs0 = 0;
      const centreTs0 = Math.floor(centreAbs / TILE_BASE_M);
      return {
        ringKey: ctx.ringKey,
        tilesAround0: ctx.tilesAround0,
        size: N,
        stepM: step,
        widthM: width,
        origin: { ts0: originTs0, s: originAbs - originTs0 * TILE_BASE_M, u: u0 },
        centre: { ts0: centreTs0, s: centreAbs - centreTs0 * TILE_BASE_M, u: centre.u },
        timeS: safeTimeS,
        carved: fine,
        heights,
        cover,
        water,
        cloud,
        albedo,
        minHeightM,
        maxHeightM,
      };
    }
    if (wasmCarved) {
      // Compose WASM fell back to pure TS: copy scrWasm results into border/borderWater for TS loop.
      const total = W * W;
      border.set(scrWasmBorder.subarray(0, total));
      borderWater.set(scrWasmWater.subarray(0, total));
    }
  } finally {
    if (wasmCarved) clearCarveSet(viewCarveSet);
  }

  const ids = ctx.materialIds;
  const materialsById = ctx.materialsById;
  const invTwoStep = 0.5 / step;
  const invNode = 1 / NODE_STEP;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let j = 0; j < N; j++) {
    const u = u0 + j * step;
    const rowStart = j * N;
    if (u > ctx.halfWidthM || u < -ctx.halfWidthM) {
      cover.fill(TELESCOPE_COVER.offRing, rowStart, rowStart + N);
      continue;
    }
    const uAbs = Math.abs(u * ctx.invHalfWidthM);
    const row = (j + 1) * W;
    const fy = (j % NODE_STEP) * invNode;
    const nodeRow = Math.floor(j / NODE_STEP) * nodes;
    for (let i = 0; i < N; i++) {
      const at = row + i + 1;
      const k = rowStart + i;
      const h = border[at] as number;
      heights[k] = h;
      if (h < minH) minH = h;
      if (h > maxH) maxH = h;
      const mat = custom
        ? (viewRawMat[k] as number)
        : (() => {
            const dS = ((border[at + 1] as number) - (border[at - 1] as number)) * invTwoStep;
            const dU = ((border[at + W] as number) - (border[at - W] as number)) * invTwoStep;
            return classifyMaterial(ctx, h, Math.sqrt(dS * dS + dU * dU), uAbs);
          })();
      let kind = fine ? (borderWater[at] as number) : 0;
      if (kind === WATER_KIND_IDS.groundwater) kind = WATER_KIND_IDS.none;
      if (kind === WATER_KIND_IDS.none && mat === ids.water) kind = WATER_KIND_IDS.sea;
      water[k] = kind;

      const fx = (i % NODE_STEP) * invNode;
      const n00 = nodeRow + Math.floor(i / NODE_STEP);
      const n10 = n00 + 1;
      const n01 = n00 + nodes;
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
          const q = m3 + ch;
          v +=
            (nodeOffsets[n00 * stride + q] as number) * w00 +
            (nodeOffsets[n10 * stride + q] as number) * w10 +
            (nodeOffsets[n01 * stride + q] as number) * w01 +
            (nodeOffsets[n11 * stride + q] as number) * w11;
        }
        albedo[o + ch] = Math.round(clampUnit(v) * 255);
      }
      albedo[o + 3] = wet ? 255 : 0;
      const cl =
        (nodeCloud[n00] as number) * w00 +
        (nodeCloud[n10] as number) * w10 +
        (nodeCloud[n01] as number) * w01 +
        (nodeCloud[n11] as number) * w11;
      cloud[k] = Math.round(cl * 255);
    }
  }

  const originAbs = floorMod(s0, circM);
  let originTs0 = Math.floor(originAbs / TILE_BASE_M);
  if (originTs0 >= ctx.tilesAround0) originTs0 = 0;
  const centreTs0 = Math.floor(centreAbs / TILE_BASE_M);
  return {
    ringKey: ctx.ringKey,
    tilesAround0: ctx.tilesAround0,
    size: N,
    stepM: step,
    widthM: width,
    origin: { ts0: originTs0, s: originAbs - originTs0 * TILE_BASE_M, u: u0 },
    centre: { ts0: centreTs0, s: centreAbs - centreTs0 * TILE_BASE_M, u: centre.u },
    timeS: safeTimeS,
    carved: fine,
    heights,
    cover,
    water,
    cloud,
    albedo,
    minHeightM: Number.isFinite(minH) ? minH : 0,
    maxHeightM: Number.isFinite(maxH) ? maxH : 0,
  };
}
