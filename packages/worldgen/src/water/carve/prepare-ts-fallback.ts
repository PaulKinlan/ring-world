// Pure-TS topology, CSR bucket, and mask fallback helpers for `prepareProvince`
// (`packages/worldgen/src/water/carve/prepare.ts`, #1492, #6130).
import type { RingContext } from '../../context/ring-context.ts';
import {
  CELL_IN,
  CELL_LAKE,
  CELL_SEA,
  DOWN_OUTFLOW,
  downIndex,
  type WaterNetwork,
} from '../network/tree.ts';

/** Same layout as `DOWN_DI`/`DOWN_DJ` in tree.ts. */
const DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;

export function outflowGullyDirection(
  ctx: RingContext,
  net: WaterNetwork,
  out: { readonly sM: number; readonly uM: number },
  c: number,
): number {
  const paX = ((c % net.nx) + 0.5) * net.cellM;
  const paY = (Math.floor(c / net.nx) + 0.5) * net.cellM;
  const C = ctx.spec.circumferenceM;
  let dx = out.sM - net.originS - paX;
  dx -= Math.round(dx / C) * C;
  const dy = out.uM - net.originU - paY;
  let best = 0;
  let bestDot = Number.NEGATIVE_INFINITY;
  for (let k = 0; k < 8; k++) {
    const dot = (dx * (DI[k] as number) + dy * (DJ[k] as number)) / (k & 1 ? Math.SQRT2 : 1);
    if (dot > bestDot) {
      bestDot = dot;
      best = k;
    }
  }
  return best;
}

export function prepareTsTopology(
  net: WaterNetwork,
  n: number,
): { mainUp: Int32Array; levelL: Float64Array } {
  const mainUp = new Int32Array(n).fill(-1);
  for (let c = 0; c < n; c++) {
    const d = downIndex(net, c);
    if (d < 0) continue;
    const m = mainUp[d] as number;
    if (
      m < 0 ||
      (net.dischargeM3s[c] as number) > (net.dischargeM3s[m] as number) ||
      ((net.dischargeM3s[c] as number) === (net.dischargeM3s[m] as number) && c < m)
    ) {
      mainUp[d] = c;
    }
  }

  const levelL = Float64Array.from(net.levelM);
  for (const x of net.crossings) {
    if (x.cell < 0 || x.cell >= n) continue;
    const h = Math.fround(x.heightM);
    if (h < (levelL[x.cell] as number)) levelL[x.cell] = h;
  }
  const indeg = new Int32Array(n);
  for (let c = 0; c < n; c++) {
    const d = downIndex(net, c);
    if (d >= 0) indeg[d] = (indeg[d] as number) + 1;
  }
  const queue: number[] = [];
  for (let c = 0; c < n; c++) if (indeg[c] === 0) queue.push(c);
  for (let q = 0; q < queue.length; q++) {
    const c = queue[q] as number;
    const d = downIndex(net, c);
    if (d < 0) continue;
    if ((levelL[c] as number) < (levelL[d] as number)) levelL[d] = levelL[c] as number;
    indeg[d] = (indeg[d] as number) - 1;
    if (indeg[d] === 0) queue.push(d);
  }
  return { mainUp, levelL };
}

export function buildTsBucketsAndMasks(
  ctx: RingContext,
  net: WaterNetwork,
  n: number,
  count: number,
  ax: Float64Array,
  ay: Float64Array,
  bx: Float64Array,
  by: Float64Array,
  reach: Float64Array,
  outCrossing: { readonly sM: number; readonly uM: number } | undefined,
): {
  bucketStart: Int32Array;
  bucketItems: Int32Array;
  lakeIndex: Uint16Array;
  lakeNear: Uint8Array;
  gullyDir: Uint8Array;
} {
  const { nx, ny, cellM } = net;
  const bucketStart = new Int32Array(n + 1);
  const invCellM = 1 / cellM;
  for (let i = 0; i < count; i++) {
    const r = reach[i] as number;
    const axI = ax[i] as number;
    const bxI = bx[i] as number;
    const ayI = ay[i] as number;
    const byI = by[i] as number;
    const x0 = Math.max(0, Math.floor((Math.min(axI, bxI) - r) * invCellM));
    const x1 = Math.min(nx - 1, Math.floor((Math.max(axI, bxI) + r) * invCellM));
    const y0 = Math.max(0, Math.floor((Math.min(ayI, byI) - r) * invCellM));
    const y1 = Math.min(ny - 1, Math.floor((Math.max(ayI, byI) + r) * invCellM));
    for (let j = y0; j <= y1; j++) {
      const rowOff = j * nx + 1;
      for (let k = x0; k <= x1; k++) {
        bucketStart[rowOff + k] = (bucketStart[rowOff + k] as number) + 1;
      }
    }
  }
  for (let k = 0; k < n; k++) {
    bucketStart[k + 1] = (bucketStart[k + 1] as number) + (bucketStart[k] as number);
  }
  const fill = bucketStart.slice();
  const bucketItems = new Int32Array(bucketStart[n] as number);
  for (let i = 0; i < count; i++) {
    const r = reach[i] as number;
    const axI = ax[i] as number;
    const bxI = bx[i] as number;
    const ayI = ay[i] as number;
    const byI = by[i] as number;
    const x0 = Math.max(0, Math.floor((Math.min(axI, bxI) - r) * invCellM));
    const x1 = Math.min(nx - 1, Math.floor((Math.max(axI, bxI) + r) * invCellM));
    const y0 = Math.max(0, Math.floor((Math.min(ayI, byI) - r) * invCellM));
    const y1 = Math.min(ny - 1, Math.floor((Math.max(ayI, byI) + r) * invCellM));
    for (let j = y0; j <= y1; j++) {
      const rowOff = j * nx;
      for (let k = x0; k <= x1; k++) {
        const cell = rowOff + k;
        bucketItems[fill[cell] as number] = i;
        fill[cell] = (fill[cell] as number) + 1;
      }
    }
  }

  const lakeIndex = new Uint16Array(n).fill(0xffff);
  for (let c = 0; c < n; c++) {
    if (((net.flags[c] as number) & CELL_LAKE) !== 0) lakeIndex[c] = net.lakeIndex[c] as number;
  }

  const lakeNear = new Uint8Array(n);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      let any = false;
      for (let dj = 0; dj <= 1 && !any; dj++) {
        for (let di = 0; di <= 1; di++) {
          const ii = i + di;
          const jj = j + dj;
          if (ii < nx && jj < ny && lakeIndex[jj * nx + ii] !== 0xffff) {
            any = true;
            break;
          }
        }
      }
      lakeNear[j * nx + i] = any ? 1 : 0;
    }
  }

  const gullyDir = new Uint8Array(n).fill(255);
  for (let c = 0; c < n; c++) {
    const f = net.flags[c] as number;
    if ((f & CELL_IN) === 0 || (f & (CELL_SEA | CELL_LAKE)) !== 0) continue;
    const code = net.down[c] as number;
    if (code < 8) gullyDir[c] = code;
    else if (code === DOWN_OUTFLOW && outCrossing) {
      gullyDir[c] = outflowGullyDirection(ctx, net, outCrossing, c);
    }
  }

  return { bucketStart, bucketItems, lakeIndex, lakeNear, gullyDir };
}
