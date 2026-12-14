// Waterfalls, rapids and rim cascades (design 35, "Waterfalls and rapids"; decision
// `2026-12-08-rim-cascades`): notable places for the explore loop, with position, drop and
// discharge.
import type { NetworkCrossing } from './tree.ts';
import {
  type Build,
  CELL_LAKE,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  downIndex,
  type Feature,
} from './tree.ts';

export const FEATURE_KIND = {
  waterfall: 1,
  rapids: 2,
  /** A flowing rim cascade: returned water pouring from the rim wall. */
  rimCascade: 3,
  /** A stopped rim cascade on a failing ring: a dry chute down the wall. */
  dryCascade: 4,
} as const;

/** A drop at least this tall over a reach at least this steep is a waterfall. */
export const WATERFALL_DROP_M = 20;
export const WATERFALL_SLOPE = 0.03;
/** A reach at least this steep (and dropping 5 m) is rapids. */
export const RAPIDS_SLOPE = 0.006;
/** Most waterfalls and rapids kept per province (the largest by drop times discharge). */
export const MAX_FEATURES = 48;

const FEATURE_SCRATCH = {
  cap: 0,
  kindOf: new Uint8Array(0),
  mainUp: new Int32Array(0),
};

export function findFeatures(
  b: Build,
  crossings: readonly NetworkCrossing[],
  cascadeCell: number,
): Feature[] {
  if (!b || !Number.isSafeInteger(b.n) || b.n <= 0 || !Number.isInteger(b.nx) || b.nx <= 0) {
    return [];
  }
  if (!Number.isFinite(b.cellM) || b.cellM <= 0) return [];
  const n = b.n;
  const nx = b.nx;
  const cellM = b.cellM;
  const flags = b.flags;
  const q = b.q;
  const level = b.level;
  const down = b.down;
  const cellChannel = CELL_RIVER | CELL_STREAM;
  const cellWater = CELL_LAKE | CELL_SEA;

  if (FEATURE_SCRATCH.cap < n) {
    FEATURE_SCRATCH.cap = n;
    FEATURE_SCRATCH.kindOf = new Uint8Array(n);
    FEATURE_SCRATCH.mainUp = new Int32Array(n);
  }
  const kindOf = FEATURE_SCRATCH.kindOf.subarray(0, n);
  const mainUp = FEATURE_SCRATCH.mainUp.subarray(0, n);
  kindOf.fill(0);
  mainUp.fill(-1);

  const found: (Feature & { score: number })[] = [];
  const centreS = (idx: number) => ((idx % nx) + 0.5) * cellM;
  const centreU = (idx: number) => (Math.floor(idx / nx) + 0.5) * cellM;

  // Classify every channel reach, then keep one feature per run of steep reaches: at its
  // foot, with the drop of the whole run up the main stem.
  for (let c = 0; c < n; c++) {
    const f = flags[c] as number;
    if ((f & cellChannel) === 0 || (f & cellWater) !== 0) continue;
    const d = downIndex(b, c);
    if (d < 0) continue;
    const m = mainUp[d] as number;
    if (m < 0 || (q[c] as number) > (q[m] as number)) mainUp[d] = c;
    const drop = (level[c] as number) - (level[d] as number);
    const run = (down[c] as number) & 1 ? cellM * Math.SQRT2 : cellM;
    const slope = drop / run;
    if (drop >= WATERFALL_DROP_M && slope >= WATERFALL_SLOPE) kindOf[c] = FEATURE_KIND.waterfall;
    else if (drop >= 5 && slope >= RAPIDS_SLOPE) kindOf[c] = FEATURE_KIND.rapids;
  }
  for (let c = 0; c < b.n; c++) {
    const kind = kindOf[c] as number;
    if (kind === 0) continue;
    const d = downIndex(b, c);
    if (d < 0 || d >= b.n) continue;
    if (kindOf[d] === kind) continue; // not the foot of its run
    let top = c;
    let guard = b.n;
    for (;;) {
      const up = mainUp[top] as number;
      if (up < 0 || kindOf[up] !== kind || guard-- <= 0) break;
      top = up;
    }
    const drop = (b.level[top] as number) - (b.level[d] as number);
    const q = b.q[c] as number;
    if (!Number.isFinite(drop) || !Number.isFinite(q)) continue;
    found.push({
      kind,
      cell: c,
      sRelM: (centreS(c) + centreS(d)) * 0.5,
      uRelM: (centreU(c) + centreU(d)) * 0.5,
      dropM: drop,
      dischargeM3s: q,
      score: drop * q,
    });
  }

  // A river entering below its crossing falls at the border.
  for (const x of crossings ?? []) {
    if (x.dir !== 0 || !Number.isInteger(x.cell) || x.cell < 0 || x.cell >= b.n) continue;
    const drop = x.heightM - (b.level[x.cell] as number);
    if (!Number.isFinite(drop) || drop < WATERFALL_DROP_M) continue;
    const q = Number.isFinite(x.dischargeM3s) ? x.dischargeM3s : 0;
    found.push({
      kind: FEATURE_KIND.waterfall,
      cell: x.cell,
      sRelM: centreS(x.cell),
      uRelM: centreU(x.cell),
      dropM: drop,
      dischargeM3s: q,
      score: drop * q,
    });
  }

  found.sort((a, c) => c.score - a.score || a.cell - c.cell || a.kind - c.kind);
  const kept: Feature[] = found
    .slice(0, MAX_FEATURES)
    .map(({ kind, cell, sRelM, uRelM, dropM, dischargeM3s }) => ({
      kind,
      cell,
      sRelM,
      uRelM,
      dropM,
      dischargeM3s,
    }));

  const node = b.node;
  if (
    node &&
    node.cascade !== 0 &&
    Number.isInteger(cascadeCell) &&
    cascadeCell >= 0 &&
    cascadeCell < b.n
  ) {
    kept.push({
      kind: node.cascade === 1 ? FEATURE_KIND.rimCascade : FEATURE_KIND.dryCascade,
      cell: cascadeCell,
      sRelM: centreS(cascadeCell),
      // At the wall itself, not the cell centre.
      uRelM: node.cascadeSide * b.ctx.halfWidthM - b.originU,
      dropM: node.cascadeDropM,
      dischargeM3s: node.cascadeQ,
    });
  }
  kept.sort((a, c) => a.cell - c.cell || a.kind - c.kind);
  return kept;
}
