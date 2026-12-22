// Differential parity, hash-collision isolation, seam-wrap, and Rule-9 budget tests for
// `packages/sim/src/building/shelter-grid.ts` (Design 70 ALGO_TS_FIRST / JS_WINS_REVERT, Refs #5376).
import { CIRC_QUANTUM_M, deltaPosS, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { BUILDING_PART_SPECS, getBuildingPartSpec, isValidBuildingPartKind } from './catalog.ts';
import { createBuildingInstanceBuffer, evaluateEnclosedShelterInto } from './log.ts';
import {
  BUILDING_SHELTER_RADIUS_M,
  type BuildingPartInstanceBuffer,
  type BuildingPartKind,
  type BuildingPartRecord,
  type BuildingShelterEvaluation,
} from './types.ts';

const SMALL_C = 16 * CIRC_QUANTUM_M;
const GREAT_C = 3_662_109 * CIRC_QUANTUM_M;
const MAX_SAFE_RING_COORD = 1e15;

function makePart(
  id: number,
  kind: BuildingPartKind,
  ts0: number,
  s: number,
  u: number,
  h: number,
): BuildingPartRecord {
  return {
    id,
    kind,
    kindId: BUILDING_PART_SPECS[kind].kindId,
    pos: { ts0, s, u, h },
    yawRad: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    enclosed: false,
    patina: 0,
    seed: id,
    createdTick: 0,
  };
}

function emptyEval(): BuildingShelterEvaluation {
  return {
    sheltered: false,
    shelterCenter: null,
    radiusM: BUILDING_SHELTER_RADIUS_M,
    wallCount: 0,
    roofCount: 0,
  };
}

function isOraclePosFinite(pos: BuildingPartRecord['pos'] | null | undefined): boolean {
  return (
    !!pos &&
    typeof pos === 'object' &&
    typeof pos.ts0 === 'number' &&
    Number.isFinite(pos.ts0) &&
    Math.abs(pos.ts0) <= MAX_SAFE_RING_COORD &&
    typeof pos.s === 'number' &&
    Number.isFinite(pos.s) &&
    Math.abs(pos.s) <= MAX_SAFE_RING_COORD &&
    typeof pos.u === 'number' &&
    Number.isFinite(pos.u) &&
    Math.abs(pos.u) <= MAX_SAFE_RING_COORD &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.h) &&
    Math.abs(pos.h) <= MAX_SAFE_RING_COORD
  );
}

function oracleCountBits4(mask: number): number {
  let c = 0;
  if ((mask & 1) !== 0) c++;
  if ((mask & 2) !== 0) c++;
  if ((mask & 4) !== 0) c++;
  if ((mask & 8) !== 0) c++;
  return c;
}

/** Independent brute-force O(A*N) reference oracle using `@arcward/core` `deltaPosS`. */
function evaluateOracleInto(
  parts: readonly BuildingPartRecord[],
  circumferenceM: number,
  buf: BuildingPartInstanceBuffer | null,
  out: BuildingShelterEvaluation,
): BuildingShelterEvaluation {
  const count = parts.length;
  for (let i = 0; i < count; i++) {
    const p = parts[i];
    if (p) p.enclosed = false;
    if (buf && i < buf.capacity) buf.enclosed[i] = 0;
  }
  out.sheltered = false;
  out.shelterCenter = null;
  out.radiusM = BUILDING_SHELTER_RADIUS_M;
  out.wallCount = 0;
  out.roofCount = 0;
  if (count === 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return out;

  const rMaxSq = BUILDING_SHELTER_RADIUS_M * BUILDING_SHELTER_RADIUS_M;
  let bestWalls = 0;
  let bestRoofs = 0;
  let winAnchor: BuildingPartRecord | null = null;

  for (let pass = 0; pass < 2 && !winAnchor; pass++) {
    const targetKind = pass === 0 ? 'shelter-beacon' : 'roof-slate';
    for (let a = 0; a < count; a++) {
      const anchor = parts[a];
      if (!anchor || anchor.kind !== targetKind || !isOraclePosFinite(anchor.pos)) continue;

      let wallCount = 0;
      let roofCount = 0;
      let quadMask = 0;
      for (let i = 0; i < count; i++) {
        const p = parts[i];
        if (!p || !isValidBuildingPartKind(p.kind) || !isOraclePosFinite(p.pos)) continue;
        const ds = deltaPosS(anchor.pos, p.pos, circumferenceM);
        const du = p.pos.u - anchor.pos.u;
        const dh = p.pos.h - anchor.pos.h;
        if (
          !Number.isFinite(ds) ||
          !Number.isFinite(du) ||
          !Number.isFinite(dh) ||
          ds * ds + du * du > rMaxSq ||
          Math.abs(dh) > 6.5
        ) {
          continue;
        }
        const spec = getBuildingPartSpec(p.kind);
        if (spec.roofCover) {
          roofCount++;
        } else if (spec.wallSupport) {
          wallCount++;
          if (Math.abs(ds) >= Math.abs(du)) quadMask |= ds >= 0 ? 1 : 2;
          else quadMask |= du >= 0 ? 4 : 8;
        }
      }
      if (wallCount >= 3 && oracleCountBits4(quadMask) >= 3 && roofCount >= 1) {
        winAnchor = anchor;
        out.wallCount = wallCount;
        out.roofCount = roofCount;
        break;
      }
      if (wallCount + roofCount > bestWalls + bestRoofs) {
        bestWalls = wallCount;
        bestRoofs = roofCount;
      }
    }
  }

  if (!winAnchor) {
    out.wallCount = bestWalls;
    out.roofCount = bestRoofs;
    return out;
  }

  out.sheltered = true;
  out.shelterCenter = {
    ts0: winAnchor.pos.ts0,
    s: winAnchor.pos.s,
    u: winAnchor.pos.u,
    h: winAnchor.pos.h,
  };
  for (let i = 0; i < count; i++) {
    const p = parts[i];
    if (!p || !isOraclePosFinite(p.pos)) continue;
    const ds = deltaPosS(winAnchor.pos, p.pos, circumferenceM);
    const du = p.pos.u - winAnchor.pos.u;
    const dh = p.pos.h - winAnchor.pos.h;
    const inside =
      Number.isFinite(ds) &&
      Number.isFinite(du) &&
      Number.isFinite(dh) &&
      ds * ds + du * du <= rMaxSq &&
      Math.abs(dh) <= 6.5;
    p.enclosed = inside;
    if (buf && i < buf.capacity) buf.enclosed[i] = inside ? 1 : 0;
  }
  return out;
}

function assertMatchesOracle(
  label: string,
  parts: readonly BuildingPartRecord[],
  circumferenceM: number,
  bufCap = parts.length + 4,
): BuildingShelterEvaluation {
  const gotParts = parts.map((p) => (p ? { ...p, pos: p.pos ? { ...p.pos } : p.pos } : p));
  const refParts = parts.map((p) => (p ? { ...p, pos: p.pos ? { ...p.pos } : p.pos } : p));
  const gotBuf = createBuildingInstanceBuffer(Math.max(1, bufCap));
  const refBuf = createBuildingInstanceBuffer(Math.max(1, bufCap));
  gotBuf.enclosed.fill(1);
  refBuf.enclosed.fill(1);
  const gotOut = emptyEval();
  const refOut = emptyEval();

  evaluateEnclosedShelterInto(gotParts, circumferenceM, gotBuf, gotOut);
  evaluateOracleInto(refParts, circumferenceM, refBuf, refOut);

  expect(gotOut, `${label}: eval`).toEqual(refOut);
  expect(
    gotParts.map((p) => p?.enclosed),
    `${label}: part.enclosed`,
  ).toEqual(refParts.map((p) => p?.enclosed));
  expect(Buffer.compare(gotBuf.enclosed, refBuf.enclosed), `${label}: buf.enclosed`).toBe(0);
  return gotOut;
}

describe('sim/building O(N) stamped toroidal spatial-hash shelter solver', () => {
  it('matches the brute-force oracle across seam wraps, Great rings, corrupt #2216 parts, tie-breaks, and N > 1024', () => {
    const lastTile = SMALL_C / TILE_BASE_M - 1;

    // 1. Open beacon elsewhere + enclosed seam shelter (triggers both direct scan & hash paths).
    const seamBase: BuildingPartRecord[] = [
      makePart(1, 'shelter-beacon', 4, 10, 0, 0),
      makePart(2, 'stone-wall', 4, 12, 0, 0),
      makePart(3, 'stone-wall', lastTile, 62, 0, 0),
      makePart(4, 'stone-wall', 0, 2, 0, 0),
      makePart(5, 'timber-beam', 0, 0, 2.5, 0),
      makePart(6, 'roof-slate', lastTile, 63, 0, 3),
      makePart(7, 'shelter-beacon', 0, 0.5, 0, 0),
    ];
    expect(assertMatchesOracle('seam-direct', seamBase, SMALL_C).sheltered).toBe(true);

    // Pad past DIRECT_SCAN_THRESHOLD so the spatial-hash path executes on the exact same seam shelter.
    const seamHashed = [...seamBase];
    for (let k = 0; k < 24; k++) {
      seamHashed.push(makePart(100 + k, 'stone-wall', 100 + k * 3, 12, k * 5, 0));
    }
    expect(assertMatchesOracle('seam-hashed', seamHashed, SMALL_C).sheltered).toBe(true);

    // 2. Great-ring roof-slate fallback with corrupt #2216 parts, out-of-range coords, NaN, & null slots.
    const corruptBase: BuildingPartRecord[] = [
      makePart(10, 'stone-wall', 5000, 12, 0, 0),
      makePart(11, 'alloy-strut', 5000, 8, 0, 0),
      makePart(12, 'timber-beam', 5000, 10, 2, 0),
      makePart(13, 'roof-slate', 5000, 10, 0, 2.5),
      {
        ...makePart(14, 'stone-wall', 5000, 10.5, 0, 1),
        kind: 'constructor' as never,
        kindId: 99,
      },
      makePart(15, 'stone-wall', 1e16, 0, 0, 0),
      makePart(16, 'stone-wall', 5000, Number.NaN, 0, 0),
      makePart(17, 'stone-wall', 5000, 10, Number.POSITIVE_INFINITY, 0),
      ...Array.from({ length: 24 }, (_, k) => makePart(200 + k, 'stone-wall', 10 + k * 4, 0, 0, 0)),
    ];
    expect(assertMatchesOracle('great-corrupt-hashed', corruptBase, GREAT_C).sheltered).toBe(true);

    // 3. Unsheltered bestWalls/bestRoofs tie-break (strict `>` keeps first best).
    const tieBreak: BuildingPartRecord[] = [
      makePart(20, 'roof-slate', 2, 0, 0, 2),
      makePart(21, 'stone-wall', 2, 2, 0, 0),
      makePart(22, 'roof-slate', 8, 0, 0, 2),
      makePart(23, 'stone-wall', 8, 2, 0, 0),
      makePart(24, 'stone-wall', 8, -2, 0, 0),
      ...Array.from({ length: 24 }, (_, k) =>
        makePart(300 + k, 'timber-beam', 40 + k * 2, 0, 0, 0),
      ),
    ];
    const tieRes = assertMatchesOracle('unsheltered-tie', tieBreak, SMALL_C);
    expect(tieRes.sheltered).toBe(false);
    expect(tieRes.wallCount).toBe(2);
    expect(tieRes.roofCount).toBe(1);

    // 4. Over 1,024 parts (unbounded O(N) spatial hash, zero 1024-part truncation cliff).
    const bigC = ringSpecFromName('building-big', presets.great).spec.circumferenceM;
    const bigParts: BuildingPartRecord[] = [];
    for (let i = 0; i < 1100; i++) {
      bigParts.push(makePart(i + 1, 'stone-wall', i * 2, 0, 0, 0));
    }
    bigParts[1050] = makePart(1051, 'stone-wall', 20_000, 12, 0, 0);
    bigParts[1051] = makePart(1052, 'stone-wall', 20_000, 8, 0, 0);
    bigParts[1052] = makePart(1053, 'timber-beam', 20_000, 10, 2, 0);
    bigParts[1053] = makePart(1054, 'roof-slate', 20_000, 10, 0, 2.5);
    expect(assertMatchesOracle('over-1024-parts', bigParts, bigC).sheltered).toBe(true);
  });

  it('prevents double-counting under deliberate hash bucket collisions and handles non-quantized, fractional, tiny, and boundary-exact rings', () => {
    // Deliberate 2048-bucket hash collision: `(cs + 2048) * 73856093 === cs * 73856093 (mod 2048)`.
    // Place two incomplete clusters in colliding buckets + an exact 8.0m / 6.5m boundary cluster.
    const colliding: BuildingPartRecord[] = [];
    let id = 1;
    for (let c = 0; c < 6; c++) {
      // Shift by 512 tiles (= 2048 cells of 16 m) so every cluster hashes to the exact same slot!
      const ts0 = 10 + c * 512;
      colliding.push(makePart(id++, 'roof-slate', ts0, 4, 0, 2));
      colliding.push(makePart(id++, 'stone-wall', ts0, 6, 0, 0));
      colliding.push(makePart(id++, 'stone-wall', ts0, 2, 0, 0));
      colliding.push(makePart(id++, 'timber-beam', ts0, 4, 2, 0));
      colliding.push(makePart(id++, 'stone-wall', ts0, 4, 100, 0));
    }
    // Without exact (cellS, cellU) collision filtering, walls from colliding buckets would bleed together.
    assertMatchesOracle('hash-collision-isolation', colliding, SMALL_C);

    // Exact boundary distances: ds^2 + du^2 === 64.0 vs 64.0001 and |dh| === 6.5 vs 6.5001.
    const boundary: BuildingPartRecord[] = [
      makePart(1, 'shelter-beacon', 5, 16.0, 0, 10),
      makePart(2, 'stone-wall', 5, 24.0, 0, 10), // ds = +8.0 exact (inside)
      makePart(3, 'stone-wall', 5, 8.0, 0, 16.5), // ds = -8.0, dh = +6.5 exact (inside)
      makePart(4, 'timber-beam', 5, 16.0, 8.0, 3.5), // du = +8.0, dh = -6.5 exact (inside)
      makePart(5, 'roof-slate', 5, 16.0, -8.0, 10), // du = -8.0 exact (inside)
      makePart(6, 'stone-wall', 5, 24.001, 0, 10), // outside rMax
      makePart(7, 'stone-wall', 5, 16.0, 0, 16.501), // outside dh
      ...Array.from({ length: 24 }, (_, k) => makePart(50 + k, 'stone-wall', 20 + k * 2, 0, 0, 0)),
    ];
    const bRes = assertMatchesOracle('exact-8m-6.5m-boundary', boundary, SMALL_C);
    expect(bRes.sheltered).toBe(true);
    expect(bRes.wallCount).toBe(3);
    expect(bRes.roofCount).toBe(1);

    // Fractional ts0, negative s, s >= 64, tiny degenerate rings (C < 48 m), and non-quantized C.
    for (const C of [12, 24, 47.5, 48.0, 100.3, 317.7, 1024.5, SMALL_C]) {
      const tricky: BuildingPartRecord[] = [
        makePart(1, 'shelter-beacon', 0.25, -2.5, -16.0, 5),
        makePart(2, 'stone-wall', -0.75, 65.5, -16.0, 5),
        makePart(3, 'stone-wall', 0.25, -4.5, -16.0, 5),
        makePart(4, 'timber-beam', 0.25, -2.5, -13.0, 5),
        makePart(5, 'roof-slate', 0.25, -2.5, -16.0, 7.5),
        ...Array.from({ length: 24 }, (_, k) =>
          makePart(100 + k, 'stone-wall', k * 1.37 - 4.2, k * 7.5 - 30, (k % 9) * 11 - 40, k % 5),
        ),
      ];
      assertMatchesOracle(`arbitrary-C=${C}`, tricky, C);
    }

    // Removing the last anchor must also clear both the record and instance flags.
    const wall = makePart(1, 'stone-wall', 0, 0, 0, 0);
    wall.enclosed = true;
    assertMatchesOracle('no remaining anchor', [wall], SMALL_C);

    // Invalid circumference & empty inputs clear previous enclosed state cleanly.
    const clearedPart = makePart(1, 'roof-slate', 0, 0, 0, 0);
    clearedPart.enclosed = true;
    const cleared = [clearedPart];
    assertMatchesOracle('invalid-C=0', cleared, 0);
    assertMatchesOracle('invalid-C=NaN', cleared, Number.NaN);
    assertMatchesOracle('empty-parts', [], SMALL_C);
  });

  it('matches the brute-force oracle across 60 seeded randomized rings and clustered part clouds', () => {
    let rng = 0x5376_6652;
    const nextU32 = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng;
    };
    const nextUnit = () => nextU32() / 4294967296;
    const kinds: readonly BuildingPartKind[] = [
      'timber-beam',
      'stone-wall',
      'roof-slate',
      'alloy-strut',
      'shelter-beacon',
    ];
    const bishopC = ringSpecFromName('fuzz-bishop', presets.bishop).spec.circumferenceM;
    const circumferences = [36, 96.5, 256, 1024, SMALL_C, bishopC, GREAT_C];

    for (let trial = 0; trial < 60; trial++) {
      const C = circumferences[trial % circumferences.length] ?? SMALL_C;
      const tiles = C / TILE_BASE_M;
      const n = 5 + (nextU32() % 75);
      const clusters = 1 + (nextU32() % 5);
      const clusterTs0: number[] = [];
      const clusterU: number[] = [];
      for (let c = 0; c < clusters; c++) {
        // Exercise seam-adjacent tiles (0 and tiles-1) frequently.
        const t =
          c === 0
            ? Math.max(0, Math.floor(tiles) - 1)
            : c === 1
              ? 0
              : Math.floor(nextUnit() * Math.min(tiles, 1_000_000));
        clusterTs0.push(t);
        clusterU.push((nextUnit() - 0.5) * 400);
      }

      const parts: BuildingPartRecord[] = [];
      for (let i = 0; i < n; i++) {
        const cl = i % clusters;
        const kind = kinds[nextU32() % kinds.length] ?? 'stone-wall';
        const sOffset = (nextUnit() - 0.5) * 20;
        const rawS = cl === 0 ? 63 + sOffset : 1 + sOffset;
        const u = (clusterU[cl] ?? 0) + (nextUnit() - 0.5) * 18;
        const h = (nextUnit() - 0.5) * 14;
        parts.push(makePart(i + 1, kind, clusterTs0[cl] ?? 0, rawS, u, h));
      }
      assertMatchesOracle(`fuzz-${trial}-C=${C}-N=${n}`, parts, C);
    }
  });

  it('meets Rule-9 10x CPU budgets for N = 128, 512, and 1,024 parts', async () => {
    for (const N of [128, 512, 1024] as const) {
      const parts: BuildingPartRecord[] = [];
      for (let i = 0; i < N; i++) {
        const kind: BuildingPartKind =
          i % 32 === 0 ? 'shelter-beacon' : i % 8 === 0 ? 'roof-slate' : 'stone-wall';
        parts.push(makePart(i + 1, kind, i * 2, (i % 7) * 4, (i % 5) * 3, (i % 3) * 1.5));
      }
      const buf = createBuildingInstanceBuffer(N);
      const out = emptyEval();
      const budget = await measureBudget(
        () => {
          evaluateEnclosedShelterInto(parts, GREAT_C, buf, out);
        },
        { rounds: 5, warmups: 2, pauseMs: 10 },
      );
      // Real budget: <= 0.10 ms for 1,024 parts (Rule-9 10x ceiling = 1.0 ms).
      expect(budget.normalisedMs, `N=${N} shelter grid exceeded Rule-9 ceiling`).toBeLessThan(1.0);
    }
  });
});
