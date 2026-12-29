import { LAKE_EPHEMERAL } from '../water/network/lakes.ts';
import {
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  type WaterNetwork,
} from '../water/network/tree.ts';
import {
  accumulateCellOverlap,
  cellRowBounds,
  type OverlapTarget,
} from './preview/wasm/fallback-ts.ts';

export function visitWaterOverlaps(
  W: number,
  w: OverlapTarget,
  net: WaterNetwork,
): [number, number] | null {
  const cellM = net.cellM;
  const cellA = cellM * cellM;
  const half = W * 0.5;
  const invTexelS = 1 / w.texelS;
  let r0 = w.height;
  let r1 = -1;
  for (let j = 0; j < net.ny; j++) {
    // The cell's extent across u, clipped to the floor.
    const ua = Math.max(net.originU + j * cellM, -half);
    const ub = Math.min(net.originU + (j + 1) * cellM, half);
    if (ub <= ua) continue;
    const ya = Math.max(0, Math.min(w.height - 1, Math.floor(((ua + half) / W) * w.height)));
    const yb = Math.min(w.height - 1, Math.floor(((ub + half) / W) * w.height - 1e-9));
    if (yb < ya) continue;
    const rowOff = j * net.nx;
    for (let i = 0; i < net.nx; i++) {
      const idx = rowOff + i;
      const f = net.flags[idx] as number;
      if ((f & CELL_IN) === 0 || (f & CELL_SEA) !== 0) continue;
      let areaM2 = 0;
      if ((f & CELL_LAKE) !== 0) {
        const lake = net.lakes?.[net.lakeIndex[idx] as number];
        if (!lake || (lake.flags & LAKE_EPHEMERAL) !== 0) continue;
        areaM2 = cellA;
      } else if ((f & CELL_RIVER) !== 0 && (f & CELL_EPHEMERAL) === 0) {
        const riverW = net.widthM[idx] as number;
        if (!Number.isFinite(riverW) || riverW <= 0) continue;
        areaM2 = Math.min(riverW, cellM) * cellM;
      } else {
        continue;
      }
      const sa = net.originS + i * cellM;
      if (
        accumulateCellOverlap(
          w,
          half,
          invTexelS,
          cellA,
          ua,
          ub,
          ya,
          yb,
          sa,
          sa + cellM,
          areaM2,
          net.levelM[idx] as number,
        )
      ) {
        if (cellRowBounds[0] < r0) r0 = cellRowBounds[0];
        if (cellRowBounds[1] > r1) r1 = cellRowBounds[1];
      }
    }
  }
  return r1 > r0 ? [r0, r1] : null;
}
