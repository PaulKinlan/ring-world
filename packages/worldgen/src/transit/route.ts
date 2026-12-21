// Seam-safe shortest-path A* router across the ring transit lattice (`findTransitRoute`).
// Contracts degree-2 trunk chains between cross-ring junction columns (`col % crossStride === 0`,
// <= ~17 junction columns across all ring scales) for O(J * rows) A* with exact 0-ULP parity,
// shortest cylindrical signed arc (`deltaPosS`), condition-aware edge weights, and compressed
// 8-22 s ride timing independent of ring circumference.
import type { RingContext } from '../context/ring-context.ts';
import { needsWorldGeneratorLoad } from '../generators/lazy.ts';
import { getTransitLayout, materializeStation, parseStationId } from './lattice.ts';
import {
  buildTransitRoute,
  getTransitRouteGraph,
  SEG_BROKEN,
  safeHypot,
  shortestAbsDeltaS,
  sumTrunkRangeInto,
  type TransitRouteGraph,
  type TrunkRangeSummary,
} from './route-graph.ts';
import type { TransitRoute, TransitRouteOptions } from './types.ts';

const EMPTY_F64 = new Float64Array(0);

// Pre-allocated flat typed scratch for allocation-free contracted A* (`<= J * rows + 2` nodes).
let cScratchCap = 0;
let cScratchStamp = 0;
let seenStamp = new Int32Array(0);
let closedStamp = new Int32Array(0);
let gScore = new Float64Array(0);
let hScore = new Float64Array(0);
let hStamp = new Int32Array(0);
let parentNode = new Int32Array(0);
let parentLine = new Int32Array(0);
let parentDir = new Int8Array(0);
let revCNodes = new Int32Array(0);
let revCLines = new Int32Array(0);
let revCDirs = new Int8Array(0);

// Coordinates for up to 2 extra interior (non-junction) start/goal nodes.
const extraS = new Float64Array(2);
const extraU = new Float64Array(2);
const extraCol = new Int32Array(2);
const extraRow = new Int32Array(2);

let heapCap = 0;
let heapNode = new Int32Array(0);
let heapF = new Float64Array(0);
let heapSize = 0;

// Synchronous active-query scalars (cleared immediately after A* loop; no retained refs).
let qStamp = 0;
let qAllowBroken = true;
let qBrokenPenalty = 0;
let qBaseNodes = 0;
let qGoalS = 0;
let qGoalU = 0;
let qCirc = 0;
let qJunctionS: Float64Array = EMPTY_F64;
let qJunctionU: Float64Array = EMPTY_F64;

// Pre-allocated flat typed scratch for full-lattice path expansion & route distance assembly.
let routeScratchCap = 0;
let expNodes = new Int32Array(0);
let expLines = new Int32Array(0);
let expEdgeSlot = new Int32Array(0);
let routeDists = new Float64Array(0);
let routeStateCodes = new Uint8Array(0);

const rangeScratch: TrunkRangeSummary = { baseW: 0, broken: 0 };

function ensureContractedScratch(totalCNodes: number): void {
  if (totalCNodes > cScratchCap) {
    let next = Math.max(128, cScratchCap);
    while (next < totalCNodes) next *= 2;
    cScratchCap = next;
    seenStamp = new Int32Array(next);
    closedStamp = new Int32Array(next);
    gScore = new Float64Array(next);
    hScore = new Float64Array(next);
    hStamp = new Int32Array(next);
    parentNode = new Int32Array(next);
    parentLine = new Int32Array(next);
    parentDir = new Int8Array(next);
    revCNodes = new Int32Array(next);
    revCLines = new Int32Array(next);
    revCDirs = new Int8Array(next);
    cScratchStamp = 0;
  }
  if (heapCap < cScratchCap * 2) {
    heapCap = cScratchCap * 2;
    heapNode = new Int32Array(heapCap);
    heapF = new Float64Array(heapCap);
  }
  cScratchStamp++;
  if (cScratchStamp >= 0x7fff_0000) {
    seenStamp.fill(0);
    closedStamp.fill(0);
    hStamp.fill(0);
    cScratchStamp = 1;
  }
  heapSize = 0;
}

function ensureRouteScratch(needed: number): void {
  if (needed <= routeScratchCap) return;
  let next = Math.max(256, routeScratchCap);
  while (next < needed) next *= 2;
  routeScratchCap = next;
  expNodes = new Int32Array(next);
  expLines = new Int32Array(next);
  expEdgeSlot = new Int32Array(next);
  routeDists = new Float64Array(next);
  routeStateCodes = new Uint8Array(next);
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

function relaxEdge(
  cur: number,
  curG: number,
  target: number,
  baseW: number,
  broken: number,
  dir: number,
  lineId: number,
): void {
  if (closedStamp[target] === qStamp) return;
  if (broken > 0 && !qAllowBroken) return;
  const nextG = curG + baseW + (broken > 0 ? broken * qBrokenPenalty : 0);
  if (seenStamp[target] !== qStamp || nextG < (gScore[target] as number)) {
    seenStamp[target] = qStamp;
    gScore[target] = nextG;
    parentNode[target] = cur;
    parentLine[target] = lineId;
    parentDir[target] = dir;

    let h: number;
    if (hStamp[target] === qStamp) {
      h = hScore[target] as number;
    } else {
      const tS =
        target < qBaseNodes
          ? (qJunctionS[target] as number)
          : (extraS[target - qBaseNodes] as number);
      const tU =
        target < qBaseNodes
          ? (qJunctionU[target] as number)
          : (extraU[target - qBaseNodes] as number);
      h = safeHypot(shortestAbsDeltaS(tS, qGoalS, qCirc), qGoalU - tU);
      hScore[target] = h;
      hStamp[target] = qStamp;
    }
    heapPush(target, nextG + h);
  }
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
    ctx.spec.circumferenceM <= 0 ||
    needsWorldGeneratorLoad(ctx.spec)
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
  const graph: TransitRouteGraph = getTransitRouteGraph(ctx, layout);
  const cols = graph.cols;
  const rows = graph.rows;
  const stride = graph.stride;
  const J = graph.junctionCount;
  const baseNodes = J * rows;
  const crossRows = Math.max(0, rows - 1);

  const startOnJ = start.col % stride === 0;
  const goalOnJ = goal.col % stride === 0;
  const startC = startOnJ ? Math.floor(start.col / stride) * rows + start.rowIdx : baseNodes;
  const goalC = goalOnJ
    ? Math.floor(goal.col / stride) * rows + goal.rowIdx
    : startOnJ
      ? baseNodes
      : baseNodes + 1;
  const totalCNodes = baseNodes + (startOnJ ? 0 : 1) + (goalOnJ ? 0 : 1);

  const circ = ctx.spec.circumferenceM;
  const rawBrokenPenalty = circ * 64 + 1e9;
  const brokenPenalty = Number.isFinite(rawBrokenPenalty)
    ? Math.min(1e300, rawBrokenPenalty)
    : 1e300;

  ensureContractedScratch(totalCNodes);
  const anchorS = graph.anchorS;
  const anchorU = graph.anchorU;
  const junctionS = graph.junctionS;
  const junctionU = graph.junctionU;

  if (!startOnJ) {
    const lIdx = start.col * rows + start.rowIdx;
    extraS[0] = anchorS[lIdx] as number;
    extraU[0] = anchorU[lIdx] as number;
    extraCol[0] = start.col;
    extraRow[0] = start.rowIdx;
  }
  if (!goalOnJ) {
    const eIdx = goalC - baseNodes;
    const lIdx = goal.col * rows + goal.rowIdx;
    extraS[eIdx] = anchorS[lIdx] as number;
    extraU[eIdx] = anchorU[lIdx] as number;
    extraCol[eIdx] = goal.col;
    extraRow[eIdx] = goal.rowIdx;
  }

  let startJLeft = 0;
  let startJRight = 0;
  let sLeftBaseW = 0;
  let sLeftBroken = 0;
  let sRightBaseW = 0;
  let sRightBroken = 0;
  if (!startOnJ) {
    startJLeft = Math.floor(start.col / stride);
    startJRight = startJLeft + 1 < J ? startJLeft + 1 : 0;
    const colRightEnd = startJLeft + 1 < J ? (startJLeft + 1) * stride : cols;
    sumTrunkRangeInto(graph, start.rowIdx, startJLeft * stride, start.col, rangeScratch);
    sLeftBaseW = rangeScratch.baseW;
    sLeftBroken = rangeScratch.broken;
    sumTrunkRangeInto(graph, start.rowIdx, start.col, colRightEnd, rangeScratch);
    sRightBaseW = rangeScratch.baseW;
    sRightBroken = rangeScratch.broken;
  }

  let goalJLeft = -1;
  let goalJRight = -1;
  let gLeftBaseW = 0;
  let gLeftBroken = 0;
  let gRightBaseW = 0;
  let gRightBroken = 0;
  if (!goalOnJ) {
    goalJLeft = Math.floor(goal.col / stride);
    goalJRight = goalJLeft + 1 < J ? goalJLeft + 1 : 0;
    const colRightEnd = goalJLeft + 1 < J ? (goalJLeft + 1) * stride : cols;
    sumTrunkRangeInto(graph, goal.rowIdx, goalJLeft * stride, goal.col, rangeScratch);
    gLeftBaseW = rangeScratch.baseW;
    gLeftBroken = rangeScratch.broken;
    sumTrunkRangeInto(graph, goal.rowIdx, goal.col, colRightEnd, rangeScratch);
    gRightBaseW = rangeScratch.baseW;
    gRightBroken = rangeScratch.broken;
  }

  const hasDirectSameInterval =
    !startOnJ && !goalOnJ && start.rowIdx === goal.rowIdx && startJLeft === goalJLeft;
  let directDir = 0;
  let directBaseW = 0;
  let directBroken = 0;
  if (hasDirectSameInterval) {
    directDir = goal.col > start.col ? 1 : -1;
    const cLo = directDir === 1 ? start.col : goal.col;
    const cHi = directDir === 1 ? goal.col : start.col;
    sumTrunkRangeInto(graph, start.rowIdx, cLo, cHi, rangeScratch);
    directBaseW = rangeScratch.baseW;
    directBroken = rangeScratch.broken;
  }

  qStamp = cScratchStamp;
  qAllowBroken = allowBroken;
  qBrokenPenalty = brokenPenalty;
  qBaseNodes = baseNodes;
  qGoalS = goalC < baseNodes ? (junctionS[goalC] as number) : (extraS[goalC - baseNodes] as number);
  qGoalU = goalC < baseNodes ? (junctionU[goalC] as number) : (extraU[goalC - baseNodes] as number);
  qCirc = circ;
  qJunctionS = junctionS;
  qJunctionU = junctionU;

  const startS =
    startC < baseNodes ? (junctionS[startC] as number) : (extraS[startC - baseNodes] as number);
  const startU =
    startC < baseNodes ? (junctionU[startC] as number) : (extraU[startC - baseNodes] as number);

  const segBaseW = graph.segBaseW;
  const segBroken = graph.segBroken;
  const crossBaseW = graph.crossBaseW;
  const crossState = graph.crossState;
  const trunkState = graph.trunkState;
  const rowLineId = layout.rowLineId;
  const crossLineBase = layout.crossLineBase;

  seenStamp[startC] = qStamp;
  gScore[startC] = 0;
  parentNode[startC] = -1;
  parentLine[startC] = -1;
  parentDir[startC] = 0;
  hScore[goalC] = 0;
  hStamp[goalC] = qStamp;

  const initH = safeHypot(shortestAbsDeltaS(startS, qGoalS, circ), qGoalU - startU);
  hScore[startC] = initH;
  hStamp[startC] = qStamp;
  heapPush(startC, initH);

  let found = false;
  while (heapSize > 0) {
    const cur = heapPop();
    if (closedStamp[cur] === qStamp) continue;
    closedStamp[cur] = qStamp;
    if (cur === goalC) {
      found = true;
      break;
    }

    const curG = gScore[cur] as number;
    if (cur < baseNodes) {
      const j = Math.floor(cur / rows);
      const r = cur - j * rows;
      const trunkLine = rowLineId[r] ?? 0;

      // 1. Contracted trunk chains forward (+s) and backward (-s) between adjacent junctions.
      const nextJ = j + 1 < J ? j + 1 : 0;
      const prevJ = j === 0 ? J - 1 : j - 1;
      const fwdSeg = j * rows + r;
      relaxEdge(
        cur,
        curG,
        nextJ * rows + r,
        segBaseW[fwdSeg] as number,
        segBroken[fwdSeg] as number,
        1,
        trunkLine,
      );
      const bwdSeg = prevJ * rows + r;
      relaxEdge(
        cur,
        curG,
        prevJ * rows + r,
        segBaseW[bwdSeg] as number,
        segBroken[bwdSeg] as number,
        -1,
        trunkLine,
      );

      // 2. Cross-ring vertical feeder edges at junction column j.
      const crossLine = crossLineBase + j;
      if (r + 1 < rows) {
        const cSlot = j * crossRows + r;
        relaxEdge(
          cur,
          curG,
          cur + 1,
          crossBaseW[cSlot] as number,
          (crossState[cSlot] as number) === SEG_BROKEN ? 1 : 0,
          0,
          crossLine,
        );
      }
      if (r - 1 >= 0) {
        const cSlot = j * crossRows + (r - 1);
        relaxEdge(
          cur,
          curG,
          cur - 1,
          crossBaseW[cSlot] as number,
          (crossState[cSlot] as number) === SEG_BROKEN ? 1 : 0,
          0,
          crossLine,
        );
      }

      // 3. Exit edges into an interior (non-junction) goal on the same trunk row.
      if (!goalOnJ && r === goal.rowIdx) {
        if (j === goalJLeft) {
          relaxEdge(cur, curG, goalC, gLeftBaseW, gLeftBroken, 1, trunkLine);
        }
        if (j === goalJRight) {
          relaxEdge(cur, curG, goalC, gRightBaseW, gRightBroken, -1, trunkLine);
        }
      }
    } else {
      const startRow = start.rowIdx;
      const trunkLine = rowLineId[startRow] ?? 0;
      relaxEdge(cur, curG, startJLeft * rows + startRow, sLeftBaseW, sLeftBroken, -1, trunkLine);
      relaxEdge(cur, curG, startJRight * rows + startRow, sRightBaseW, sRightBroken, 1, trunkLine);
      if (hasDirectSameInterval) {
        relaxEdge(cur, curG, goalC, directBaseW, directBroken, directDir, trunkLine);
      }
    }
  }
  qJunctionS = EMPTY_F64;
  qJunctionU = EMPTY_F64;

  if (!found) return null;

  // Trace contracted path in reverse into scratch arrays (length <= totalCNodes <= ~87).
  let revLen = 0;
  let trace = goalC;
  while (trace !== -1 && trace !== startC) {
    revCNodes[revLen] = trace;
    revCLines[revLen] = parentLine[trace] as number;
    revCDirs[revLen] = parentDir[trace] as number;
    revLen++;
    trace = parentNode[trace] as number;
  }
  revCNodes[revLen] = startC;

  // Expand contracted steps into full lattice node/line/edge-slot/state arrays.
  ensureRouteScratch(cols * rows + 4);
  let expCount = 0;
  expNodes[expCount++] = start.col * rows + start.rowIdx;
  for (let k = revLen - 1; k >= 0; k--) {
    const uC = revCNodes[k + 1] as number;
    const vC = revCNodes[k] as number;
    const line = revCLines[k] as number;
    const dir = revCDirs[k] as number;

    let uCol: number;
    let uRow: number;
    let uJ = 0;
    if (uC < baseNodes) {
      uJ = Math.floor(uC / rows);
      uRow = uC - uJ * rows;
      uCol = uJ * stride;
    } else {
      uCol = extraCol[uC - baseNodes] as number;
      uRow = extraRow[uC - baseNodes] as number;
    }

    let vCol: number;
    let vRow: number;
    if (vC < baseNodes) {
      const vJ = Math.floor(vC / rows);
      vRow = vC - vJ * rows;
      vCol = vJ * stride;
    } else {
      vCol = extraCol[vC - baseNodes] as number;
      vRow = extraRow[vC - baseNodes] as number;
    }

    if (dir === 0) {
      const hopIdx = expCount - 1;
      const rMin = Math.min(uRow, vRow);
      const crossSlot = uJ * crossRows + rMin;
      expLines[hopIdx] = line;
      expEdgeSlot[hopIdx] = ~crossSlot;
      routeStateCodes[hopIdx] = crossState[crossSlot] as number;
      expNodes[expCount++] = vCol * rows + vRow;
    } else if (dir === 1) {
      const rowOff = uRow * cols;
      let c = uCol;
      let steps = 0;
      do {
        const hopIdx = expCount - 1;
        const edgeSlot = rowOff + c;
        c = c + 1 >= cols ? 0 : c + 1;
        expLines[hopIdx] = line;
        expEdgeSlot[hopIdx] = edgeSlot;
        routeStateCodes[hopIdx] = trunkState[edgeSlot] as number;
        expNodes[expCount++] = c * rows + uRow;
      } while (c !== vCol && ++steps < cols);
    } else {
      const rowOff = uRow * cols;
      let c = uCol;
      let steps = 0;
      do {
        const hopIdx = expCount - 1;
        c = c === 0 ? cols - 1 : c - 1;
        const edgeSlot = rowOff + c;
        expLines[hopIdx] = line;
        expEdgeSlot[hopIdx] = edgeSlot;
        routeStateCodes[hopIdx] = trunkState[edgeSlot] as number;
        expNodes[expCount++] = c * rows + uRow;
      } while (c !== vCol && ++steps < cols);
    }
  }

  return buildTransitRoute(
    ctx,
    layout,
    graph,
    expNodes,
    expLines,
    expEdgeSlot,
    routeStateCodes,
    routeDists,
    expCount,
  );
}
