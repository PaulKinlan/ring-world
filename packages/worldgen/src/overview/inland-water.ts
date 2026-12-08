// Lakes and great rivers on the overview map (the arch in the sky), from every province's
// river network (decision 2026-12-08-overview-inland-water: build every network).
//
// The overview itself is made from sampleCoarse, which knows only the seas. Inland water
// needs the networks, which take 2 to 8 ms each in Chromium and number 300 to 47,000 a ring,
// so they come later: the page asks for every province's network at a low priority, adds each
// one here as it arrives, and uploads the rows that changed again.
//
// A texel turns to water when lakes and river channels cover at least half of it. Rivers are
// counted by their channel area (width x cell length), so only the widest show, and only on
// rings whose texels are small; lakes by their cells.
import type { OverviewData } from '@arcward/core';
import { floorMod } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import { LAKE_EPHEMERAL } from '../water/network/lakes.ts';
import { PROVINCE_ROW_MAX, PROVINCE_ROW_MIN, provinceIdOf } from '../water/network/province.ts';
import {
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  type WaterNetwork,
} from '../water/network/tree.ts';

/** Share of a texel that lakes and rivers must cover for it to show as water. */
export const OVERVIEW_WATER_COVER = 0.5;

/** Inland water gathered for one ring's overview map. */
export interface OverviewInlandWater {
  readonly ringKey: string;
  readonly width: number;
  readonly height: number;
  /** Square metres of lake and channel in each texel. */
  readonly coverM2: Float32Array;
  /** Lowest water surface in each texel, metres (+Infinity where none). */
  readonly levelM: Float32Array;
  /** Provinces already added. */
  readonly added: Set<number>;
  /** Water colour, RGBA8. */
  readonly rgb: readonly [number, number, number];
  readonly texelS: number;
  readonly texelU: number;
}

/**
 * Every province of the ring, nearest first to the place `sM` (metres along the ring), so the
 * arch fills in from where the player stands.
 */
export function overviewProvinceOrder(ctx: RingContext, sM: number): number[] {
  const P = ctx.provincePeriodS;
  const c = Math.floor(floorMod(sM / ctx.spec.circumferenceM, 1) * P);
  const out: number[] = [];
  for (let d = 0; d <= P >> 1; d++) {
    const cols = d === 0 || d * 2 === P ? [c + d] : [c + d, c - d];
    for (const col of cols) {
      const cs = floorMod(col, P);
      for (let cu = PROVINCE_ROW_MIN; cu <= PROVINCE_ROW_MAX; cu++) out.push(provinceIdOf(cs, cu));
    }
  }
  return out;
}

/** An empty inland-water map for a `width` x `height` overview of this ring. */
export function createOverviewInlandWater(
  ctx: RingContext,
  width: number,
  height: number,
): OverviewInlandWater {
  const mat = ctx.materialsById[ctx.materialIds.water];
  const c = mat ? mat.baseColorRGB : ([0.1, 0.2, 0.3] as const);
  const n = width * height;
  return {
    ringKey: ctx.ringKey,
    width,
    height,
    coverM2: new Float32Array(n),
    levelM: new Float32Array(n).fill(Number.POSITIVE_INFINITY),
    added: new Set(),
    rgb: [
      Math.round(clamp(c[0], 0, 1) * 255),
      Math.round(clamp(c[1], 0, 1) * 255),
      Math.round(clamp(c[2], 0, 1) * 255),
    ],
    texelS: ctx.spec.circumferenceM / width,
    texelU: ctx.spec.widthM / height,
  };
}

/**
 * Add one province's lakes and rivers. Returns the `[start, end)` rows it touched, or null
 * when it adds nothing (dry, no lakes, or already added).
 */
export function addNetworkToOverview(
  ctx: RingContext,
  w: OverviewInlandWater,
  net: WaterNetwork,
): [number, number] | null {
  if (w.added.has(net.provinceId)) return null;
  w.added.add(net.provinceId);
  const C = ctx.spec.circumferenceM;
  const half = ctx.spec.widthM * 0.5;
  const cellM = net.cellM;
  // Split a cell into k x k parts when it is wider than a texel, so its area lands where it is.
  const k = Math.max(1, Math.ceil(cellM / Math.min(w.texelS, w.texelU)));
  const part = cellM / k;
  let r0 = w.height;
  let r1 = -1;
  for (let j = 0; j < net.ny; j++) {
    for (let i = 0; i < net.nx; i++) {
      const idx = j * net.nx + i;
      const f = net.flags[idx] as number;
      if ((f & CELL_IN) === 0 || (f & CELL_SEA) !== 0) continue;
      let areaM2 = 0;
      if ((f & CELL_LAKE) !== 0) {
        const lake = net.lakes[net.lakeIndex[idx] as number];
        if (!lake || (lake.flags & LAKE_EPHEMERAL) !== 0) continue;
        areaM2 = cellM * cellM;
      } else if ((f & CELL_RIVER) !== 0 && (f & CELL_EPHEMERAL) === 0) {
        areaM2 = Math.min(net.widthM[idx] as number, cellM) * cellM;
      } else {
        continue;
      }
      const level = net.levelM[idx] as number;
      const a = areaM2 / (k * k);
      for (let b = 0; b < k; b++) {
        const u = net.originU + j * cellM + (b + 0.5) * part;
        if (u < -half || u >= half) continue;
        const y = Math.min(w.height - 1, Math.floor(((u + half) / ctx.spec.widthM) * w.height));
        for (let c = 0; c < k; c++) {
          const s = floorMod(net.originS + i * cellM + (c + 0.5) * part, C);
          const x = Math.min(w.width - 1, Math.floor((s / C) * w.width));
          const t = y * w.width + x;
          w.coverM2[t] = (w.coverM2[t] as number) + a;
          if (level < (w.levelM[t] as number)) w.levelM[t] = level;
          if (y < r0) r0 = y;
          if (y + 1 > r1) r1 = y + 1;
        }
      }
    }
  }
  return r1 > r0 ? [r0, r1] : null;
}

/**
 * Mark the texels of an overview band that inland water covers: A = 255, the water colour,
 * and the height lowered to the water surface. Returns whether anything changed.
 */
export function applyInlandWater(w: OverviewInlandWater, band: OverviewData): boolean {
  if (band.width !== w.width || band.height !== w.height) return false;
  const need = OVERVIEW_WATER_COVER * w.texelS * w.texelU;
  const [r0, r1] = band.rows;
  let changed = false;
  for (let y = r0; y < r1; y++) {
    for (let x = 0; x < w.width; x++) {
      const t = y * w.width + x;
      if ((w.coverM2[t] as number) < need) continue;
      const o = ((y - r0) * w.width + x) * 4;
      if (band.albedo[o + 3] === 255) continue;
      band.albedo[o] = w.rgb[0];
      band.albedo[o + 1] = w.rgb[1];
      band.albedo[o + 2] = w.rgb[2];
      band.albedo[o + 3] = 255;
      const h = (y - r0) * w.width + x;
      const level = Math.fround(w.levelM[t] as number);
      if (level < (band.heights[h] as number)) band.heights[h] = level;
      changed = true;
    }
  }
  return changed;
}
