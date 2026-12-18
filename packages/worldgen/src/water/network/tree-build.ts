// Priority-flood drainage tree assembly, discharge accumulation, and channel classification.
import { hash2 } from '@arcward/rng';
import { type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import { provinceCrossings } from './crossings.ts';
import { finishLakes, type Lake, terminalLakes } from './lakes.ts';
import {
  DRY_RAIN_MM,
  MAX_DISCHARGE_M3S,
  outflowPerennialDischarge,
  provinceNode,
  RUNOFF_FRACTION,
  ringWaterGraph,
  SECONDS_PER_YEAR,
  unitS,
  WET_RAIN_MM,
} from './province.ts';
import {
  acquireBuildArrays,
  fillChannelShapesBatch,
  initBuildDischarge,
  recordFinishChannel,
  saturateDischargeFallback,
} from './scratch.ts';
import { Heap, nearestInCell, populateProvinceGroundAndMask } from './tree-ground.ts';
import {
  type Build,
  CELL_BRAIDED,
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_OUTLET,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  CHANNEL_MIN_CELLS,
  DOWN_DI,
  DOWN_DJ,
  DOWN_NONE,
  DOWN_OUTFLOW,
  downIndex,
  MIN_CELL_M,
  type NetworkCrossing,
  type ProvinceLatticeBounds,
  provinceLatticeBoundsInto,
  RIVER_Q,
  STREAM_Q,
} from './tree-types.ts';
import { accumulateDischargeWasm, solvePriorityFloodWasm } from './wasm/flood.ts';

const buildTreeBoundsScratch: ProvinceLatticeBounds = {
  originS: 0,
  originU: 0,
  nx: 1,
  ny: 1,
  cellM: MIN_CELL_M,
  spanS: MIN_CELL_M,
};

/** Grow the drainage tree for one province. Pure and deterministic. */
export function buildTree(
  ctx: RingContext,
  provinceId: number,
): {
  build: Build;
  crossings: NetworkCrossing[];
  cascadeCell: number;
  terminal: boolean;
} {
  return buildTreeImpl(ctx, provinceId, true, false);
}

/** Internal pooled-array variant for `generateWaterNetwork` (arrays must not escape). */
export function buildTreePooled(
  ctx: RingContext,
  provinceId: number,
): {
  build: Build;
  crossings: NetworkCrossing[];
  cascadeCell: number;
  terminal: boolean;
} {
  return buildTreeImpl(ctx, provinceId, true, true);
}

/** Pure-TypeScript reference path for `buildTree` (parity tests and `workerd` fallback). */
export function buildTreeTs(
  ctx: RingContext,
  provinceId: number,
): {
  build: Build;
  crossings: NetworkCrossing[];
  cascadeCell: number;
  terminal: boolean;
} {
  return buildTreeImpl(ctx, provinceId, false, false);
}

function buildTreeImpl(
  ctx: RingContext,
  provinceId: number,
  useWasm: boolean,
  pooled: boolean,
): {
  build: Build;
  crossings: NetworkCrossing[];
  cascadeCell: number;
  terminal: boolean;
} {
  const bounds = provinceLatticeBoundsInto(ctx, provinceId, buildTreeBoundsScratch);
  const node = provinceNode(ctx, provinceId);
  const g = ringWaterGraph(ctx);
  const Ls = unitS(ctx);
  const cellM = bounds.cellM;
  const half = ctx.halfWidthM;

  const originS = bounds.originS;
  const originU = bounds.originU;
  const nx = bounds.nx;
  const ny = bounds.ny;
  const n = nx * ny;

  const pooledArrays = pooled ? acquireBuildArrays(n) : null;
  const b: Build = {
    ctx,
    node,
    nx,
    ny,
    n,
    cellM,
    originS,
    originU,
    flags: new Uint8Array(n),
    down: new Uint8Array(n).fill(DOWN_NONE),
    ground: pooledArrays ? pooledArrays.ground : new Float64Array(n),
    level: pooledArrays ? pooledArrays.level : new Float64Array(n),
    q: pooledArrays ? pooledArrays.q : new Float64Array(n),
    qExt: pooledArrays ? pooledArrays.qExt : new Float64Array(n),
    qPerennial: pooledArrays ? pooledArrays.qPerennial : new Float64Array(n),
    outflowEphemeral: false,
    area: pooledArrays ? pooledArrays.area : new Int32Array(n),
    lakeRaw: pooledArrays ? pooledArrays.lakeRaw : new Int32Array(n).fill(-1),
    lakeOutlet: [],
    order: pooledArrays ? pooledArrays.order : new Int32Array(n),
    orderLength: 0,
    basins: [],
    minInflowM: Number.POSITIVE_INFINITY,
    closedLakes: new Set(),
  };

  populateProvinceGroundAndMask(b, g.netSeed, useWasm);

  // Crossings and their cells.
  const { inflows, outflow } = provinceCrossings(ctx, provinceId);
  const crossings: NetworkCrossing[] = [];
  for (const c of inflows) {
    crossings.push({ ...c, dir: 0, cell: nearestInCell(b, c.sM, c.uM) });
    if (c.heightM < b.minInflowM) b.minInflowM = c.heightM;
  }
  if (outflow)
    crossings.push({ ...outflow, dir: 1, cell: nearestInCell(b, outflow.sM, outflow.uM) });

  // Rim cascade cell: nearest the foot of the wall straight out from the site.
  let cascadeCell = -1;
  if (node.cascade !== 0) {
    cascadeCell = nearestInCell(b, node.x * Ls, node.cascadeSide * half);
  }

  // Priority flood from the outlets: the outflow crossing's cell, then the sea.
  const outCell = outflow ? (crossings[crossings.length - 1] as NetworkCrossing).cell : -1;
  const outHeightM = outflow ? outflow.heightM : 0;
  let terminal = false;
  const floodSummary =
    useWasm && (!outflow || outCell < 0 || Number.isFinite(outHeightM))
      ? solvePriorityFloodWasm(
          nx,
          ny,
          g.netSeed,
          provinceId,
          outCell,
          outHeightM,
          b.flags,
          b.down,
          b.ground,
          b.level,
          b.lakeRaw,
          b.order,
          b.lakeOutlet,
          b.basins,
        )
      : null;

  if (floodSummary !== null) {
    b.orderLength = floodSummary.orderLength;
    terminal = floodSummary.terminal;
  } else {
    const tie = new Uint32Array(n);
    for (let idx = 0; idx < n; idx++) tie[idx] = hash2(g.netSeed ^ 0x7469_6521, idx, provinceId);
    const heap = new Heap(n, tie);
    const visited = new Uint8Array(n);
    if (outflow && outCell >= 0) {
      // The outflow cell is land even if the coarse ground dips below the sea there.
      b.flags[outCell] = CELL_IN | CELL_OUTLET;
      b.level[outCell] = outflow.heightM;
      b.down[outCell] = DOWN_OUTFLOW;
      visited[outCell] = 1;
      heap.push(outflow.heightM, outCell);
    }
    let hasSea = false;
    for (let idx = 0; idx < n; idx++) {
      if (idx === outCell || ((b.flags[idx] as number) & CELL_SEA) === 0) continue;
      hasSea = true;
      b.level[idx] = SEA_LEVEL_M;
      b.flags[idx] = (b.flags[idx] as number) | CELL_OUTLET;
      visited[idx] = 1;
      heap.push(SEA_LEVEL_M, idx);
    }

    const flood = (): void => {
      while (heap.size > 0) {
        const p = heap.pop();
        b.order[b.orderLength++] = p;
        const pi = p % nx;
        const pj = Math.floor(p / nx);
        const lp = b.level[p] as number;
        for (let d = 0; d < 8; d++) {
          const i = pi + (DOWN_DI[d] as number);
          const j = pj + (DOWN_DJ[d] as number);
          if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
          const k = j * nx + i;
          if (visited[k] || ((b.flags[k] as number) & CELL_IN) === 0) continue;
          visited[k] = 1;
          b.down[k] = (d + 4) & 7; // points back at p
          const gk = b.ground[k] as number;
          if (gk < lp) {
            b.level[k] = lp;
            let lake = b.lakeRaw[p] as number;
            if (lake < 0) {
              lake = b.lakeOutlet.length;
              b.lakeOutlet.push(p);
            }
            b.lakeRaw[k] = lake;
          } else {
            b.level[k] = gk;
          }
          heap.push(b.level[k] as number, k);
        }
      }
    };
    flood();

    // Closed basins: whatever the flood did not reach drains to its own lowest cell.
    terminal = !hasSea && outCell < 0;
    for (;;) {
      let seed = -1;
      for (let idx = 0; idx < n; idx++) {
        if (visited[idx] || ((b.flags[idx] as number) & CELL_IN) === 0) continue;
        if (seed < 0 || (b.ground[idx] as number) < (b.ground[seed] as number)) seed = idx;
      }
      if (seed < 0) break;
      visited[seed] = 1;
      b.level[seed] = b.ground[seed] as number;
      b.flags[seed] = (b.flags[seed] as number) | CELL_OUTLET;
      const start = b.orderLength;
      heap.push(b.level[seed] as number, seed);
      flood();
      b.basins.push({ start, end: b.orderLength, seed });
    }
  }

  // Inflows are fixed sources: nothing downstream of one may stand above its crossing.
  let lakeCells: Map<number, number[]> | null = null;
  const getLakeCells = (): Map<number, number[]> => {
    if (lakeCells) return lakeCells;
    lakeCells = new Map<number, number[]>();
    for (let idx = 0; idx < n; idx++) {
      const l = b.lakeRaw[idx] as number;
      if (l < 0) continue;
      let list = lakeCells.get(l);
      if (!list) {
        list = [];
        lakeCells.set(l, list);
      }
      list.push(idx);
    }
    return lakeCells;
  };
  const cap = (start: number, h: number): void => {
    let c = start;
    let guard = n + 1;
    while (c >= 0 && guard-- > 0) {
      const l = b.lakeRaw[c] as number;
      if ((b.level[c] as number) > h) {
        if (l >= 0) for (const m of getLakeCells().get(l) ?? []) b.level[m] = h;
        else b.level[c] = h;
      }
      c = downIndex(b, c);
    }
  };
  for (const c of crossings) if (c.dir === 0 && c.cell >= 0) cap(c.cell, c.heightM);

  // Discharge: runoff from every cell plus the sources, summed downstream via dense b.order.
  const runoff = (node.rainMm * 0.001 * cellM * cellM * RUNOFF_FRACTION) / SECONDS_PER_YEAR;
  initBuildDischarge(
    b.orderLength,
    b.order,
    node.rainMm < DRY_RAIN_MM,
    runoff,
    b.q,
    b.qPerennial,
    b.area,
  );
  for (const c of crossings) {
    if (c.dir === 0 && c.cell >= 0) {
      b.q[c.cell] = (b.q[c.cell] as number) + c.dischargeM3s;
      b.qExt[c.cell] = (b.qExt[c.cell] as number) + c.dischargeM3s;
      b.qPerennial[c.cell] =
        (b.qPerennial[c.cell] as number) + outflowPerennialDischarge(ctx, c.from);
    }
  }
  if (cascadeCell >= 0 && node.cascadeQ > 0) {
    b.q[cascadeCell] = (b.q[cascadeCell] as number) + node.cascadeQ;
    b.qExt[cascadeCell] = (b.qExt[cascadeCell] as number) + node.cascadeQ;
    b.qPerennial[cascadeCell] = (b.qPerennial[cascadeCell] as number) + node.cascadeQ;
  }
  if (
    !(
      useWasm &&
      accumulateDischargeWasm(
        b.orderLength,
        nx,
        n,
        b.order,
        b.down,
        b.q,
        b.qExt,
        b.qPerennial,
        b.area,
        MAX_DISCHARGE_M3S,
      )
    )
  ) {
    for (let k = b.orderLength - 1; k >= 0; k--) {
      const c = b.order[k] as number;
      const d = downIndex(b, c);
      if (d < 0) continue;
      b.q[d] = (b.q[d] as number) + (b.q[c] as number);
      b.qExt[d] = (b.qExt[d] as number) + (b.qExt[c] as number);
      b.qPerennial[d] = (b.qPerennial[d] as number) + (b.qPerennial[c] as number);
      b.area[d] = (b.area[d] as number) + (b.area[c] as number);
    }
    saturateDischargeFallback(n, MAX_DISCHARGE_M3S, b.q, b.qExt, b.qPerennial);
  }
  // The river leaves with the discharge and ephemeral state the ring-scale crossing promises
  // downstream, so both provinces size and classify the channel at the border alike.
  if (outflow && outCell >= 0) {
    const raw = b.q[outCell] as number;
    b.q[outCell] = outflow.dischargeM3s;
    b.qExt[outCell] = raw > 0 ? (b.qExt[outCell] as number) * (outflow.dischargeM3s / raw) : 0;
    b.qPerennial[outCell] = outflowPerennialDischarge(ctx, provinceId);
    (b as { outflowEphemeral: boolean }).outflowEphemeral = outflow.ephemeral;
  }

  terminalLakes(b);
  return { build: b, crossings, cascadeCell, terminal };
}

/** Classify channels, fill the shape arrays and lakes; returns the finished arrays. */
export function finishTree(
  b: Build,
  skipOutlines = false,
): {
  widthM: Float32Array;
  depthM: Float32Array;
  speedMps: Float32Array;
  lakeIndex: Uint16Array;
  lakes: Lake[];
} {
  const lakeResult = finishLakes(b, skipOutlines);
  const widthM = new Float32Array(b.n);
  const depthM = new Float32Array(b.n);
  const speedMps = new Float32Array(b.n);
  const wet = b.node.rainMm >= WET_RAIN_MM;
  let chanCount = 0;
  const orderLen = b.orderLength;
  const orderArr = b.order;
  for (let k = 0; k < orderLen; k++) {
    const idx = orderArr[k] as number;
    const f = b.flags[idx] as number;
    if ((f & (CELL_SEA | CELL_LAKE)) !== 0) {
      const d = (b.level[idx] as number) - (b.ground[idx] as number);
      depthM[idx] = Math.max(d, 0);
      continue;
    }
    const q = b.q[idx] as number;
    // The outflow cell always carries the channel that crosses the border.
    const isOutflow = b.down[idx] === DOWN_OUTFLOW;
    if (!isOutflow) {
      if (q < STREAM_Q) continue;
      if ((b.area[idx] as number) < CHANNEL_MIN_CELLS && (b.qExt[idx] as number) < STREAM_Q)
        continue;
    }
    let nf = f | (q >= RIVER_Q ? CELL_RIVER : CELL_STREAM);
    if (isOutflow ? b.outflowEphemeral : (b.qPerennial[idx] as number) < 0.5 * q) {
      nf |= CELL_EPHEMERAL;
    }
    if (q > 0) {
      chanCount = recordFinishChannel(chanCount, idx, q);
    }
    if (wet && q >= 50) {
      const d = downIndex(b, idx);
      if (d >= 0) {
        const code = b.down[idx] as number;
        const run = code & 1 ? b.cellM * Math.SQRT2 : b.cellM;
        const slope = ((b.level[idx] as number) - (b.level[d] as number)) / run;
        if (slope < 0.0015) nf |= CELL_BRAIDED;
      }
    }
    b.flags[idx] = nf;
  }
  fillChannelShapesBatch(chanCount, widthM, depthM, speedMps);
  return { widthM, depthM, speedMps, ...lakeResult };
}
