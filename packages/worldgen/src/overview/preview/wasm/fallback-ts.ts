// Optimized pure-TS ALGO_TS_FIRST fallbacks for overview inland-water packed network
// accumulation (`addPackedNetworkToOverview`) and band stamping (`applyInlandWater`), #6707.
import { floorMod, type OverviewData } from '@arcward/core';
import { LAKE_EPHEMERAL } from '../../../water/network/lakes.ts';
import {
  PACKED_LAKE_BYTES,
  PACKED_LAKE_FLAGS_OFFSET,
  type packedNetworkLayout,
} from '../../../water/network/pack.ts';
import { CELL_EPHEMERAL, CELL_LAKE } from '../../../water/network/tree.ts';
import type { OverviewInlandWater } from '../../inland-water.ts';

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export const cellRowBounds: [number, number] = [0, -1];

export type OverlapTarget =
  | OverviewInlandWater
  | (Pick<OverviewInlandWater, 'width' | 'height' | 'texelS' | 'texelU'> & {
      emit(index: number, area: number, level: number): void;
    });

function overlap(w: OverlapTarget, t: number, area: number, level: number): void {
  if ('emit' in w) {
    w.emit(t, area, level);
    return;
  }
  w.coverM2[t] = (w.coverM2[t] as number) + area;
  if (Number.isFinite(level) && level < (w.levelM[t] as number)) w.levelM[t] = level;
}

/** Accumulates one water-network cell's overlap against overview texels with 0-ULP parity. */
export function accumulateCellOverlap(
  w: OverlapTarget,
  half: number,
  invTexelS: number,
  cellA: number,
  ua: number,
  ub: number,
  ya: number,
  yb: number,
  sa: number,
  sb: number,
  areaM2: number,
  level: number,
): boolean {
  if (sb <= sa) return false;
  const xa = Math.floor(sa * invTexelS);
  // Subtract epsilon in texel space (not metre space) so large great-ring coordinates
  // (sb ~ 1e12 m, ulp ~ 1e-4 m) do not swallow 1e-9 and miss the single-texel fast path.
  const xb = Math.max(xa, Math.floor(sb * invTexelS - 1e-9));
  if (!Number.isSafeInteger(xa) || !Number.isSafeInteger(xb) || xb < xa || xb - xa > w.width) {
    return false;
  }
  const texelS = w.texelS;
  const texelU = w.texelU;
  const width = w.width;
  if (ya === yb && xa === xb) {
    const ty0 = ya * texelU - half;
    const du = Math.min(ub, ty0 + texelU) - Math.max(ua, ty0);
    if (du <= 0) return false;
    const tx0 = xa * texelS;
    const ds = Math.min(sb, tx0 + texelS) - Math.max(sa, tx0);
    if (ds <= 0) return false;
    const x = xa >= 0 && xa < width ? xa : floorMod(xa, width);
    const t = ya * width + x;
    overlap(w, t, (areaM2 * ds * du) / cellA, level);
    cellRowBounds[0] = ya;
    cellRowBounds[1] = ya + 1;
    return true;
  }
  let r0 = w.height;
  let r1 = -1;
  for (let y = ya; y <= yb; y++) {
    const ty0 = y * texelU - half;
    const du = Math.min(ub, ty0 + texelU) - Math.max(ua, ty0);
    if (du <= 0) continue;
    const rowBase = y * width;
    for (let xu = xa; xu <= xb; xu++) {
      const tx0 = xu * texelS;
      const ds = Math.min(sb, tx0 + texelS) - Math.max(sa, tx0);
      if (ds <= 0) continue;
      const x = xu >= 0 && xu < width ? xu : floorMod(xu, width);
      const t = rowBase + x;
      overlap(w, t, (areaM2 * ds * du) / cellA, level);
      if (y < r0) r0 = y;
      if (y + 1 > r1) r1 = y + 1;
    }
  }
  if (r1 <= r0) return false;
  cellRowBounds[0] = r0;
  cellRowBounds[1] = r1;
  return true;
}

/** Pure-TS packed-network overview accumulation using aligned typed views and single-texel fast path. */
export function accumulatePackedNetworkTs(
  specWidthM: number,
  w: OverviewInlandWater,
  buf: ArrayBuffer,
  v: DataView,
  L: ReturnType<typeof packedNetworkLayout>,
  nx: number,
  ny: number,
  nl: number,
  lakeAt: number,
  originS: number,
  originU: number,
  cellM: number,
  cellA: number,
): [number, number] | null {
  const n = nx * ny;
  const half = specWidthM * 0.5;
  const invTexelS = 1 / w.texelS;
  const wHeight = w.height;
  const wWidth = w.width;
  const texelS = w.texelS;
  const texelU = w.texelU;
  const coverM2 = w.coverM2;
  const levelM = w.levelM;
  const flags = new Uint8Array(buf, L.flags, n);
  const rawU8 = new Uint8Array(buf);
  const levelsF32 = IS_LITTLE_ENDIAN ? new Float32Array(buf, L.level, n) : null;
  const widthsF32 = IS_LITTLE_ENDIAN ? new Float32Array(buf, L.width, n) : null;
  const lakeIdxU16 = IS_LITTLE_ENDIAN ? new Uint16Array(buf, L.lakeIndex, n) : null;
  const levelOff = L.level;
  const widthOff = L.width;
  const lakeIndexOff = L.lakeIndex;

  let r0 = wHeight;
  let r1 = -1;
  for (let j = 0; j < ny; j++) {
    const ua = Math.max(originU + j * cellM, -half);
    const ub = Math.min(originU + (j + 1) * cellM, half);
    if (ub <= ua) continue;
    const ya = Math.max(0, Math.min(wHeight - 1, Math.floor(((ua + half) / specWidthM) * wHeight)));
    const yb = Math.min(wHeight - 1, Math.floor(((ub + half) / specWidthM) * wHeight - 1e-9));
    if (yb < ya) continue;
    const rowOff = j * nx;
    const singleY = ya === yb;
    const ty0Single = singleY ? ya * texelU - half : 0;
    const duSingle = singleY ? Math.min(ub, ty0Single + texelU) - Math.max(ua, ty0Single) : 0;
    if (singleY && duSingle <= 0) continue;
    const rowBaseSingle = ya * wWidth;
    for (let i = 0; i < nx; i++) {
      const idx = rowOff + i;
      const f = flags[idx] as number;
      if ((f & 3) !== 1 || (f & 12) === 0) continue;
      let areaM2 = 0;
      if ((f & CELL_LAKE) !== 0) {
        const lakeIdx = lakeIdxU16
          ? (lakeIdxU16[idx] as number)
          : v.getUint16(lakeIndexOff + 2 * idx, true);
        if (lakeIdx >= nl) continue;
        const lakeFlags = rawU8[
          lakeAt + lakeIdx * PACKED_LAKE_BYTES + PACKED_LAKE_FLAGS_OFFSET
        ] as number;
        if ((lakeFlags & LAKE_EPHEMERAL) !== 0) continue;
        areaM2 = cellA;
      } else if ((f & CELL_EPHEMERAL) === 0) {
        const riverW = widthsF32
          ? (widthsF32[idx] as number)
          : v.getFloat32(widthOff + 4 * idx, true);
        if (!Number.isFinite(riverW) || riverW <= 0) continue;
        areaM2 = Math.min(riverW, cellM) * cellM;
      } else {
        continue;
      }
      const sa = originS + i * cellM;
      const sb = sa + cellM;
      if (sb <= sa) continue;
      const lvl = levelsF32 ? (levelsF32[idx] as number) : v.getFloat32(levelOff + 4 * idx, true);
      if (singleY) {
        const xa = Math.floor(sa * invTexelS);
        const xb = Math.max(xa, Math.floor(sb * invTexelS - 1e-9));
        if (xa === xb && Number.isSafeInteger(xa)) {
          const tx0 = xa * texelS;
          const ds = Math.min(sb, tx0 + texelS) - Math.max(sa, tx0);
          if (ds > 0) {
            const x = xa >= 0 && xa < wWidth ? xa : floorMod(xa, wWidth);
            const t = rowBaseSingle + x;
            coverM2[t] = (coverM2[t] as number) + (areaM2 * ds * duSingle) / cellA;
            if (Number.isFinite(lvl) && lvl < (levelM[t] as number)) levelM[t] = lvl;
            if (ya < r0) r0 = ya;
            if (ya + 1 > r1) r1 = ya + 1;
          }
          continue;
        }
      }
      if (accumulateCellOverlap(w, half, invTexelS, cellA, ua, ub, ya, yb, sa, sb, areaM2, lvl)) {
        if (cellRowBounds[0] < r0) r0 = cellRowBounds[0];
        if (cellRowBounds[1] > r1) r1 = cellRowBounds[1];
      }
    }
  }
  return r1 > r0 ? [r0, r1] : null;
}

/** Pure-TS inland-water band stamper with flat contiguous scan for open rings. */
export function applyInlandWaterBandTs(
  w: OverviewInlandWater,
  band: OverviewData,
  r0: number,
  yStart: number,
  yEnd: number,
  need: number,
  optionBBandPairs: number,
): boolean {
  const width = w.width;
  const coverM2 = w.coverM2;
  const levelM = w.levelM;
  const stamped = w.stamped;
  const albedo = band.albedo;
  const heights = band.heights;
  const rgb0 = w.rgb[0] as number;
  const rgb1 = w.rgb[1] as number;
  const rgb2 = w.rgb[2] as number;
  let changed = false;
  if (optionBBandPairs === 0) {
    const tEnd = yEnd * width;
    for (let t = yStart * width, h = (yStart - r0) * width; t < tEnd; t++, h++) {
      if (!((coverM2[t] as number) >= need)) continue;
      const o = h * 4;
      const a = albedo[o + 3] as number;
      if (a === 255 && stamped[t] === 0) continue;
      if (a !== 255) {
        albedo[o] = rgb0;
        albedo[o + 1] = rgb1;
        albedo[o + 2] = rgb2;
        albedo[o + 3] = 255;
        stamped[t] = 1;
        changed = true;
      }
      const level = levelM[t] as number;
      if (level < (heights[h] as number)) {
        heights[h] = level;
        changed = true;
      }
    }
    return changed;
  }
  const invWidth = 1 / width;
  for (let y = yStart; y < yEnd; y++) {
    const rowT = y * width;
    const rowH = (y - r0) * width;
    for (let x = 0; x < width; x++) {
      if (floorMod((x + 0.5) * invWidth * optionBBandPairs, 1) >= 0.5) continue;
      const t = rowT + x;
      if (!((coverM2[t] as number) >= need)) continue;
      const h = rowH + x;
      const o = h * 4;
      const a = albedo[o + 3] as number;
      if (a === 255 && stamped[t] === 0) continue;
      if (a !== 255) {
        albedo[o] = rgb0;
        albedo[o + 1] = rgb1;
        albedo[o + 2] = rgb2;
        albedo[o + 3] = 255;
        stamped[t] = 1;
        changed = true;
      }
      const level = levelM[t] as number;
      if (level < (heights[h] as number)) {
        heights[h] = level;
        changed = true;
      }
    }
  }
  return changed;
}
