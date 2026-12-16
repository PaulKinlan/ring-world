// Pass-2 batch gully and single-province river tile setup for `pass2-gully.wasm` (modes 0..5).
import type { RingContext } from '../../../../context/ring-context.ts';
import type { ProvinceCarve } from '../../../../water/carve/prepare.ts';
import type { CarveSet } from '../../../../water/carve/valley.ts';
import type { TileCarveFast } from '../../density.ts';
import type { Pass2BatchKernel } from './kernel-types.ts';

const PASS2_BATCH_MAX_GULLY_CELLS = 8;
const PASS2_BATCH_MAX_RIVER_SEGS = 16;
const PASS2_BATCH_MAX_CELL_SEGS = 32;

const INV_SQRT2 = Math.SQRT1_2;
const GULLY_DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const GULLY_DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;

// Reusable scratch for mode-5 segment deduplication (zero per-tile allocations)
const mode5SegIds = new Int32Array(PASS2_BATCH_MAX_RIVER_SEGS);

function writeGullyBlock(
  k: Pass2BatchKernel,
  blkIdx: number,
  p: ProvinceCarve | null,
  sShift: number,
): void {
  const baseByte = 141376 + blkIdx * 64;
  const gf = k.gullyF64;
  const gi = k.gullyI32;
  const b8 = baseByte >> 3;
  const b4 = baseByte >> 2;
  if (!p) {
    gi[b4 + 12] = 0;
    return;
  }
  gf[b8] = p.originS;
  gf[b8 + 1] = p.originU;
  gf[b8 + 2] = sShift;
  gf[b8 + 3] = 1 / p.cellM;
  gf[b8 + 4] = p.cellM;
  gi[b4 + 10] = p.nx;
  gi[b4 + 11] = p.ny;
  gi[b4 + 12] = 1;
}

function appendGullyCell(
  k: Pass2BatchKernel,
  slot: number,
  blkIdx: number,
  p: ProvinceCarve,
  ci: number,
  cj: number,
  dir: number,
  segStart: number,
  segEnd: number,
): void {
  const baseByte = 141504 + slot * 64;
  const gf = k.gullyF64;
  const gi = k.gullyI32;
  const b8 = baseByte >> 3;
  const b4 = baseByte >> 2;
  const cell = cj * p.nx + ci;
  const hasGully = dir >= 0 && dir < 8 ? 1 : 0;
  let ex = 0;
  let ey = 0;
  if (hasGully) {
    const diag = (dir & 1) === 1;
    ex = diag ? (GULLY_DI[dir] as number) * INV_SQRT2 : (GULLY_DI[dir] as number);
    ey = diag ? (GULLY_DJ[dir] as number) * INV_SQRT2 : (GULLY_DJ[dir] as number);
  }
  gf[b8] = ex;
  gf[b8 + 1] = ey;
  gf[b8 + 2] = ci * p.cellM;
  gf[b8 + 3] = cj * p.cellM;
  gi[b4 + 8] = blkIdx;
  gi[b4 + 9] = ci;
  gi[b4 + 10] = cj;
  gi[b4 + 11] = (p.provinceId * 0x9e37_79b1 + cell) | 0;
  gi[b4 + 12] = hasGully;
  gi[b4 + 13] = segStart;
  gi[b4 + 14] = segEnd;
}

function writeRiverSeg(k: Pass2BatchKernel, slot: number, p: ProvinceCarve, segIdx: number): void {
  const baseByte = 142144 + slot * 160;
  const gf = k.gullyF64;
  const gi = k.gullyI32;
  const b8 = baseByte >> 3;
  const ax = p.ax[segIdx] as number;
  const ay = p.ay[segIdx] as number;
  const dx = (p.bx[segIdx] as number) - ax;
  const dy = (p.by[segIdx] as number) - ay;
  const reach = p.reach[segIdx] as number;
  const len2 = dx * dx + dy * dy;
  gf[b8] = ax;
  gf[b8 + 1] = ay;
  gf[b8 + 2] = dx;
  gf[b8 + 3] = dy;
  gf[b8 + 4] = Math.min(dx, 0) - reach;
  gf[b8 + 5] = Math.max(dx, 0) + reach;
  gf[b8 + 6] = Math.min(dy, 0) - reach;
  gf[b8 + 7] = Math.max(dy, 0) + reach;
  gf[b8 + 8] = len2;
  gf[b8 + 9] = Math.sqrt(len2);
  gf[b8 + 10] = p.m1[segIdx] as number;
  gf[b8 + 11] = p.m2[segIdx] as number;
  gf[b8 + 12] = p.valley[segIdx] as number;
  gf[b8 + 13] = p.ha[segIdx] as number;
  gf[b8 + 14] = p.hb[segIdx] as number;
  gf[b8 + 15] = p.sa[segIdx] as number;
  gf[b8 + 16] = p.sb[segIdx] as number;
  gf[b8 + 17] = p.da[segIdx] as number;
  gf[b8 + 18] = p.db[segIdx] as number;
  gi[(baseByte + 152) >> 2] = p.flags[segIdx] as number;
}

function relSShift(p: ProvinceCarve, sAbs: number, C: number): number {
  const r = sAbs - p.originS;
  if (r > (p.spanS + C) * 0.5) return -C;
  if (r < (p.spanS - C) * 0.5) return C;
  return 0;
}

function tileHasAnyLakeNear(
  p: ProvinceCarve,
  rsMin: number,
  rsMax: number,
  ruMin: number,
  ruMax: number,
): boolean {
  const invCM = 1 / p.cellM;
  const liMin = Math.floor(rsMin * invCM - 0.5);
  const liMax = Math.floor(rsMax * invCM - 0.5);
  const ljMin = Math.floor(ruMin * invCM - 0.5);
  const ljMax = Math.floor(ruMax * invCM - 0.5);
  for (let j = ljMin; j <= ljMax; j++) {
    if (j < -1 || j >= p.ny) continue;
    for (let i = liMin; i <= liMax; i++) {
      if (i < -1 || i >= p.nx) continue;
      if (i >= 0 && j >= 0) {
        if ((p.lakeNear[j * p.nx + i] as number) !== 0) return true;
      } else {
        for (let c = 0; c < 4; c++) {
          const ii = i + (c & 1);
          const jj = j + (c >> 1);
          if (
            ii >= 0 &&
            jj >= 0 &&
            ii < p.nx &&
            jj < p.ny &&
            p.lakeIndex[jj * p.nx + ii] !== 0xffff
          ) {
            return true;
          }
        }
      }
    }
  }
  return false;
}

function trySetupMode5River(
  k: Pass2BatchKernel,
  ctx: RingContext,
  carveSet: CarveSet,
  tileSMin: number,
  tileSMax: number,
  uMin: number,
  uMax: number,
): number {
  if (carveSet.fineGrid !== null || carveSet.provinces.length !== 1) return 0;
  const p = carveSet.provinces[0] as ProvinceCarve;
  if ((p.bucketPad ?? 0) !== 0) return 0;
  const C = ctx.spec.circumferenceM;
  const sShift = relSShift(p, tileSMin, C);
  if (sShift !== relSShift(p, tileSMax, C)) return 0;

  const rsMin = tileSMin - p.originS + sShift;
  const rsMax = tileSMax - p.originS + sShift;
  const ruMin = uMin - p.originU;
  const ruMax = uMax - p.originU;
  if (tileHasAnyLakeNear(p, rsMin, rsMax, ruMin, ruMax)) return 0;

  const invCM = 1 / p.cellM;
  const iMin = Math.max(0, Math.floor(rsMin * invCM));
  const iMax = Math.min(p.nx - 1, Math.floor(rsMax * invCM));
  const jMin = Math.max(0, Math.floor(ruMin * invCM));
  const jMax = Math.min(p.ny - 1, Math.floor(ruMax * invCM));

  writeGullyBlock(k, 0, p, sShift);
  writeGullyBlock(k, 1, null, 0);

  let cellCount = 0;
  let segCount = 0;
  let cellSegCount = 0;
  const gi = k.gullyI32;

  for (let j = jMin; j <= jMax; j++) {
    const row = j * p.nx;
    for (let i = iMin; i <= iMax; i++) {
      if (cellCount >= PASS2_BATCH_MAX_GULLY_CELLS) return 0;
      const cell = row + i;
      const b0 = p.count > 0 ? (p.bucketStart[cell] as number) : 0;
      const b1 = p.count > 0 ? (p.bucketStart[cell + 1] as number) : 0;
      const segStart = cellSegCount;
      for (let q = b0; q < b1; q++) {
        if (cellSegCount >= PASS2_BATCH_MAX_CELL_SEGS) return 0;
        const segId = p.bucketItems[q] as number;
        let slot = -1;
        for (let s = 0; s < segCount; s++) {
          if (mode5SegIds[s] === segId) {
            slot = s;
            break;
          }
        }
        if (slot < 0) {
          if (segCount >= PASS2_BATCH_MAX_RIVER_SEGS) return 0;
          slot = segCount++;
          mode5SegIds[slot] = segId;
          writeRiverSeg(k, slot, p, segId);
        }
        gi[(142016 + cellSegCount * 4) >> 2] = slot;
        cellSegCount++;
      }
      appendGullyCell(
        k,
        cellCount++,
        0,
        p,
        i,
        j,
        p.gullyDir[cell] as number,
        segStart,
        cellSegCount,
      );
    }
  }
  return cellCount;
}

/** Uploads per-tile gully/river carving metadata into `pass2-gully` and returns the effective carve mode. */
export function setupGullyTile(
  k: Pass2BatchKernel,
  ctx: RingContext,
  carveSet: CarveSet,
  carveFast: TileCarveFast,
  tileSMin: number,
  tileSMax: number,
  uMin: number,
  uMax: number,
): number {
  let effMode: number = carveFast.mode;
  let cellCount = 0;

  if (effMode === 0) {
    const m5Cells = trySetupMode5River(k, ctx, carveSet, tileSMin, tileSMax, uMin, uMax);
    if (m5Cells > 0) {
      effMode = 5;
      cellCount = m5Cells;
    }
  } else if (effMode === 2) {
    const p = carveFast.block;
    if (!p) {
      effMode = 0;
    } else {
      writeGullyBlock(k, 0, p, carveFast.sShift);
      writeGullyBlock(k, 1, null, 0);
      const ci = carveFast.cell % p.nx;
      const cj = (carveFast.cell - ci) / p.nx;
      appendGullyCell(k, 0, 0, p, ci, cj, carveFast.dir, 0, 0);
      cellCount = 1;
    }
  } else if (effMode === 3 || effMode === 4) {
    writeGullyBlock(k, 0, carveFast.block, carveFast.sShift);
    writeGullyBlock(k, 1, effMode === 4 ? carveFast.blockB : null, carveFast.sShiftB);

    const collectBlock = (
      blkIdx: number,
      p: ProvinceCarve | null,
      sShift: number,
      buMin: number,
      buMax: number,
    ): boolean => {
      if (!p) return true;
      const invCM = 1 / p.cellM;
      const iMin = Math.max(0, Math.floor((tileSMin - p.originS + sShift) * invCM));
      const iMax = Math.min(p.nx - 1, Math.floor((tileSMax - p.originS + sShift) * invCM));
      const jMin = Math.max(0, Math.floor((buMin - p.originU) * invCM));
      const jMax = Math.min(p.ny - 1, Math.floor((buMax - p.originU) * invCM));
      for (let j = jMin; j <= jMax; j++) {
        const row = j * p.nx;
        for (let i = iMin; i <= iMax; i++) {
          if (cellCount >= PASS2_BATCH_MAX_GULLY_CELLS) return false;
          appendGullyCell(k, cellCount++, blkIdx, p, i, j, p.gullyDir[row + i] as number, 0, 0);
        }
      }
      return true;
    };

    if (effMode === 3) {
      if (!collectBlock(0, carveFast.block, carveFast.sShift, uMin, uMax)) effMode = 0;
    } else {
      const sp = carveFast.splitU;
      const okA = collectBlock(0, carveFast.block, carveFast.sShift, uMin, Math.min(uMax, sp));
      const okB =
        okA && collectBlock(1, carveFast.blockB, carveFast.sShiftB, Math.max(uMin, sp), uMax);
      if (!okB) effMode = 0;
    }
  }

  k.gullyF64[141312 >> 3] = carveFast.splitU;
  k.gullyI32[141328 >> 2] = effMode;
  k.gullyI32[141332 >> 2] = cellCount;
  // Pass 0 to filter-emit for both mode 0 and mode 5 so filter_center checks h < surfM.
  k.filtI32[2112 >> 2] = effMode === 0 || effMode === 5 ? 0 : effMode;
  return effMode;
}
