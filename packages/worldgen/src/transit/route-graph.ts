// Cached contracted junction-graph & precomputed edge weights/states for `findTransitRoute`.
// Contracts degree-2 trunk chains between cross-ring junction columns (`col % crossStride === 0`,
// at most `ceil(cellsS / crossStride) <= ~17` junction columns across all ring scales) while
// preserving exact anchor coordinates, edge distances, and condition states (`0-ULP` parity).
import { deltaPosS, floorMod } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import { hash2, toUnit } from '@arcward/rng';
import type { RingContext } from '../context/ring-context.ts';
import { materializeStation, type TransitLatticeLayout } from './lattice.ts';
import { snapTransitAbsSToOneillLandStrip } from './option-b.ts';
import type { TransitHop, TransitRoute, TransitSegmentState, TransitStation } from './types.ts';

const SEG_INTACT = 0;
const SEG_DEGRADED = 1;
export const SEG_BROKEN = 2;

const MIN_RIDE_S = 8;
const RIDE_SPAN_S = 14; // 8..22 s across all ring scales

const SEGMENT_STATE_NAMES: readonly TransitSegmentState[] = ['intact', 'degraded', 'broken'];

export interface TransitRouteGraph {
  readonly cols: number;
  readonly rows: number;
  readonly stride: number;
  readonly junctionCount: number;
  readonly anchorS: Float64Array;
  readonly anchorU: Float64Array;
  /** Precomputed junction coordinates (`[j * rows + row]`) avoiding per-query copies. */
  readonly junctionS: Float64Array;
  readonly junctionU: Float64Array;
  /** Row-major `[row * cols + col]` base weight (`segDist`, or `1.25 * segDist` if degraded). */
  readonly trunkBaseW: Float64Array;
  /** Row-major `[row * cols + col]` segment state code (`SEG_INTACT | SEG_DEGRADED | SEG_BROKEN`). */
  readonly trunkState: Uint8Array;
  /** Junction-major `[j * rows + row]` summed non-penalty weight across junction interval `j`. */
  readonly segBaseW: Float64Array;
  /** Junction-major `[j * rows + row]` broken trunk edge count across junction interval `j`. */
  readonly segBroken: Int32Array;
  /** Junction-major `[j * (rows - 1) + row]` base weight for vertical cross edge `(j, row)-(j, row+1)`. */
  readonly crossBaseW: Float64Array;
  /** Junction-major `[j * (rows - 1) + row]` state code for vertical cross edge `(j, row)-(j, row+1)`. */
  readonly crossState: Uint8Array;
  /** Dense per-context station cache (`[col * rows + row]`), lazily populated on first visit. */
  readonly stations: (TransitStation | undefined)[];
  /** Lazy immutable vault-to-vault distance cache for trunk edges (`-1` = uncomputed). */
  readonly trunkVaultDist: Float64Array;
  /** Lazy immutable vault-to-vault distance cache for cross edges (`-1` = uncomputed). */
  readonly crossVaultDist: Float64Array;
}

export interface TrunkRangeSummary {
  baseW: number;
  broken: number;
}

const routeGraphCache = new WeakMap<TransitLatticeLayout, TransitRouteGraph>();

/** Overflow-safe deterministic Euclidean hypot matching `route.ts` bit-for-bit. */
export function safeHypot(a: number, b: number): number {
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

/** Shortest signed cylindrical arc from `aS` to `bS` around `circumferenceM`. */
export function shortestAbsDeltaS(aS: number, bS: number, circumferenceM: number): number {
  let d = bS - aS;
  const half = circumferenceM * 0.5;
  if (d > half) d -= circumferenceM;
  else if (d < -half) d += circumferenceM;
  return d;
}

function edgeStateCode(
  edgeSeed: number,
  brokenRate: number,
  brokenPlusDegraded: number,
  hasNonIntact: boolean,
  colA: number,
  rowA: number,
  colB: number,
  rowB: number,
): number {
  if (!hasNonIntact) return SEG_INTACT;
  const swap = colB < colA || (colB === colA && rowB < rowA);
  const c0 = swap ? colB : colA;
  const r0 = swap ? rowB : rowA;
  const c1 = swap ? colA : colB;
  const r1 = swap ? rowA : rowB;
  const keyA = ((c0 & 0xffff) << 4) | (r0 & 0xf);
  const keyB = ((c1 & 0xffff) << 4) | (r1 & 0xf);
  const roll = toUnit(hash2(edgeSeed, keyA, keyB));
  if (roll < brokenRate) return SEG_BROKEN;
  if (roll < brokenPlusDegraded) return SEG_DEGRADED;
  return SEG_INTACT;
}

/**
 * Builds or retrieves the cached contracted junction graph for `layout`.
 * Computes anchor coordinates inline (zero per-station object allocations) together with
 * per-edge trunk/cross weights and junction-interval super-edge summaries.
 */
export function getTransitRouteGraph(
  ctx: RingContext,
  layout: TransitLatticeLayout,
): TransitRouteGraph {
  const hit = routeGraphCache.get(layout);
  if (hit) return hit;

  const cols = layout.cellsS;
  const rows = layout.rowCount;
  const stride = Math.max(1, layout.crossStride);
  const junctionCount = Math.ceil(cols / stride);
  const total = cols * rows;
  const circ = ctx.spec.circumferenceM;
  const halfW = ctx.halfWidthM;
  const isCaps = ctx.spec.ends === 'caps';
  const spec = ctx.spec;
  const seed = layout.seed;
  const edgeSeed = layout.edgeSeed;
  const cellSpanS = layout.cellSpanS;
  const brokenRate = layout.brokenRate;
  const degradedRate = layout.degradedRate;
  const hasNonIntact = brokenRate > 0 || degradedRate > 0;
  const brokenPlusDegraded = brokenRate + degradedRate;

  const anchorS = new Float64Array(total);
  const anchorU = new Float64Array(total);

  // Fill anchors row-by-row with hoisted per-row constants matching `stationAnchorSU` 0-ULP.
  for (let r = 0; r < rows; r++) {
    const rowCode = (layout.cellU[r] ?? 0) + 16;
    const saltS = rowCode * 31 + 1;
    const saltU = rowCode * 31 + 2;
    const baseU = layout.rowBaseU[r] ?? 0;
    const maxJu = layout.rowJitterU[r] ?? 0;
    const uLimit = (layout.isRimRow[r] ?? false) ? halfW : halfW * 0.85;
    const negULimit = -uLimit;
    for (let c = 0; c < cols; c++) {
      const hS = hash2(seed, c, saltS);
      const hU = hash2(seed, c, saltU);
      const jS = (toUnit(hS) - 0.5) * 0.28 * cellSpanS;
      const baseS = (c + 0.5) * cellSpanS + jS;
      let absS = baseS >= 0 && baseS < circ ? (baseS === 0 ? 0 : baseS) : floorMod(baseS, circ);
      if (isCaps) {
        absS = snapTransitAbsSToOneillLandStrip(spec, absS);
      }
      const rawU = baseU + (toUnit(hU) - 0.5) * 2 * maxJu;
      const idx = c * rows + r;
      anchorS[idx] = absS;
      anchorU[idx] = clamp(rawU, negULimit, uLimit);
    }
  }

  // Pack junction coordinates once so per-query A* skips copying `J * rows` entries.
  const junctionS = new Float64Array(junctionCount * rows);
  const junctionU = new Float64Array(junctionCount * rows);
  for (let j = 0; j < junctionCount; j++) {
    const latBase = j * stride * rows;
    const jBase = j * rows;
    for (let r = 0; r < rows; r++) {
      junctionS[jBase + r] = anchorS[latBase + r] as number;
      junctionU[jBase + r] = anchorU[latBase + r] as number;
    }
  }

  // Precompute trunk edge weights/states in row-major order and contract junction intervals.
  const trunkBaseW = new Float64Array(total);
  const trunkState = new Uint8Array(total);
  const segBaseW = new Float64Array(junctionCount * rows);
  const segBroken = new Int32Array(junctionCount * rows);

  for (let r = 0; r < rows; r++) {
    const rowOff = r * cols;
    for (let j = 0; j < junctionCount; j++) {
      const cStart = j * stride;
      const cEnd = j + 1 < junctionCount ? (j + 1) * stride : cols;
      let wSum = 0;
      let bCount = 0;
      for (let c = cStart; c < cEnd; c++) {
        const nextC = c + 1 < cols ? c + 1 : 0;
        const idxA = c * rows + r;
        const idxB = nextC * rows + r;
        const segDs = shortestAbsDeltaS(anchorS[idxA] as number, anchorS[idxB] as number, circ);
        const segDu = (anchorU[idxB] as number) - (anchorU[idxA] as number);
        const segDist = safeHypot(segDs, segDu);
        const st = edgeStateCode(
          edgeSeed,
          brokenRate,
          brokenPlusDegraded,
          hasNonIntact,
          c,
          r,
          nextC,
          r,
        );
        const baseW = st === SEG_DEGRADED ? segDist * 1.25 : segDist;
        trunkBaseW[rowOff + c] = baseW;
        trunkState[rowOff + c] = st;
        wSum += baseW;
        if (st === SEG_BROKEN) bCount++;
      }
      const segIdx = j * rows + r;
      segBaseW[segIdx] = wSum;
      segBroken[segIdx] = bCount;
    }
  }

  // Precompute vertical cross-ring feeder edges at junction columns (`col = j * stride`).
  const crossRows = Math.max(0, rows - 1);
  const crossBaseW = new Float64Array(junctionCount * crossRows);
  const crossState = new Uint8Array(junctionCount * crossRows);

  if (crossRows > 0) {
    for (let j = 0; j < junctionCount; j++) {
      const col = j * stride;
      const colBase = col * rows;
      const crossBase = j * crossRows;
      for (let r = 0; r < crossRows; r++) {
        const idxA = colBase + r;
        const idxB = idxA + 1;
        const segDs = shortestAbsDeltaS(anchorS[idxA] as number, anchorS[idxB] as number, circ);
        const segDu = (anchorU[idxB] as number) - (anchorU[idxA] as number);
        const segDist = safeHypot(segDs, segDu);
        const st = edgeStateCode(
          edgeSeed,
          brokenRate,
          brokenPlusDegraded,
          hasNonIntact,
          col,
          r,
          col,
          r + 1,
        );
        crossBaseW[crossBase + r] = st === SEG_DEGRADED ? segDist * 1.25 : segDist;
        crossState[crossBase + r] = st;
      }
    }
  }

  const stations = new Array<TransitStation | undefined>(total);
  const trunkVaultDist = new Float64Array(total).fill(-1);
  const crossVaultDist = new Float64Array(junctionCount * crossRows).fill(-1);

  const graph: TransitRouteGraph = {
    cols,
    rows,
    stride,
    junctionCount,
    anchorS,
    anchorU,
    junctionS,
    junctionU,
    trunkBaseW,
    trunkState,
    segBaseW,
    segBroken,
    crossBaseW,
    crossState,
    stations,
    trunkVaultDist,
    crossVaultDist,
  };
  routeGraphCache.set(layout, graph);
  return graph;
}

/** Sums trunk base weights and broken edge counts across `[cLo, cHi)` on `row` with zero allocations. */
export function sumTrunkRangeInto(
  graph: TransitRouteGraph,
  row: number,
  cLo: number,
  cHi: number,
  out: TrunkRangeSummary,
): void {
  const rowOff = row * graph.cols;
  const baseW = graph.trunkBaseW;
  const states = graph.trunkState;
  let wSum = 0;
  let bCount = 0;
  for (let c = cLo; c < cHi; c++) {
    wSum += baseW[rowOff + c] as number;
    if ((states[rowOff + c] as number) === SEG_BROKEN) bCount++;
  }
  out.baseW = wSum;
  out.broken = bCount;
}

function compressedDurationS(totalDistM: number, circumferenceM: number, widthM: number): number {
  const safeDist = Number.isFinite(totalDistM) && totalDistM > 0 ? totalDistM : 0;
  const safeCirc = Number.isFinite(circumferenceM) && circumferenceM > 0 ? circumferenceM : 0;
  const safeW = Number.isFinite(widthM) && widthM > 0 ? widthM : 0;
  const maxSpan = safeCirc * 0.5 + safeW;
  const frac = Number.isFinite(maxSpan) && maxSpan > 0 ? clamp(safeDist / maxSpan, 0, 1) : 0;
  return MIN_RIDE_S + RIDE_SPAN_S * dsqrt(frac);
}

/** Assembles a `TransitRoute` from expanded lattice node/line/edge-slot/state scratch arrays. */
export function buildTransitRoute(
  ctx: RingContext,
  layout: TransitLatticeLayout,
  graph: TransitRouteGraph,
  nodes: Int32Array,
  lines: Int32Array,
  edgeSlots: Int32Array,
  stateCodes: Uint8Array,
  distsScratch: Float64Array,
  stationCount: number,
): TransitRoute {
  const rows = graph.rows;
  const stations = graph.stations;
  const trunkVaultDist = graph.trunkVaultDist;
  const crossVaultDist = graph.crossVaultDist;
  const circ = ctx.spec.circumferenceM;

  const hopCount = stationCount - 1;
  const stationIds = new Array<string>(stationCount);

  const firstIdx = nodes[0] as number;
  let prevSt = stations[firstIdx];
  if (!prevSt) {
    const col = Math.floor(firstIdx / rows);
    prevSt = materializeStation(ctx, layout, col, firstIdx - col * rows);
    stations[firstIdx] = prevSt;
  }
  stationIds[0] = prevSt.id;

  let totalDistM = 0;
  let brokenHops = 0;

  for (let i = 0; i < hopCount; i++) {
    const nextIdx = nodes[i + 1] as number;
    let nextSt = stations[nextIdx];
    if (!nextSt) {
      const col = Math.floor(nextIdx / rows);
      nextSt = materializeStation(ctx, layout, col, nextIdx - col * rows);
      stations[nextIdx] = nextSt;
    }
    stationIds[i + 1] = nextSt.id;

    const slot = edgeSlots[i] as number;
    let dist: number;
    if (slot >= 0) {
      dist = trunkVaultDist[slot] as number;
      if (dist < 0) {
        dist = safeHypot(
          deltaPosS(prevSt.vaultPos, nextSt.vaultPos, circ),
          nextSt.vaultPos.u - prevSt.vaultPos.u,
        );
        trunkVaultDist[slot] = dist;
      }
    } else {
      const crossSlot = ~slot;
      dist = crossVaultDist[crossSlot] as number;
      if (dist < 0) {
        dist = safeHypot(
          deltaPosS(prevSt.vaultPos, nextSt.vaultPos, circ),
          nextSt.vaultPos.u - prevSt.vaultPos.u,
        );
        crossVaultDist[crossSlot] = dist;
      }
    }
    distsScratch[i] = dist;
    totalDistM += dist;
    if ((stateCodes[i] as number) === SEG_BROKEN) brokenHops++;
    prevSt = nextSt;
  }

  const compressedRideS = compressedDurationS(totalDistM, circ, ctx.spec.widthM);
  const hops: TransitHop[] = new Array(hopCount);
  const safeTotal = totalDistM > 0 ? totalDistM : 1;
  const fallbackDur = compressedRideS / hopCount;

  for (let i = 0; i < hopCount; i++) {
    const dist = distsScratch[i] as number;
    hops[i] = {
      fromId: stationIds[i] as string,
      toId: stationIds[i + 1] as string,
      lineId: lines[i] as number,
      state: SEGMENT_STATE_NAMES[stateCodes[i] as number] as TransitSegmentState,
      distanceM: dist,
      durationS: totalDistM > 0 ? (dist / safeTotal) * compressedRideS : fallbackDur,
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
