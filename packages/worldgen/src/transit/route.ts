// Seam-safe shortest-path A* router across the ring transit lattice (`findTransitRoute`).
// Uses shortest cylindrical signed arc (`deltaPosS`) + condition-aware edge weights and compressed
// 8–22 s ride timing independent of ring circumference.
import { deltaPosS } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import {
  getTransitLayout,
  materializeStation,
  parseStationId,
  stationAnchorSU,
  type TransitLatticeLayout,
  transitSegmentState,
} from './lattice.ts';
import { resolveTransitOptionBBandPairs } from './option-b.ts';
import type {
  TransitHop,
  TransitRoute,
  TransitRouteOptions,
  TransitSegmentState,
} from './types.ts';
import { fillAnchorArraysWasm, solveTransitRouteWasm, transitStateFromCode } from './wasm/index.ts';

const MIN_RIDE_S = 8;
const RIDE_SPAN_S = 14; // 8..22 s across all ring scales

interface AnchorArrays {
  readonly anchorS: Float64Array;
  readonly anchorU: Float64Array;
}

const anchorCache = new WeakMap<TransitLatticeLayout, AnchorArrays>();

function getAnchorArrays(ctx: RingContext, layout: TransitLatticeLayout): AnchorArrays {
  const hit = anchorCache.get(layout);
  if (hit) return hit;

  const cols = layout.cellsS;
  const rows = layout.rowCount;
  const total = cols * rows;
  const anchorS = new Float64Array(total);
  const anchorU = new Float64Array(total);
  const useWasmAnchors = resolveTransitOptionBBandPairs(ctx.spec) === 0;
  if (!useWasmAnchors || !fillAnchorArraysWasm(ctx, layout, anchorS, anchorU)) {
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const a = stationAnchorSU(ctx, layout, c, r);
        const idx = c * rows + r;
        anchorS[idx] = a.absS;
        anchorU[idx] = a.u;
      }
    }
  }
  const arrays: AnchorArrays = { anchorS, anchorU };
  anchorCache.set(layout, arrays);
  return arrays;
}

// Pre-allocated flat typed scratch for allocation-free A* across up to 8192 nodes.
let scratchCap = 0;
let scratchStamp = 0;
let seenStamp = new Int32Array(0);
let closedStamp = new Int32Array(0);
let gScore = new Float64Array(0);
let parentNode = new Int32Array(0);
let parentLine = new Int32Array(0);
let heapCap = 0;
let heapNode = new Int32Array(0);
let heapF = new Float64Array(0);
let heapSize = 0;

function ensureScratch(totalNodes: number): void {
  if (totalNodes > scratchCap) {
    let next = Math.max(256, scratchCap);
    while (next < totalNodes) next *= 2;
    scratchCap = next;
    seenStamp = new Int32Array(next);
    closedStamp = new Int32Array(next);
    gScore = new Float64Array(next);
    parentNode = new Int32Array(next);
    parentLine = new Int32Array(next);
    scratchStamp = 0;
  }
  if (heapCap < scratchCap) {
    heapCap = scratchCap;
    heapNode = new Int32Array(heapCap);
    heapF = new Float64Array(heapCap);
  }
  scratchStamp++;
  if (scratchStamp >= 0x7fff_0000) {
    seenStamp.fill(0);
    closedStamp.fill(0);
    scratchStamp = 1;
  }
  heapSize = 0;
}

function heapPush(node: number, f: number): void {
  if (heapSize >= heapCap) {
    const nextCap = Math.max(256, heapCap * 2);
    const nextNode = new Int32Array(nextCap);
    const nextF = new Float64Array(nextCap);
    nextNode.set(heapNode);
    nextF.set(heapF);
    heapNode = nextNode;
    heapF = nextF;
    heapCap = nextCap;
  }
  let idx = heapSize++;
  while (idx > 0) {
    const parent = (idx - 1) >> 1;
    const pf = heapF[parent] as number;
    if (f >= pf) break;
    heapNode[idx] = heapNode[parent] as number;
    heapF[idx] = pf;
    idx = parent;
  }
  heapNode[idx] = node;
  heapF[idx] = f;
}

function heapPop(): number {
  const top = heapNode[0] as number;
  const n = --heapSize;
  if (n > 0) {
    const lastNode = heapNode[n] as number;
    const lastF = heapF[n] as number;
    let idx = 0;
    const half = n >> 1;
    while (idx < half) {
      let child = (idx << 1) + 1;
      let childF = heapF[child] as number;
      const right = child + 1;
      if (right < n && (heapF[right] as number) < childF) {
        child = right;
        childF = heapF[right] as number;
      }
      if (lastF <= childF) break;
      heapNode[idx] = heapNode[child] as number;
      heapF[idx] = childF;
      idx = child;
    }
    heapNode[idx] = lastNode;
    heapF[idx] = lastF;
  }
  return top;
}

function safeHypot(a: number, b: number): number {
  const sq = a * a + b * b;
  if (Number.isFinite(sq)) return dsqrt(sq);
  const adA = a < 0 ? -a : a;
  const adB = b < 0 ? -b : b;
  const m = Math.max(adA, adB);
  if (!Number.isFinite(m)) return Number.POSITIVE_INFINITY;
  if (m === 0) return 0;
  const rA = a / m;
  const rB = b / m;
  return m * dsqrt(rA * rA + rB * rB);
}

function shortestAbsDeltaS(aS: number, bS: number, circumferenceM: number): number {
  let d = bS - aS;
  const half = circumferenceM * 0.5;
  if (d > half) d -= circumferenceM;
  else if (d < -half) d += circumferenceM;
  return d;
}

function compressedDurationS(totalDistM: number, circumferenceM: number, widthM: number): number {
  const safeDist = Number.isFinite(totalDistM) && totalDistM > 0 ? totalDistM : 0;
  const safeCirc = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 0;
  const safeW = Number.isFinite(widthM) && widthM > 0 ? widthM : 0;
  const maxSpan = safeCirc * 0.5 + safeW;
  const frac = Number.isFinite(maxSpan) && maxSpan > 0 ? clamp(safeDist / maxSpan, 0, 1) : 0;
  return MIN_RIDE_S + RIDE_SPAN_S * dsqrt(frac);
}

function buildTransitRoute(
  ctx: RingContext,
  layout: TransitLatticeLayout,
  nodes: ArrayLike<number>,
  lines: ArrayLike<number>,
  stateCodes: Uint8Array | null,
  stationCount: number,
): TransitRoute {
  const rows = layout.rowCount;
  const circ = ctx.spec.circumferenceM;
  const stations = new Array(stationCount);
  const stationIds = new Array<string>(stationCount);
  for (let i = 0; i < stationCount; i++) {
    const nIdx = nodes[i] as number;
    const col = Math.floor(nIdx / rows);
    const rowIdx = nIdx - col * rows;
    const st = materializeStation(ctx, layout, col, rowIdx);
    stations[i] = st;
    stationIds[i] = st.id;
  }

  const hopCount = stationCount - 1;
  const rawDists = new Float64Array(hopCount);
  const hopStates: TransitSegmentState[] = new Array(hopCount);
  const hopLines = new Int32Array(hopCount);
  let totalDistM = 0;
  let brokenHops = 0;

  for (let i = 0; i < hopCount; i++) {
    const stA = stations[i];
    const stB = stations[i + 1];
    const ds = deltaPosS(stA.vaultPos, stB.vaultPos, circ);
    const du = stB.vaultPos.u - stA.vaultPos.u;
    const dist = safeHypot(ds, du);
    rawDists[i] = dist;
    totalDistM += dist;

    let state: TransitSegmentState;
    if (stateCodes !== null) {
      state = transitStateFromCode(stateCodes[i] as number);
    } else {
      const idxA = nodes[i] as number;
      const idxB = nodes[i + 1] as number;
      const colA = Math.floor(idxA / rows);
      const colB = Math.floor(idxB / rows);
      state = transitSegmentState(layout, colA, idxA - colA * rows, colB, idxB - colB * rows);
    }
    hopStates[i] = state;
    if (state === 'broken') brokenHops++;
    hopLines[i] = lines[i] as number;
  }

  const compressedRideS = compressedDurationS(totalDistM, circ, ctx.spec.widthM);
  const hops: TransitHop[] = new Array(hopCount);
  const safeTotal = totalDistM > 0 ? totalDistM : 1;
  for (let i = 0; i < hopCount; i++) {
    const dist = rawDists[i] as number;
    hops[i] = {
      fromId: stationIds[i] as string,
      toId: stationIds[i + 1] as string,
      lineId: hopLines[i] as number,
      state: hopStates[i] as TransitSegmentState,
      distanceM: dist,
      durationS: totalDistM > 0 ? (dist / safeTotal) * compressedRideS : compressedRideS / hopCount,
    };
  }

  return {
    fromId: stationIds[0] as string,
    toId: stationIds[stationCount - 1] as string,
    hops,
    stationIds,
    distanceM: totalDistM,
    compressedRideS,
    brokenHops,
  };
}

/**
 * Finds the shortest seam-safe route across the ring transit lattice from `fromId` to `toId`.
 * Prefers intact segments over degraded/broken ones; when `opts.allowBroken === false`,
 * broken segments are forbidden and unreachable targets return `null`.
 */
export function findTransitRoute(
  ctx: RingContext,
  fromId: string,
  toId: string,
  opts?: TransitRouteOptions,
): TransitRoute | null {
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0
  ) {
    return null;
  }
  const layout = getTransitLayout(ctx);
  const start = parseStationId(layout, fromId);
  const goal = parseStationId(layout, toId);
  if (!start || !goal) return null;

  if (start.col === goal.col && start.rowIdx === goal.rowIdx) {
    const st = materializeStation(ctx, layout, start.col, start.rowIdx);
    return {
      fromId: st.id,
      toId: st.id,
      hops: [],
      stationIds: [st.id],
      distanceM: 0,
      compressedRideS: 0,
      brokenHops: 0,
    };
  }

  const allowBroken = opts?.allowBroken ?? true;
  const cols = layout.cellsS;
  const rows = layout.rowCount;
  const startIdx = start.col * rows + start.rowIdx;
  const goalIdx = goal.col * rows + goal.rowIdx;

  if (resolveTransitOptionBBandPairs(ctx.spec) === 0) {
    const wasmRes = solveTransitRouteWasm(ctx, layout, startIdx, goalIdx, allowBroken);
    if (wasmRes.status === 'unreachable') return null;
    if (wasmRes.status === 'found') {
      return buildTransitRoute(
        ctx,
        layout,
        wasmRes.nodes,
        wasmRes.lines,
        wasmRes.states,
        wasmRes.nodeCount,
      );
    }
  }

  const totalNodes = cols * rows;
  const circ = ctx.spec.circumferenceM;
  const rawBrokenPenalty = circ * 64 + 1e9;
  const brokenPenalty = Number.isFinite(rawBrokenPenalty)
    ? Math.min(1e300, rawBrokenPenalty)
    : 1e300;

  ensureScratch(totalNodes);
  const stamp = scratchStamp;
  const { anchorS, anchorU } = getAnchorArrays(ctx, layout);

  const goalS = anchorS[goalIdx] as number;
  const goalU = anchorU[goalIdx] as number;

  seenStamp[startIdx] = stamp;
  gScore[startIdx] = 0;
  parentNode[startIdx] = -1;
  parentLine[startIdx] = -1;

  const initDs = shortestAbsDeltaS(anchorS[startIdx] as number, goalS, circ);
  const initDu = goalU - (anchorU[startIdx] as number);
  heapPush(startIdx, safeHypot(initDs, initDu));

  const tryRelax = (
    curIdx: number,
    curCol: number,
    curRow: number,
    curS: number,
    curU: number,
    curG: number,
    nCol: number,
    nRow: number,
    lineId: number,
  ): void => {
    const nIdx = nCol * rows + nRow;
    if (closedStamp[nIdx] === stamp) return;

    const state: TransitSegmentState = transitSegmentState(layout, curCol, curRow, nCol, nRow);
    if (state === 'broken' && !allowBroken) return;

    const nS = anchorS[nIdx] as number;
    const nU = anchorU[nIdx] as number;
    const segDs = shortestAbsDeltaS(curS, nS, circ);
    const segDu = nU - curU;
    const segDist = safeHypot(segDs, segDu);
    const weight =
      state === 'broken'
        ? brokenPenalty + segDist
        : state === 'degraded'
          ? segDist * 1.25
          : segDist;
    const nextG = curG + weight;

    if (seenStamp[nIdx] !== stamp || nextG < (gScore[nIdx] as number)) {
      seenStamp[nIdx] = stamp;
      gScore[nIdx] = nextG;
      parentNode[nIdx] = curIdx;
      parentLine[nIdx] = lineId;

      const ds = shortestAbsDeltaS(nS, goalS, circ);
      const du = goalU - nU;
      heapPush(nIdx, nextG + safeHypot(ds, du));
    }
  };

  let found = false;
  while (heapSize > 0) {
    const cur = heapPop();
    if (closedStamp[cur] === stamp) continue;
    closedStamp[cur] = stamp;
    if (cur === goalIdx) {
      found = true;
      break;
    }

    const curCol = Math.floor(cur / rows);
    const curRow = cur - curCol * rows;
    const curS = anchorS[cur] as number;
    const curU = anchorU[cur] as number;
    const curG = gScore[cur] as number;
    const trunkLine = layout.rowLineId[curRow] ?? 0;

    // 1. Trunk neighbors forward (+s) and backward (-s), wrapping across cellS = 0.
    const nextCol = curCol + 1 >= cols ? 0 : curCol + 1;
    const prevCol = curCol === 0 ? cols - 1 : curCol - 1;
    tryRelax(cur, curCol, curRow, curS, curU, curG, nextCol, curRow, trunkLine);
    if (prevCol !== nextCol) {
      tryRelax(cur, curCol, curRow, curS, curU, curG, prevCol, curRow, trunkLine);
    }

    // 2. Cross-ring feeder connections on aligned columns.
    if (curCol % layout.crossStride === 0) {
      const crossLine = layout.crossLineBase + Math.floor(curCol / layout.crossStride);
      if (curRow + 1 < rows) {
        tryRelax(cur, curCol, curRow, curS, curU, curG, curCol, curRow + 1, crossLine);
      }
      if (curRow - 1 >= 0) {
        tryRelax(cur, curCol, curRow, curS, curU, curG, curCol, curRow - 1, crossLine);
      }
    }
  }

  if (!found) return null;

  const revNodes: number[] = [];
  const revLines: number[] = [];
  let trace = goalIdx;
  while (trace !== -1 && trace !== startIdx) {
    revNodes.push(trace);
    revLines.push(parentLine[trace] as number);
    trace = parentNode[trace] as number;
  }
  revNodes.push(startIdx);

  const stationCount = revNodes.length;
  const forwardNodes = new Array<number>(stationCount);
  const forwardLines = new Array<number>(stationCount - 1);
  for (let i = 0; i < stationCount; i++) {
    forwardNodes[i] = revNodes[stationCount - 1 - i] as number;
  }
  for (let i = 0; i < stationCount - 1; i++) {
    forwardLines[i] = revLines[stationCount - 2 - i] as number;
  }
  return buildTransitRoute(ctx, layout, forwardNodes, forwardLines, null, stationCount);
}
