// Geometric curvature metric + zero-alloc curvature-biased CDLOD post-selection refinement (#5857).
// Coarsens 4 flat sibling tiles (`L -> L + 1`) to keep plains/oceans cheap, and refines curved
// mountain ridge leaves (`L -> 4*(L - 1)`) for sharper mid-distance and horizon silhouettes while
// strictly preserving 2:1 quadtree balance, s-wrap continuity, maxTiles caps, and zero T-junctions.
import {
  floorMod,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_LEVELS,
  tileEdgeM,
  tilesAround,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';

/** Minimal tile shape matching `SelectedTile` without importing `select.ts` circularly. */
interface CurvatureTileSlot {
  key: { level: number; ts: number; tu: number };
  morph: number;
  morphStart: number;
  morphEnd: number;
  distanceM: number;
  screenPx: number;
  viewDot?: number;
}

interface CurvatureSelectionInput {
  readonly ring: { readonly circumferenceM: number; readonly widthM: number };
  readonly cam: {
    readonly ts0: number;
    readonly s: number;
    readonly u: number;
    readonly h: number;
  };
  readonly yaw: number;
  readonly pitch: number;
  readonly refH: number;
  readonly baseLodC: number;
  readonly morphStartRatio: number;
  readonly focalPx: number;
  readonly maxLevel: number;
  readonly cap: number;
  readonly tileCurvature: (level: number, ts: number, tu: number) => number | null;
}

const FLAT_MERGE_MAX_ERR_M = 0.24;
const FLAT_MERGE_MAX_SCREEN_PX = 0.45;
const FLAT_MERGE_MIN_DIST_FACTOR = 1.72;
const RIDGE_MIN_ERR_M = 1.25;
const RIDGE_MIN_SCREEN_PX = 0.65;
const RIDGE_SPLIT_RATIO = 0.68;
const MAX_RIDGE_SPLITS_PER_FRAME = 16;

/**
 * Computes the maximum geometric deviation (m) between the 65x65 fine height grid (`67x67` with
 * 1-texel apron) and its stride-2 33x33 coarse triangulation. Runs once per uploaded tile.
 */
export function computeTileGeometricCurvatureM(
  heights: Float32Array,
  minH = Number.NEGATIVE_INFINITY,
  maxH = Number.POSITIVE_INFINITY,
): number {
  if (Number.isFinite(minH) && Number.isFinite(maxH) && maxH - minH < 0.08) {
    return 0;
  }
  const stride = TILE_HEIGHT_SAMPLES;
  if (heights.length < stride * stride) return 0;

  let maxErr = 0;
  for (let gy = 0; gy < 64; gy += 2) {
    const r0 = (gy + 1) * stride + 1;
    const r1 = (gy + 2) * stride + 1;
    const r2 = (gy + 3) * stride + 1;
    for (let gx = 0; gx < 64; gx += 2) {
      const h00 = heights[r0 + gx] as number;
      const h20 = heights[r0 + gx + 2] as number;
      const h02 = heights[r2 + gx] as number;
      const h22 = heights[r2 + gx + 2] as number;

      const ex = Math.abs((heights[r0 + gx + 1] as number) - 0.5 * (h00 + h20));
      const ey = Math.abs((heights[r1 + gx] as number) - 0.5 * (h00 + h02));
      const ed = Math.abs((heights[r1 + gx + 1] as number) - 0.5 * (h00 + h22));
      const m = Math.max(ex, ey, ed);
      if (m > maxErr) maxErr = m;
    }
  }
  return Number.isFinite(maxErr) ? maxErr : 0;
}

/** Pre-allocated scratch buffers for zero-allocation per-frame curvature CDLOD adjustment. */
export class CurvatureBiasScratch {
  readonly byLevel: Map<number, Map<number, number>>[] = Array.from(
    { length: TILE_LEVELS },
    () => new Map<number, Map<number, number>>(),
  );
  readonly tileActive = new Uint8Array(8192);
  readonly splitIdx = new Int32Array(128);
  readonly splitScore = new Float64Array(128);

  indexTiles(tiles: readonly CurvatureTileSlot[], count: number): void {
    for (let l = 0; l < this.byLevel.length; l++) {
      const lvlMap = this.byLevel[l] as Map<number, Map<number, number>>;
      for (const row of lvlMap.values()) row.clear();
    }
    for (let i = 0; i < count; i++) {
      this.tileActive[i] = 1;
      const t = tiles[i] as CurvatureTileSlot;
      const lvlMap = this.byLevel[t.key.level];
      if (!lvlMap) continue;
      let row = lvlMap.get(t.key.tu);
      if (!row) {
        row = new Map<number, number>();
        lvlMap.set(t.key.tu, row);
      }
      row.set(t.key.ts, i);
    }
  }

  lookup(level: number, ts: number, tu: number): number {
    const lvlMap = this.byLevel[level];
    if (!lvlMap) return -1;
    const idx = lvlMap.get(tu)?.get(ts) ?? -1;
    return idx >= 0 && this.tileActive[idx] === 1 ? idx : -1;
  }

  setCoord(level: number, ts: number, tu: number, idx: number): void {
    this.tileActive[idx] = 1;
    const lvlMap = this.byLevel[level];
    if (!lvlMap) return;
    let row = lvlMap.get(tu);
    if (!row) {
      row = new Map<number, number>();
      lvlMap.set(tu, row);
    }
    row.set(ts, idx);
  }
}

const _defaultCurvScratch = new CurvatureBiasScratch();

function tileMetrics(
  input: CurvatureSelectionInput,
  level: number,
  ts: number,
  tu: number,
  dz: number,
  fwdX: number,
  fwdY: number,
  fwdZ: number,
): {
  readonly minDist: number;
  readonly maxCornerDist: number;
  readonly edgeM: number;
  readonly viewDot: number;
  readonly screenPx: number;
} {
  const { cam, ring, focalPx } = input;
  const C = ring.circumferenceM;
  const edgeM = tileEdgeM(level);
  const scale0 = 1 << level;
  const tileTs0 = ts * scale0;
  const centerTs0 = level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
  const centerS = level === 0 ? TILE_BASE_M * 0.5 : 0;
  const dsCenter = deltaAlong(cam.ts0, cam.s, centerTs0, centerS, C);
  const halfEdge = edgeM * 0.5;
  const ds0 = dsCenter - halfEdge;
  const ds1 = dsCenter + halfEdge;
  const du0 = tu * edgeM - cam.u;
  const du1 = du0 + edgeM;
  const clampS = ds0 > 0 ? ds0 : Math.min(0, ds1);
  const clampU = du0 > 0 ? du0 : Math.min(0, du1);
  const minDist = Math.hypot(clampS, clampU, dz);
  const maxS = Math.abs(ds0) > Math.abs(ds1) ? ds0 : ds1;
  const maxU = Math.abs(du0) > Math.abs(du1) ? du0 : du1;
  const maxCornerDist = Math.hypot(maxS, maxU, dz);
  const viewDot =
    clampS === 0 && clampU === 0
      ? 1
      : Math.max(
          -1,
          Math.min(1, (clampS * fwdX + clampU * fwdY - dz * fwdZ) / Math.max(1e-6, minDist)),
        );
  const screenPx = (edgeM * focalPx) / Math.max(1, minDist);
  return { minDist, maxCornerDist, edgeM, viewDot, screenPx };
}

function hasFinerNeighborForChild(
  scratch: CurvatureBiasScratch,
  level: number,
  ts: number,
  tu: number,
  C: number,
): boolean {
  if (level <= 0) return false;
  const childLevel = level - 1;
  const nChild = tilesAround(childLevel, C);
  const cts = ts * 2;
  const ctu = tu * 2;
  // Check the 4 outer edges (2 sub-edges each at childLevel).
  const wTs = floorMod(cts - 1, nChild);
  const eTs = floorMod(cts + 2, nChild);
  return (
    scratch.lookup(childLevel, wTs, ctu) >= 0 ||
    scratch.lookup(childLevel, wTs, ctu + 1) >= 0 ||
    scratch.lookup(childLevel, eTs, ctu) >= 0 ||
    scratch.lookup(childLevel, eTs, ctu + 1) >= 0 ||
    scratch.lookup(childLevel, cts, ctu - 1) >= 0 ||
    scratch.lookup(childLevel, cts + 1, ctu - 1) >= 0 ||
    scratch.lookup(childLevel, cts, ctu + 2) >= 0 ||
    scratch.lookup(childLevel, cts + 1, ctu + 2) >= 0
  );
}

function hasCoarserNeighbor(
  scratch: CurvatureBiasScratch,
  level: number,
  ts: number,
  tu: number,
  C: number,
  maxLevel: number,
): boolean {
  if (level >= maxLevel) return false;
  const pLevel = level + 1;
  const nParent = tilesAround(pLevel, C);
  const pTs = Math.floor(ts / 2);
  const pTu = Math.floor(tu / 2);
  const leftTs = floorMod(pTs - 1, nParent);
  const rightTs = floorMod(pTs + 1, nParent);
  const tsOdd = floorMod(ts, 2);
  const tuOdd = floorMod(tu, 2);
  if (tsOdd === 0 && scratch.lookup(pLevel, leftTs, pTu) >= 0) return true;
  if (tsOdd === 1 && scratch.lookup(pLevel, rightTs, pTu) >= 0) return true;
  if (tuOdd === 0 && scratch.lookup(pLevel, pTs, pTu - 1) >= 0) return true;
  if (tuOdd === 1 && scratch.lookup(pLevel, pTs, pTu + 1) >= 0) return true;
  return false;
}

function isFlatSibling(
  input: CurvatureSelectionInput,
  work: CurvatureBiasScratch,
  sib: CurvatureTileSlot,
  level: number,
  pMinDist: number,
): boolean {
  const errM = input.tileCurvature(level, sib.key.ts, sib.key.tu);
  if (errM === null || errM > FLAT_MERGE_MAX_ERR_M) return false;
  if ((errM * input.focalPx) / Math.max(1, pMinDist) > FLAT_MERGE_MAX_SCREEN_PX) return false;
  return !hasFinerNeighborForChild(work, level, sib.key.ts, sib.key.tu, input.ring.circumferenceM);
}

function hasBlockingFinerNeighbor(
  work: CurvatureBiasScratch,
  tiles: CurvatureTileSlot[],
  level: number,
  ots: number,
  otu: number,
  C: number,
  pMinDist: number,
): boolean {
  const nbIdx = work.lookup(level, ots, otu);
  return (
    nbIdx >= 0 &&
    hasFinerNeighborForChild(work, level, ots, otu, C) &&
    pMinDist < (tiles[nbIdx] as CurvatureTileSlot).morphEnd
  );
}

function isQuadSafeToMerge(
  input: CurvatureSelectionInput,
  work: CurvatureBiasScratch,
  tiles: CurvatureTileSlot[],
  t: CurvatureTileSlot,
  t10: CurvatureTileSlot,
  t01: CurvatureTileSlot,
  t11: CurvatureTileSlot,
  level: number,
  ts1: number,
  pMinDist: number,
): boolean {
  if (
    !isFlatSibling(input, work, t, level, pMinDist) ||
    !isFlatSibling(input, work, t10, level, pMinDist) ||
    !isFlatSibling(input, work, t01, level, pMinDist) ||
    !isFlatSibling(input, work, t11, level, pMinDist)
  ) {
    return false;
  }
  const C = input.ring.circumferenceM;
  const nAtL = tilesAround(level, C);
  const tsPrev = floorMod(t.key.ts - 1, nAtL);
  const tsNext2 = floorMod(t.key.ts + 2, nAtL);
  return !(
    hasBlockingFinerNeighbor(work, tiles, level, tsPrev, t.key.tu, C, pMinDist) ||
    hasBlockingFinerNeighbor(work, tiles, level, tsPrev, t.key.tu + 1, C, pMinDist) ||
    hasBlockingFinerNeighbor(work, tiles, level, tsNext2, t.key.tu, C, pMinDist) ||
    hasBlockingFinerNeighbor(work, tiles, level, tsNext2, t.key.tu + 1, C, pMinDist) ||
    hasBlockingFinerNeighbor(work, tiles, level, t.key.ts, t.key.tu - 1, C, pMinDist) ||
    hasBlockingFinerNeighbor(work, tiles, level, ts1, t.key.tu - 1, C, pMinDist) ||
    hasBlockingFinerNeighbor(work, tiles, level, t.key.ts, t.key.tu + 2, C, pMinDist) ||
    hasBlockingFinerNeighbor(work, tiles, level, ts1, t.key.tu + 2, C, pMinDist)
  );
}

function writeTileSlot(
  slot: CurvatureTileSlot,
  level: number,
  ts: number,
  tu: number,
  minDist: number,
  morphStart: number,
  morphEnd: number,
  screenPx: number,
  viewDot: number,
): void {
  slot.key.level = level;
  slot.key.ts = ts;
  slot.key.tu = tu;
  slot.morphStart = morphStart;
  slot.morphEnd = morphEnd;
  slot.morph = Math.max(
    0,
    Math.min(1, (minDist - morphStart) / Math.max(1e-6, morphEnd - morphStart)),
  );
  slot.distanceM = minDist;
  slot.screenPx = screenPx;
  slot.viewDot = viewDot;
}

function allocSlot(tiles: CurvatureTileSlot[], idx: number): CurvatureTileSlot {
  let slot = tiles[idx];
  if (!slot) {
    slot = {
      key: { level: 0, ts: 0, tu: 0 },
      morph: 0,
      morphStart: 0,
      morphEnd: 0,
      distanceM: 0,
      screenPx: 0,
      viewDot: 1,
    };
    tiles[idx] = slot;
  }
  return slot;
}

/**
 * Applies curvature-biased CDLOD coarsening (flat plains/oceans) and ridge refinement to
 * `scratch.tiles[0..count-1]` in place while preserving 2:1 balance, caps, and zero T-junctions.
 */
export function applyCurvatureBiasInto(
  input: CurvatureSelectionInput,
  tiles: CurvatureTileSlot[],
  initialCount: number,
  work: CurvatureBiasScratch = _defaultCurvScratch,
): number {
  if (initialCount <= 0 || initialCount >= work.tileActive.length) return initialCount;

  const { ring, cam, yaw, pitch, baseLodC, morphStartRatio, focalPx, maxLevel, cap } = input;
  const C = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const dz = cam.h - input.refH;
  const cp = Math.cos(pitch);
  const fwdX = cp * Math.cos(yaw);
  const fwdY = cp * Math.sin(yaw);
  const fwdZ = Math.sin(pitch);

  work.indexTiles(tiles, initialCount);
  let totalWrite = initialCount;
  let activeCount = initialCount;
  let mergesDone = 0;

  // Pass 1: Merge 4 flat sibling tiles (`L -> L + 1`) when safe & flat in screen space.
  for (let i = 0; i < initialCount; i++) {
    if (work.tileActive[i] !== 1) continue;
    const t = tiles[i] as CurvatureTileSlot;
    const level = t.key.level;
    if (level >= maxLevel) continue;
    // Process canonical (even ts, even tu) sibling anchor only once.
    if (floorMod(t.key.ts, 2) !== 0 || floorMod(t.key.tu, 2) !== 0) continue;

    const pTs = Math.floor(t.key.ts / 2);
    const pTu = Math.floor(t.key.tu / 2);
    const nAroundL = tilesAround(level, C);
    const ts1 = floorMod(t.key.ts + 1, nAroundL);
    const s10 = work.lookup(level, ts1, t.key.tu);
    const s01 = work.lookup(level, t.key.ts, t.key.tu + 1);
    const s11 = work.lookup(level, ts1, t.key.tu + 1);
    if (s10 < 0 || s01 < 0 || s11 < 0) continue;

    const pEdge = tileEdgeM(level + 1);
    const pu0 = pTu * pEdge;
    if (pu0 < -halfW || pu0 + pEdge > halfW) continue;

    const m = tileMetrics(input, level + 1, pTs, pTu, dz, fwdX, fwdY, fwdZ);
    if (m.minDist < FLAT_MERGE_MIN_DIST_FACTOR * pEdge) continue;

    const t10 = tiles[s10] as CurvatureTileSlot;
    const t01 = tiles[s01] as CurvatureTileSlot;
    const t11 = tiles[s11] as CurvatureTileSlot;
    if (
      totalWrite >= work.tileActive.length ||
      !isQuadSafeToMerge(input, work, tiles, t, t10, t01, t11, level, ts1, m.minDist)
    ) {
      continue;
    }

    // Deactivate siblings immediately so outer neighbors stay consistent during Pass 1.
    work.tileActive[i] = 0;
    work.tileActive[s10] = 0;
    work.tileActive[s01] = 0;
    work.tileActive[s11] = 0;
    const pSlot = allocSlot(tiles, totalWrite);
    const pMorphEnd = baseLodC * pEdge;
    writeTileSlot(
      pSlot,
      level + 1,
      pTs,
      pTu,
      m.minDist,
      morphStartRatio * pMorphEnd,
      pMorphEnd,
      m.screenPx,
      m.viewDot,
    );
    work.setCoord(level + 1, pTs, pTu, totalWrite);
    totalWrite++;
    activeCount -= 3;
    mergesDone++;
  }

  // Pass 2: Refine curved far ridge leaves (`level >= 2`, `L -> 4 * (L - 1)`) using only tile
  // headroom saved by flat merges so total active tile count and close prepass vertices never grow.
  let candCount = 0;
  const maxSplits = Math.min(MAX_RIDGE_SPLITS_PER_FRAME, mergesDone);
  if (maxSplits > 0) {
    for (let i = 0; i < totalWrite; i++) {
      if (work.tileActive[i] !== 1) continue;
      const t = tiles[i] as CurvatureTileSlot;
      const level = t.key.level;
      if (level < 2) continue;
      if ((t.viewDot ?? 1) < -0.1) continue;
      const edgeM = tileEdgeM(level);
      if (t.distanceM > RIDGE_SPLIT_RATIO * baseLodC * edgeM) continue;

      const errM = input.tileCurvature(level, t.key.ts, t.key.tu);
      if (errM === null || errM < RIDGE_MIN_ERR_M) continue;
      const errPx = (errM * focalPx) / Math.max(1, t.distanceM);
      if (errPx < RIDGE_MIN_SCREEN_PX) continue;
      if (hasCoarserNeighbor(work, level, t.key.ts, t.key.tu, C, maxLevel)) continue;

      if (candCount < work.splitIdx.length) {
        work.splitIdx[candCount] = i;
        work.splitScore[candCount] = errPx;
        candCount++;
      }
    }
  }

  // Sort candidates descending by screen-space curvature error (insertion sort, <= 128 items).
  for (let i = 1; i < candCount; i++) {
    const idx = work.splitIdx[i] as number;
    const sc = work.splitScore[i] as number;
    let j = i - 1;
    while (j >= 0 && (work.splitScore[j] as number) < sc) {
      work.splitIdx[j + 1] = work.splitIdx[j] as number;
      work.splitScore[j + 1] = work.splitScore[j] as number;
      j--;
    }
    work.splitIdx[j + 1] = idx;
    work.splitScore[j + 1] = sc;
  }

  let splitsDone = 0;
  const maxActiveWithSplit = Math.min(cap, initialCount);
  for (let c = 0; c < candCount && splitsDone < maxSplits; c++) {
    if (activeCount + 3 > maxActiveWithSplit || totalWrite + 4 >= work.tileActive.length) break;
    const idx = work.splitIdx[c] as number;
    if (work.tileActive[idx] !== 1) continue;
    const t = tiles[idx] as CurvatureTileSlot;
    const level = t.key.level;
    if (hasCoarserNeighbor(work, level, t.key.ts, t.key.tu, C, maxLevel)) continue;

    const cLevel = level - 1;
    const cEdge = tileEdgeM(cLevel);
    const cts = t.key.ts * 2;
    const ctu = t.key.tu * 2;
    // Ensure splitting keeps every child's farthest corner <= every adjacent L neighbor's morphStart.
    const nAtL = tilesAround(level, C);
    let minAdjLMorphStart = Number.POSITIVE_INFINITY;
    const nbW = work.lookup(level, floorMod(t.key.ts - 1, nAtL), t.key.tu);
    if (nbW >= 0)
      minAdjLMorphStart = Math.min(minAdjLMorphStart, (tiles[nbW] as CurvatureTileSlot).morphStart);
    const nbE = work.lookup(level, floorMod(t.key.ts + 1, nAtL), t.key.tu);
    if (nbE >= 0)
      minAdjLMorphStart = Math.min(minAdjLMorphStart, (tiles[nbE] as CurvatureTileSlot).morphStart);
    const nbS = work.lookup(level, t.key.ts, t.key.tu - 1);
    if (nbS >= 0)
      minAdjLMorphStart = Math.min(minAdjLMorphStart, (tiles[nbS] as CurvatureTileSlot).morphStart);
    const nbN = work.lookup(level, t.key.ts, t.key.tu + 1);
    if (nbN >= 0)
      minAdjLMorphStart = Math.min(minAdjLMorphStart, (tiles[nbN] as CurvatureTileSlot).morphStart);
    const parentMetrics = tileMetrics(input, level, t.key.ts, t.key.tu, dz, fwdX, fwdY, fwdZ);
    if (parentMetrics.maxCornerDist > minAdjLMorphStart) {
      continue;
    }
    work.tileActive[idx] = 0;

    for (let du = 0; du < 2; du++) {
      const ntu = ctu + du;
      const u0 = ntu * cEdge;
      if (u0 + cEdge <= -halfW || u0 >= halfW) continue;
      for (let ds = 0; ds < 2; ds++) {
        const nts = cts + ds;
        const m = tileMetrics(input, cLevel, nts, ntu, dz, fwdX, fwdY, fwdZ);
        const cSlot = allocSlot(tiles, totalWrite);
        const cMorphEnd = baseLodC * cEdge;
        writeTileSlot(
          cSlot,
          cLevel,
          nts,
          ntu,
          m.minDist,
          morphStartRatio * cMorphEnd,
          cMorphEnd,
          m.screenPx,
          m.viewDot,
        );
        work.setCoord(cLevel, nts, ntu, totalWrite);
        totalWrite++;
        activeCount++;
      }
    }
    activeCount--;
    splitsDone++;
  }

  // Pass 3a: Clamp fine.morphEnd <= adjacentCoarse.distanceM while `work` indices are immutable,
  // so every modified L / L+1 boundary retains exact morph == 1.0 (zero T-junctions).
  for (let i = 0; i < totalWrite; i++) {
    if (work.tileActive[i] !== 1) continue;
    const t = tiles[i] as CurvatureTileSlot;
    const level = t.key.level;
    if (level >= maxLevel) continue;
    const pLevel = level + 1;
    const nParent = tilesAround(pLevel, C);
    const pTs = Math.floor(t.key.ts / 2);
    const pTu = Math.floor(t.key.tu / 2);
    let minCoarseDist = t.morphEnd;
    const tsOdd = floorMod(t.key.ts, 2);
    const tuOdd = floorMod(t.key.tu, 2);
    const c0 = tsOdd === 0 ? work.lookup(pLevel, floorMod(pTs - 1, nParent), pTu) : -1;
    if (c0 >= 0)
      minCoarseDist = Math.min(minCoarseDist, (tiles[c0] as CurvatureTileSlot).distanceM);
    const c1 = tsOdd === 1 ? work.lookup(pLevel, floorMod(pTs + 1, nParent), pTu) : -1;
    if (c1 >= 0)
      minCoarseDist = Math.min(minCoarseDist, (tiles[c1] as CurvatureTileSlot).distanceM);
    const c2 = tuOdd === 0 ? work.lookup(pLevel, pTs, pTu - 1) : -1;
    if (c2 >= 0)
      minCoarseDist = Math.min(minCoarseDist, (tiles[c2] as CurvatureTileSlot).distanceM);
    const c3 = tuOdd === 1 ? work.lookup(pLevel, pTs, pTu + 1) : -1;
    if (c3 >= 0)
      minCoarseDist = Math.min(minCoarseDist, (tiles[c3] as CurvatureTileSlot).distanceM);
    if (minCoarseDist < t.morphEnd) {
      t.morphEnd = minCoarseDist;
      t.morphStart = morphStartRatio * minCoarseDist;
      t.morph = Math.max(
        0,
        Math.min(1, (t.distanceM - t.morphStart) / Math.max(1e-6, t.morphEnd - t.morphStart)),
      );
    }
  }

  // Pass 3b: Compact active tiles cleanly without aliasing.
  let outCount = 0;
  for (let i = 0; i < totalWrite; i++) {
    if (work.tileActive[i] !== 1) continue;
    if (outCount !== i) {
      const t = tiles[i] as CurvatureTileSlot;
      const dst = allocSlot(tiles, outCount);
      writeTileSlot(
        dst,
        t.key.level,
        t.key.ts,
        t.key.tu,
        t.distanceM,
        t.morphStart,
        t.morphEnd,
        t.screenPx,
        t.viewDot ?? 1,
      );
    }
    outCount++;
  }
  return outCount;
}
