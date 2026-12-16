// Nested `SubLattice` construction: ground/crossing setup, flood delegation, lakes, and channels.
import { floorMod } from '@arcward/core';
import { hash2, toUnit } from '@arcward/rng';
import { type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import {
  LAKE_CLOSED,
  LAKE_EPHEMERAL,
  LAKE_MIN_CELLS,
  LAKE_MIN_DEPTH_M,
  LAKE_SALTY,
  type Lake,
  MAX_LAKE_SHARE,
} from '../network/lakes.ts';
import {
  RUNOFF_FRACTION,
  ringWaterGraph,
  SECONDS_PER_YEAR,
  saturateDischarge,
} from '../network/province.ts';
import {
  CELL_BRAIDED,
  CELL_EPHEMERAL,
  CELL_IN,
  CELL_LAKE,
  CELL_OUTLET,
  CELL_RIVER,
  CELL_SEA,
  CELL_STREAM,
  CHANNEL_MIN_CELLS,
  channelShape,
  DOWN_NONE,
  DOWN_OUTFLOW,
  downIndex,
  RIVER_Q,
  STREAM_Q,
} from '../network/tree.ts';
import { fillWaterBaseGridWasm } from '../wasm/runtime.ts';
import {
  cellCrossings,
  keepLargestComponent,
  nearestInSubCell,
  sampleSubGround,
  subRouteNoise,
} from './sublattice-crossings.ts';
import { floodAndAccumulateSubLattice } from './sublattice-flood.ts';
import {
  hashPath,
  hasValidFineCtx,
  type LatticeGrid,
  MAX_FINE_CELL_M,
  ROUTE_NOISE_CELLS,
  type SubCrossing,
  type SubLattice,
  subDivForCellM,
  subOctavesForCell,
} from './sublattice-types.ts';
import { applySubNoiseAndSeaWasm } from './wasm/index.ts';

let scrColSw = new Float64Array(64);
let scrColGi = new Int32Array(64);

/**
 * Grow one nested `SubLattice` refining `cellIdx` inside `parent`.
 * Pure and deterministic: the same `(ctx, parent, cellIdx)` yields byte-identical arrays.
 */
export function buildSubLattice(
  ctx: RingContext,
  parent: LatticeGrid,
  cellIdx: number,
): SubLattice {
  return buildSubLatticeImpl(ctx, parent, cellIdx, true);
}

/** Pure-TypeScript reference path for `buildSubLattice` (parity tests and `workerd` fallback). */
export function buildSubLatticeTs(
  ctx: RingContext,
  parent: LatticeGrid,
  cellIdx: number,
): SubLattice {
  return buildSubLatticeImpl(ctx, parent, cellIdx, false);
}

function buildSubLatticeImpl(
  ctx: RingContext,
  parent: LatticeGrid,
  cellIdx: number,
  useWasm: boolean,
): SubLattice {
  if (
    !hasValidFineCtx(ctx) ||
    !parent ||
    typeof parent !== 'object' ||
    !Number.isInteger(parent.nx) ||
    parent.nx <= 0 ||
    !Number.isInteger(parent.ny) ||
    parent.ny <= 0
  ) {
    throw new RangeError('buildSubLattice: invalid ctx or parent');
  }
  const parentN = parent.nx * parent.ny;
  if (!Number.isInteger(cellIdx) || cellIdx < 0 || cellIdx >= parentN) {
    throw new RangeError(`buildSubLattice: cellIdx ${cellIdx} out of range [0, ${parentN})`);
  }
  const subDiv = subDivForCellM(parent.cellM);
  if (subDiv <= 1) {
    throw new RangeError(
      `cellM ${parent.cellM} is already <= MAX_FINE_CELL_M (${MAX_FINE_CELL_M})`,
    );
  }
  const ci = cellIdx % parent.nx;
  const cj = Math.floor(cellIdx / parent.nx);
  const cellM = parent.cellM / subDiv;
  const originS = parent.originS + ci * parent.cellM;
  const originU = parent.originU + cj * parent.cellM;
  const nx = subDiv;
  const ny = subDiv;
  const n = nx * ny;
  const depth = parent.depth + 1;
  const pathKey = parent.pathKey ? `${parent.pathKey}/${cellIdx}` : `${cellIdx}`;
  const half = ctx.halfWidthM;
  const netSeed = ringWaterGraph(ctx).netSeed;
  const subSeed = hashPath(netSeed, parent.provinceId, depth, cellIdx);

  const flags = new Uint8Array(n);
  const down = new Uint8Array(n).fill(DOWN_NONE);
  const ground = new Float64Array(n);
  const level = new Float64Array(n);
  const q = new Float64Array(n);
  const qExt = new Float64Array(n);
  const qPerennial = new Float64Array(n);
  const area = new Int32Array(n);
  const lakeRaw = new Int32Array(n).fill(-1);
  const lakeOutlet: number[] = [];
  const closedLakes = new Set<number>();
  const parentLakeIds = new Set<number>();
  const order = new Int32Array(n);
  const level32 = new Float32Array(n);

  // 1. Sub-cell membership and ground height.
  const octaves = subOctavesForCell(cellM);
  const parentFlag = parent.flags[cellIdx] as number;
  const parentIsLake = (parentFlag & CELL_LAKE) !== 0;
  const parentLakeH = parentIsLake ? (parent.levelM[cellIdx] as number) : Number.NEGATIVE_INFINITY;
  let inCount = 0;
  let seaCount = 0;
  for (let j = 0; j < ny; j++) {
    const u0 = originU + j * cellM;
    if (u0 + cellM <= -half || u0 >= half) continue;
    const rowOff = j * nx;
    for (let i = 0; i < nx; i++) {
      flags[rowOff + i] = CELL_IN;
      inCount++;
    }
  }

  const tie = new Uint32Array(n);
  let noiseAndTieReady = false;
  const wasmOk =
    inCount > 0 &&
    useWasm &&
    fillWaterBaseGridWasm(ctx, originS, originU, cellM, nx, ny, octaves, flags, ground);
  if (wasmOk) {
    const c = ctx.spec.circumferenceM;
    const routePeriod = Math.max(1, Math.round(c / (ROUTE_NOISE_CELLS * cellM)));
    const routeStep = c / routePeriod;
    const routeAmp = Math.min(300, 0.003 * cellM);
    const routeSeed = netSeed ^ 0x5a5a;
    if (scrColSw.length < nx) {
      scrColSw = new Float64Array(nx);
      scrColGi = new Int32Array(nx);
    }
    const colSw = scrColSw.subarray(0, nx);
    const colGi = scrColGi.subarray(0, nx);
    for (let i = 0; i < nx; i++) {
      const sw = floorMod(originS + (i + 0.5) * cellM, c);
      colSw[i] = sw;
      colGi[i] = Math.floor(sw / 512) | 0;
    }
    const wasmSea = applySubNoiseAndSeaWasm({
      nx,
      ny,
      netSeed,
      subSeed,
      parentCell: cellIdx,
      halfWidthM: half,
      cellM,
      routeStep,
      routeAmp,
      routePeriod,
      seaLevelM: SEA_LEVEL_M,
      originU,
      colSw,
      colGi,
      flags,
      ground,
      tie,
    });
    if (wasmSea >= 0) {
      seaCount += wasmSea;
      noiseAndTieReady = true;
    } else {
      for (let j = 0; j < ny; j++) {
        const u0 = originU + j * cellM;
        if (u0 + cellM <= -half || u0 >= half) continue;
        const uC = u0 + 0.5 * cellM;
        const uSample = uC < -half ? -half : Math.min(uC, half);
        const gj = Math.floor(uSample / 512) | 0;
        const rowOff = j * nx;
        for (let i = 0; i < nx; i++) {
          const idx = rowOff + i;
          const h =
            (ground[idx] as number) +
            (toUnit(hash2(netSeed, colGi[i] as number, gj)) - 0.5) * 0.5 +
            subRouteNoise(ctx, colSw[i] as number, uSample, cellM, routeSeed);
          ground[idx] = h;
          if (h <= SEA_LEVEL_M) {
            flags[idx] = CELL_IN | CELL_SEA;
            seaCount++;
          }
        }
      }
    }
  } else {
    for (let j = 0; j < ny; j++) {
      const u0 = originU + j * cellM;
      if (u0 + cellM <= -half || u0 >= half) continue;
      const uC = u0 + 0.5 * cellM;
      const uSample = uC < -half ? -half : Math.min(uC, half);
      const rowOff = j * nx;
      for (let i = 0; i < nx; i++) {
        const idx = rowOff + i;
        const sC = originS + (i + 0.5) * cellM;
        const h = sampleSubGround(ctx, sC, uSample, octaves, cellM, netSeed);
        ground[idx] = h;
        if (h <= SEA_LEVEL_M) {
          flags[idx] = CELL_IN | CELL_SEA;
          seaCount++;
        }
      }
    }
  }

  // 2. Fixed crossings from parent cell boundaries (plus inherited province crossings).
  const { inflows: rawIn, outflow: rawOut } = cellCrossings(ctx, parent, cellIdx);

  // Fast path: every in-cell is open sea and there are no crossings, so skip flood/lakes/channels.
  if (!parentIsLake && seaCount === inCount && rawIn.length === 0 && !rawOut) {
    const level32 = new Float32Array(n);
    const discharge32 = new Float32Array(n);
    const perennial32 = new Float32Array(n);
    const depthM = new Float32Array(n);
    const runoff = (parent.rainMm * 0.001 * cellM * cellM * RUNOFF_FRACTION) / SECONDS_PER_YEAR;
    const satRunoff = runoff > 0 ? Math.fround(saturateDischarge(runoff)) : 0;
    const perRunoff = parent.dry ? 0 : satRunoff;
    for (let idx = 0; idx < n; idx++) {
      if (((flags[idx] as number) & CELL_IN) === 0) continue;
      flags[idx] = (flags[idx] as number) | CELL_OUTLET;
      level32[idx] = SEA_LEVEL_M;
      discharge32[idx] = satRunoff;
      perennial32[idx] = perRunoff;
      depthM[idx] = Math.max(SEA_LEVEL_M - (ground[idx] as number), 0);
    }
    return {
      provinceId: parent.provinceId,
      depth,
      pathKey,
      parentCell: cellIdx,
      parentCellM: parent.cellM,
      subDiv,
      terminal: inCount === 0,
      originS,
      originU,
      cellM,
      nx,
      ny,
      rainMm: parent.rainMm,
      dry: parent.dry,
      flags,
      down,
      groundM: new Float32Array(ground),
      levelM: level32,
      dischargeM3s: discharge32,
      perennialM3s: perennial32,
      widthM: new Float32Array(n),
      depthM,
      speedMps: new Float32Array(n),
      lakeIndex: new Uint16Array(n).fill(0xffff),
      lakes: [],
      crossings: [],
    };
  }

  const crossings: SubCrossing[] = [];
  let minInflowM = Number.POSITIVE_INFINITY;
  for (const x of rawIn) {
    const cell = nearestInSubCell(ctx, originS, originU, cellM, nx, ny, flags, x.sM, x.uM);
    crossings.push({ ...x, cell });
    if (x.heightM < minInflowM) minInflowM = x.heightM;
  }
  let outCrossing: SubCrossing | null = null;
  if (rawOut) {
    const cell = nearestInSubCell(
      ctx,
      originS,
      originU,
      cellM,
      nx,
      ny,
      flags,
      rawOut.sM,
      rawOut.uM,
    );
    outCrossing = { ...rawOut, cell };
    crossings.push(outCrossing);
  }

  const terminal = floodAndAccumulateSubLattice({
    parent,
    useWasm,
    cellIdx,
    nx,
    ny,
    n,
    cellM,
    subSeed,
    parentIsLake,
    parentLakeH,
    noiseAndTieReady,
    minInflowM,
    crossings,
    outCrossing,
    flags,
    down,
    ground,
    level,
    level32,
    q,
    qExt,
    qPerennial,
    area,
    lakeRaw,
    lakeOutlet,
    closedLakes,
    parentLakeIds,
    order,
    tie,
  });

  // 7. Finish lakes (parent-lake surfaces, closed lakes, and qualifying local depressions).
  const lakeIndex = new Uint16Array(n).fill(0xffff);
  const lakes: Lake[] = [];
  const groups: number[][] = [];
  for (let idx = 0; idx < n; idx++) {
    const l = lakeRaw[idx] as number;
    if (l < 0 || ((flags[idx] as number) & CELL_IN) === 0) continue;
    let g = groups[l];
    if (!g) {
      g = [];
      groups[l] = g;
    }
    g.push(idx);
  }
  const openCands: {
    raw: number;
    wet: number[];
    maxDepth: number;
    levelM: number;
    volume: number;
  }[] = [];
  const pushLake = (
    cells: number[],
    levelM: number,
    maxDepthM: number,
    outletCell: number,
    lakeFlags: number,
  ): void => {
    const li = lakes.length;
    for (const c of cells) {
      lakeIndex[c] = li;
      flags[c] = (flags[c] as number) | CELL_LAKE;
    }
    lakes.push({
      levelM: Math.fround(levelM),
      areaM2: cells.length * cellM * cellM,
      maxDepthM: Math.fround(Math.max(maxDepthM, 1)),
      outletCell,
      cellCount: cells.length,
      flags: lakeFlags,
      polygon: new Float32Array(0),
    });
  };
  const parentLakeIdx = parentIsLake ? (parent.lakeIndex[cellIdx] as number) : 0xffff;
  const parentLake = parentLakeIdx !== 0xffff ? parent.lakes[parentLakeIdx] : undefined;
  const parentLakeFlags = parentLake ? parentLake.flags : parent.dry ? LAKE_EPHEMERAL : 0;
  for (let raw = 0; raw < groups.length; raw++) {
    const cells = groups[raw];
    if (!cells || cells.length === 0) continue;
    if (parentLakeIds.has(raw)) {
      let maxD = 0;
      for (const c of cells) {
        const d = (level[c] as number) - (ground[c] as number);
        if (d > maxD) maxD = d;
      }
      pushLake(cells, parentLakeH, maxD, -1, parentLakeFlags);
      continue;
    }
    const closed = closedLakes.has(raw);
    const wet: number[] = [];
    for (const c of cells) {
      if ((level[c] as number) > (ground[c] as number) || closed) wet.push(c);
    }
    if (wet.length === 0) continue;
    keepLargestComponent(nx, ny, wet);
    let maxDepth = 0;
    let volume = 0;
    let lv = Number.NEGATIVE_INFINITY;
    for (const c of wet) {
      const d = (level[c] as number) - (ground[c] as number);
      if (d > 0) volume += d;
      if (d > maxDepth) maxDepth = d;
      if ((level[c] as number) > lv) lv = level[c] as number;
    }
    if (closed) {
      const lFlags = LAKE_CLOSED | (parent.dry ? LAKE_SALTY : 0);
      pushLake(wet, lv, maxDepth, -1, lFlags);
    } else if (
      wet.length >= LAKE_MIN_CELLS &&
      maxDepth >= LAKE_MIN_DEPTH_M &&
      wet.length <= inCount * MAX_LAKE_SHARE
    ) {
      openCands.push({ raw, wet, maxDepth, levelM: lv, volume });
    }
  }
  openCands.sort((a, b) => b.volume - a.volume || a.raw - b.raw);
  for (let i = 0; i < Math.min(2, openCands.length); i++) {
    const cand = openCands[i];
    if (!cand) continue;
    pushLake(
      cand.wet,
      cand.levelM,
      cand.maxDepth,
      lakeOutlet[cand.raw] ?? -1,
      parent.dry ? LAKE_EPHEMERAL : 0,
    );
  }

  // 8. Classify channels and compute hydraulic geometry (width, depth, speed).
  const downRef = { nx, ny, down };
  const widthM = new Float32Array(n);
  const depthM = new Float32Array(n);
  const speedMps = new Float32Array(n);
  for (let idx = 0; idx < n; idx++) {
    const f = flags[idx] as number;
    if ((f & CELL_IN) === 0) continue;
    if ((f & (CELL_SEA | CELL_LAKE)) !== 0) {
      const d = (level[idx] as number) - (ground[idx] as number);
      depthM[idx] = Math.max(d, 0);
      continue;
    }
    const qv = q[idx] as number;
    const isOutflow = down[idx] === DOWN_OUTFLOW;
    const forceChannel = isOutflow && Boolean(outCrossing?.provinceBorder);
    if (!forceChannel) {
      if (qv < STREAM_Q) continue;
      if (
        !isOutflow &&
        (area[idx] as number) < CHANNEL_MIN_CELLS &&
        (qExt[idx] as number) < STREAM_Q
      )
        continue;
    }
    let nf = f | (qv >= RIVER_Q ? CELL_RIVER : CELL_STREAM);
    if (isOutflow && outCrossing ? outCrossing.ephemeral : (qPerennial[idx] as number) < 0.5 * qv) {
      nf |= CELL_EPHEMERAL;
    }
    const shape = channelShape(qv);
    widthM[idx] = shape.widthM;
    depthM[idx] = shape.depthM;
    speedMps[idx] = shape.speedMps;
    if (!parent.dry && qv >= 50) {
      const d = downIndex(downRef, idx);
      if (d >= 0) {
        const code = down[idx] as number;
        const run = code & 1 ? cellM * Math.SQRT2 : cellM;
        const slope = ((level[idx] as number) - (level[d] as number)) / run;
        if (slope < 0.0015) nf |= CELL_BRAIDED;
      }
    }
    flags[idx] = nf;
  }

  return {
    provinceId: parent.provinceId,
    depth,
    pathKey,
    parentCell: cellIdx,
    parentCellM: parent.cellM,
    subDiv,
    terminal,
    originS,
    originU,
    cellM,
    nx,
    ny,
    rainMm: parent.rainMm,
    dry: parent.dry,
    flags,
    down,
    groundM: new Float32Array(ground),
    levelM: level32,
    dischargeM3s: new Float32Array(q),
    perennialM3s: new Float32Array(qPerennial),
    widthM,
    depthM,
    speedMps,
    lakeIndex,
    lakes,
    crossings,
  };
}
