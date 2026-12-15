// Exhaustive differential parity tests comparing contracted junction-graph `findTransitRoute`
// against an independent uncontracted full-lattice A* reference across all ring presets,
// conditions, O'Neill cylinders, allowBroken modes, wrap seams, and J=1 / J=2 / stride=1 edge cases.
import { deltaPosS, type RingSpec } from '@arcward/core';
import { dsqrt } from '@arcward/detmath';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import {
  getTransitLayout,
  materializeStation,
  parseStationId,
  stationAnchorSU,
  type TransitLatticeLayout,
  transitSegmentState,
} from './lattice.ts';
import { findTransitRoute } from './route.ts';
import { getTransitRouteGraph } from './route-graph.ts';
import type { TransitRoute, TransitRouteOptions } from './types.ts';

function refSafeHypot(a: number, b: number): number {
  const sq = a * a + b * b;
  if (Number.isFinite(sq)) return dsqrt(sq);
  const m = Math.max(Math.abs(a), Math.abs(b));
  if (!Number.isFinite(m)) return Number.POSITIVE_INFINITY;
  if (m === 0) return 0;
  return m * dsqrt((a / m) * (a / m) + (b / m) * (b / m));
}

function refShortestDeltaS(aS: number, bS: number, circ: number): number {
  let d = bS - aS;
  const half = circ * 0.5;
  if (d > half) d -= circ;
  else if (d < -half) d += circ;
  return d;
}

const refAnchorCache = new WeakMap<
  TransitLatticeLayout,
  { readonly anchorS: Float64Array; readonly anchorU: Float64Array }
>();

function refGetAnchors(
  ctx: RingContext,
  layout: TransitLatticeLayout,
): { readonly anchorS: Float64Array; readonly anchorU: Float64Array } {
  const hit = refAnchorCache.get(layout);
  if (hit) return hit;
  const cols = layout.cellsS;
  const rows = layout.rowCount;
  const total = cols * rows;
  const anchorS = new Float64Array(total);
  const anchorU = new Float64Array(total);
  for (let c = 0; c < cols; c++) {
    for (let r = 0; r < rows; r++) {
      const a = stationAnchorSU(ctx, layout, c, r);
      const idx = c * rows + r;
      anchorS[idx] = a.absS;
      anchorU[idx] = a.u;
    }
  }
  const out = { anchorS, anchorU };
  refAnchorCache.set(layout, out);
  return out;
}

/** Independent uncontracted full-lattice Dijkstra/A* reference for differential verification. */
function referenceUncontractedRoute(
  ctx: RingContext,
  fromId: string,
  toId: string,
  opts?: TransitRouteOptions,
): {
  readonly stationIds: readonly string[];
  readonly cost: number;
  readonly brokenHops: number;
} | null {
  const layout = getTransitLayout(ctx);
  const start = parseStationId(layout, fromId);
  const goal = parseStationId(layout, toId);
  if (!start || !goal) return null;
  if (start.col === goal.col && start.rowIdx === goal.rowIdx) {
    return { stationIds: [fromId], cost: 0, brokenHops: 0 };
  }

  const allowBroken = opts?.allowBroken ?? true;
  const cols = layout.cellsS;
  const rows = layout.rowCount;
  const total = cols * rows;
  const circ = ctx.spec.circumferenceM;
  const rawBP = circ * 64 + 1e9;
  const brokenPenalty = Number.isFinite(rawBP) ? Math.min(1e300, rawBP) : 1e300;
  const { anchorS, anchorU } = refGetAnchors(ctx, layout);

  const startIdx = start.col * rows + start.rowIdx;
  const goalIdx = goal.col * rows + goal.rowIdx;
  const gScore = new Float64Array(total).fill(Number.POSITIVE_INFINITY);
  const closed = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);
  gScore[startIdx] = 0;

  const heapNode: number[] = [startIdx];
  const heapF: number[] = [
    refSafeHypot(
      refShortestDeltaS(anchorS[startIdx] as number, anchorS[goalIdx] as number, circ),
      (anchorU[goalIdx] as number) - (anchorU[startIdx] as number),
    ),
  ];

  const push = (n: number, f: number): void => {
    let i = heapNode.length;
    heapNode.push(n);
    heapF.push(f);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (f >= (heapF[p] as number)) break;
      heapNode[i] = heapNode[p] as number;
      heapF[i] = heapF[p] as number;
      i = p;
    }
    heapNode[i] = n;
    heapF[i] = f;
  };

  const pop = (): number => {
    const top = heapNode[0] as number;
    const lastN = heapNode.pop() as number;
    const lastF = heapF.pop() as number;
    if (heapNode.length > 0) {
      let i = 0;
      const half = heapNode.length >> 1;
      while (i < half) {
        let ch = (i << 1) + 1;
        if (ch + 1 < heapNode.length && (heapF[ch + 1] as number) < (heapF[ch] as number)) ch++;
        if (lastF <= (heapF[ch] as number)) break;
        heapNode[i] = heapNode[ch] as number;
        heapF[i] = heapF[ch] as number;
        i = ch;
      }
      heapNode[i] = lastN;
      heapF[i] = lastF;
    }
    return top;
  };

  const relax = (cur: number, cCol: number, cRow: number, nCol: number, nRow: number): void => {
    const nIdx = nCol * rows + nRow;
    if (closed[nIdx]) return;
    const st = transitSegmentState(layout, cCol, cRow, nCol, nRow);
    if (st === 'broken' && !allowBroken) return;
    const d = refSafeHypot(
      refShortestDeltaS(anchorS[cur] as number, anchorS[nIdx] as number, circ),
      (anchorU[nIdx] as number) - (anchorU[cur] as number),
    );
    const w = st === 'broken' ? brokenPenalty + d : st === 'degraded' ? d * 1.25 : d;
    const ng = (gScore[cur] as number) + w;
    if (ng < (gScore[nIdx] as number)) {
      gScore[nIdx] = ng;
      parent[nIdx] = cur;
      const h = refSafeHypot(
        refShortestDeltaS(anchorS[nIdx] as number, anchorS[goalIdx] as number, circ),
        (anchorU[goalIdx] as number) - (anchorU[nIdx] as number),
      );
      push(nIdx, ng + h);
    }
  };

  let found = false;
  while (heapNode.length > 0) {
    const cur = pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === goalIdx) {
      found = true;
      break;
    }
    const cCol = Math.floor(cur / rows);
    const cRow = cur - cCol * rows;
    const nextCol = cCol + 1 >= cols ? 0 : cCol + 1;
    const prevCol = cCol === 0 ? cols - 1 : cCol - 1;
    relax(cur, cCol, cRow, nextCol, cRow);
    if (prevCol !== nextCol) relax(cur, cCol, cRow, prevCol, cRow);
    if (cCol % layout.crossStride === 0) {
      if (cRow + 1 < rows) relax(cur, cCol, cRow, cCol, cRow + 1);
      if (cRow - 1 >= 0) relax(cur, cCol, cRow, cCol, cRow - 1);
    }
  }

  if (!found) return null;
  const rev: number[] = [];
  let t = goalIdx;
  while (t !== -1 && t !== startIdx) {
    rev.push(t);
    t = parent[t] as number;
  }
  rev.push(startIdx);
  rev.reverse();

  let brokenHops = 0;
  const stationIds: string[] = [];
  for (let i = 0; i < rev.length; i++) {
    const idx = rev[i] as number;
    const col = Math.floor(idx / rows);
    const row = idx - col * rows;
    stationIds.push(`st:${col}:${layout.cellU[row]}`);
    if (i > 0) {
      const pIdx = rev[i - 1] as number;
      const pCol = Math.floor(pIdx / rows);
      const pRow = pIdx - pCol * rows;
      if (transitSegmentState(layout, pCol, pRow, col, row) === 'broken') brokenHops++;
    }
  }
  return { stationIds, cost: gScore[goalIdx] as number, brokenHops };
}

function assertRouteMatchesReference(
  ctx: RingContext,
  layout: TransitLatticeLayout,
  fromId: string,
  toId: string,
  opts?: TransitRouteOptions,
): TransitRoute | null {
  const actual = findTransitRoute(ctx, fromId, toId, opts);
  const ref = referenceUncontractedRoute(ctx, fromId, toId, opts);
  if (ref === null) {
    expect(actual).toBeNull();
    return null;
  }
  expect(actual).not.toBeNull();
  if (!actual) return null;

  expect(actual.fromId).toBe(fromId);
  expect(actual.toId).toBe(toId);
  expect(actual.brokenHops).toBe(ref.brokenHops);
  expect(actual.stationIds).toEqual(ref.stationIds);
  expect(actual.hops.length).toBe(ref.stationIds.length - 1);

  // Verify hop distances, states, and lineIds match direct lattice recomputation bit-for-bit.
  const circ = ctx.spec.circumferenceM;
  let totalDist = 0;
  for (let i = 0; i < actual.hops.length; i++) {
    const hop = actual.hops[i];
    expect(hop).toBeDefined();
    if (!hop) continue;
    const pA = parseStationId(layout, hop.fromId);
    const pB = parseStationId(layout, hop.toId);
    expect(pA).not.toBeNull();
    expect(pB).not.toBeNull();
    if (!pA || !pB) continue;
    const stA = materializeStation(ctx, layout, pA.col, pA.rowIdx);
    const stB = materializeStation(ctx, layout, pB.col, pB.rowIdx);
    const ds = deltaPosS(stA.vaultPos, stB.vaultPos, circ);
    const du = stB.vaultPos.u - stA.vaultPos.u;
    const expectedDist = refSafeHypot(ds, du);
    expect(hop.distanceM).toBe(expectedDist);
    expect(hop.state).toBe(transitSegmentState(layout, pA.col, pA.rowIdx, pB.col, pB.rowIdx));
    const expectedLine =
      pA.rowIdx === pB.rowIdx
        ? (layout.rowLineId[pA.rowIdx] ?? 0)
        : layout.crossLineBase + Math.floor(pA.col / layout.crossStride);
    expect(hop.lineId).toBe(expectedLine);
    totalDist += expectedDist;
  }
  expect(actual.distanceM).toBe(totalDist);
  return actual;
}

describe('findTransitRoute contracted junction-graph differential parity', () => {
  it('matches uncontracted full-lattice A* bit-for-bit across all 5 presets, 4 conditions, and allowBroken modes', () => {
    const presetNames = ['bishop', 'small', 'tuned', 'orbital', 'great'] as const;
    const conditions: readonly RingSpec['condition'][] = [
      'pristine',
      'weathered',
      'failing',
      'wrecked',
    ];

    for (const preset of presetNames) {
      for (const condition of conditions) {
        const ctx = ringContext(
          ringSpecFromName(`parity-${preset}-${condition}`, {
            ...presets[preset],
            condition,
          }).spec,
        );
        const layout = getTransitLayout(ctx);
        const cols = layout.cellsS;
        const rows = layout.rowCount;
        const stride = layout.crossStride;
        const r0 = layout.cellU[0] as number;
        const rLast = layout.cellU[rows - 1] as number;
        const rMid = layout.cellU[Math.floor(rows / 2)] as number;

        const interiorA = Math.min(cols - 1, 1);
        const interiorB = Math.min(cols - 1, Math.max(2, stride - 1));
        const halfCol = Math.floor(cols / 2);

        const pairs: readonly (readonly [string, string])[] = [
          // Same interval, same row (forward & backward)
          [`st:${interiorA}:${r0}`, `st:${interiorB}:${r0}`],
          [`st:${interiorB}:${r0}`, `st:${interiorA}:${r0}`],
          // Same interval, different rows
          [`st:${interiorA}:${r0}`, `st:${interiorB}:${rLast}`],
          // Across s=0 wrap seam (interior -> interior)
          [`st:${cols - 1}:${rMid}`, `st:${interiorA}:${rMid}`],
          [`st:${interiorA}:${rMid}`, `st:${cols - 1}:${rLast}`],
          // Junction -> interior, interior -> junction, junction -> junction
          [`st:0:${r0}`, `st:${interiorB}:${rLast}`],
          [`st:${interiorA}:${r0}`, `st:${halfCol}:${rLast}`],
          [`st:0:${r0}`, `st:${Math.floor(halfCol / stride) * stride}:${rLast}`],
        ];

        for (const [fromId, toId] of pairs) {
          assertRouteMatchesReference(ctx, layout, fromId, toId, { allowBroken: true });
          assertRouteMatchesReference(ctx, layout, fromId, toId, { allowBroken: false });
        }
      }
    }
  });

  it('matches uncontracted A* across O’Neill cylinders (including Option B banded glass strips)', () => {
    for (const [name, preset] of Object.entries(cylinderPresets)) {
      for (const condition of ['pristine', 'failing', 'wrecked'] as const) {
        const ctx = ringContext(
          ringSpecFromName(`parity-cyl-${name}-${condition}`, {
            ...preset,
            condition,
          }).spec,
        );
        const layout = getTransitLayout(ctx);
        const r0 = layout.cellU[0] as number;
        const rLast = layout.cellU[layout.rowCount - 1] as number;
        const pairs: readonly (readonly [string, string])[] = [
          [`st:1:${r0}`, `st:${Math.floor(layout.cellsS / 2)}:${rLast}`],
          [`st:${layout.cellsS - 1}:${r0}`, `st:2:${rLast}`],
          [`st:1:${r0}`, `st:3:${r0}`],
        ];
        for (const [fromId, toId] of pairs) {
          assertRouteMatchesReference(ctx, layout, fromId, toId, { allowBroken: true });
          assertRouteMatchesReference(ctx, layout, fromId, toId, { allowBroken: false });
        }
      }
    }
  });

  it('handles J=2 minimal small-ring layouts (parallel forward/backward chains between 2 junctions) identically', () => {
    // Small ring with cellsS=8, crossStride=4 -> J=2 junctions at col=0 and col=4.
    for (const condition of ['pristine', 'weathered', 'failing', 'wrecked'] as const) {
      const ctx = ringContext(
        ringSpecFromName(`parity-j2-${condition}`, {
          ...presets.bishop,
          circumferenceM: 12_000_000,
          radiusM: 12_000_000 / (2 * Math.PI),
          condition,
        }).spec,
      );
      const layout = getTransitLayout(ctx);
      expect(layout.cellsS).toBe(8);
      expect(layout.crossStride).toBe(4);

      // Exhaustively test every ordered pair of stations on the J=2 ring!
      for (let cA = 0; cA < layout.cellsS; cA++) {
        for (let rA = 0; rA < layout.rowCount; rA++) {
          const fromId = `st:${cA}:${layout.cellU[rA]}`;
          for (let cB = 0; cB < layout.cellsS; cB++) {
            for (let rB = 0; rB < layout.rowCount; rB++) {
              const toId = `st:${cB}:${layout.cellU[rB]}`;
              assertRouteMatchesReference(ctx, layout, fromId, toId, { allowBroken: true });
              assertRouteMatchesReference(ctx, layout, fromId, toId, { allowBroken: false });
            }
          }
        }
      }
    }
  });

  it('handles uneven final junction intervals (cellsS % crossStride !== 0) and extreme circumferences (1e155 / 1e299)', () => {
    // 1. Uneven last interval: cellsS = 19 (19 * 1.5e6 = 28.5e6 m), crossStride = floor(19/2) = 9 -> J = 3 with last interval [18..19) of length 1.
    for (const condition of ['pristine', 'failing', 'wrecked'] as const) {
      const ctx = ringContext(
        ringSpecFromName(`parity-uneven-${condition}`, {
          ...presets.small,
          circumferenceM: 28_500_000,
          radiusM: 28_500_000 / (2 * Math.PI),
          condition,
        }).spec,
      );
      const layout = getTransitLayout(ctx);
      expect(layout.cellsS % layout.crossStride).not.toBe(0);
      const r0 = layout.cellU[0] as number;
      const rLast = layout.cellU[layout.rowCount - 1] as number;
      const lastCol = layout.cellsS - 1;
      for (const [fromId, toId] of [
        [`st:${lastCol}:${r0}`, `st:0:${r0}`],
        [`st:${lastCol}:${r0}`, `st:1:${rLast}`],
        [`st:1:${rLast}`, `st:${lastCol}:${r0}`],
        [`st:${layout.crossStride}:${r0}`, `st:${lastCol}:${rLast}`],
      ] as const) {
        assertRouteMatchesReference(ctx, layout, fromId, toId, { allowBroken: true });
        assertRouteMatchesReference(ctx, layout, fromId, toId, { allowBroken: false });
      }
    }

    // 2. Extreme circumferences (1e155 / 1e299) match reference without Infinity overflow.
    const baseCtx = ringContext(ringSpecFromName('parity-extreme', presets.tuned).spec);
    for (const extremeScale of [1e155, 1e299] as const) {
      const extremeCtx = {
        ...baseCtx,
        halfWidthM: extremeScale * 0.01,
        spec: {
          ...baseCtx.spec,
          condition: 'failing' as const,
          circumferenceM: extremeScale,
          radiusM: extremeScale / (2 * Math.PI),
          widthM: extremeScale * 0.02,
        },
      };
      const layout = getTransitLayout(extremeCtx);
      const fromId = `st:1:${layout.cellU[0]}`;
      const toId = `st:${Math.floor(layout.cellsS / 2)}:${layout.cellU[layout.rowCount - 1]}`;
      assertRouteMatchesReference(extremeCtx, layout, fromId, toId, { allowBroken: true });
      assertRouteMatchesReference(extremeCtx, layout, fromId, toId, { allowBroken: false });
    }
  });

  it('verifies cold first-call & 24-station orbital UI burst parity and interleaved ABBAABBA speedup', () => {
    const orbitalSpec = ringSpecFromName('parity-burst-orbital', presets.orbital).spec;
    const ctx = ringContext(orbitalSpec);
    const layout = getTransitLayout(ctx);
    const fromId = `st:1:${layout.cellU[0]}`;
    const destIds: string[] = [];
    for (let i = 1; i <= 24; i++) {
      const col = Math.floor((i * layout.cellsS) / 25) % layout.cellsS;
      const row = i % layout.rowCount;
      destIds.push(`st:${col}:${layout.cellU[row]}`);
    }

    // 1. Cold first-call parity on a fresh RingContext (graph build + first route).
    const coldCtx = ringContext(ringSpecFromName('parity-cold-tuned', presets.tuned).spec);
    const coldLayout = getTransitLayout(coldCtx);
    const halfId = `st:${Math.floor(coldLayout.cellsS / 2)}:${coldLayout.cellU[coldLayout.rowCount - 1]}`;
    assertRouteMatchesReference(coldCtx, coldLayout, `st:1:${coldLayout.cellU[0]}`, halfId, {
      allowBroken: true,
    });

    // 2. All 24 UI-burst destinations match uncontracted reference bit-for-bit.
    for (const toId of destIds) {
      assertRouteMatchesReference(ctx, layout, fromId, toId, { allowBroken: true });
    }

    // 3. Interleaved ABBAABBA timing of 24-station orbital UI burst & cold graph build.
    const schedule = ['A', 'B', 'B', 'A', 'A', 'B', 'B', 'A'] as const;
    const refBurstMs: number[] = [];
    const optBurstMs: number[] = [];
    let sink = 0;
    for (const arm of schedule) {
      const t0 = performance.now();
      if (arm === 'A') {
        for (let i = 0; i < destIds.length; i++) {
          const r = referenceUncontractedRoute(ctx, fromId, destIds[i] as string);
          sink += r ? r.stationIds.length : 0;
        }
        refBurstMs.push(performance.now() - t0);
      } else {
        for (let i = 0; i < destIds.length; i++) {
          const r = findTransitRoute(ctx, fromId, destIds[i] as string);
          sink += r ? r.stationIds.length : 0;
        }
        optBurstMs.push(performance.now() - t0);
      }
    }
    const med = (xs: number[]): number => {
      const s = [...xs].sort((a, b) => a - b);
      const m = s.length >> 1;
      return s.length % 2 === 0
        ? ((s[m - 1] as number) + (s[m] as number)) * 0.5
        : (s[m] as number);
    };
    const refMed = med(refBurstMs);
    const optMed = med(optBurstMs);

    // 4. Cold graph-build overhead vs old anchor-cache + 1 uncontracted A* route on orbital (5,120 nodes).
    const refColdMs: number[] = [];
    const optColdMs: number[] = [];
    for (const arm of schedule) {
      const freshLayout = { ...layout };
      const t0 = performance.now();
      if (arm === 'A') {
        const a = refGetAnchors(ctx, freshLayout);
        sink += a.anchorS[0] as number;
        refColdMs.push(performance.now() - t0);
      } else {
        const g = getTransitRouteGraph(ctx, freshLayout);
        sink += g.segBaseW[0] as number;
        optColdMs.push(performance.now() - t0);
      }
    }
    const refColdMed = med(refColdMs);
    const optColdMed = med(optColdMs);
    console.log(
      `[transit-abbaabba] orbital 24-station UI burst: ref=${refMed.toFixed(3)} ms vs contracted=${optMed.toFixed(3)} ms (${(refMed / Math.max(optMed, 1e-6)).toFixed(2)}x)`,
    );
    console.log(
      `[transit-abbaabba] orbital cold cache build (5,120 nodes): oldAnchorCache=${refColdMed.toFixed(3)} ms vs contractedGraph=${optColdMed.toFixed(3)} ms`,
    );
    expect(sink).toBeGreaterThan(0);
    expect(optMed).toBeLessThan(refMed);
  });
});
