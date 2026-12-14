// Lakes as nodes of the drainage tree (design 35, "Lakes"): flat surfaces at the height of
// their outlet, and in closed basins lakes sized by evaporation (lower, and salty when dry).
import { DRY_RAIN_MM, SECONDS_PER_YEAR } from './province.ts';
import { type Build, CELL_IN, CELL_LAKE, downIndex } from './tree.ts';
import {
  createLakeOutlineScratch,
  keepFourConnectedWasm,
  terminalLakesWasm,
} from './wasm/index.ts';

/** Lake flag bits (`Lake.flags`). */
export const LAKE_SALTY = 1;
/** No outlet: water leaves only by evaporation. */
export const LAKE_CLOSED = 2;
/** Dry most of the time (an open lake in an arid province). */
export const LAKE_EPHEMERAL = 4;

/** A depression shallower than this is a flat in the river, not a lake. */
export const LAKE_MIN_DEPTH_M = 5;
/** ...and fewer cells than this is a pond the carve task may add, not a network lake. */
export const LAKE_MIN_CELLS = 3;
/**
 * Open lakes kept per province: the largest by volume, at least 2, plus one for every
 * `CELLS_PER_LAKE` cells of province. Smaller depressions are filled to their spill level (the
 * river runs across a flat; the carve task raises the ground to it): noise terrain has far
 * more pits than eroded land has lakes.
 */
export const CELLS_PER_LAKE = 1500;
/**
 * An open lake may cover at most this share of its province. Wider fills are broad flats in
 * the coarse ground (big lattice cells on large rings), not lakes: the river crosses them.
 */
export const MAX_LAKE_SHARE = 0.06;

export interface Lake {
  /** Surface height, metres above the datum. */
  readonly levelM: number;
  readonly areaM2: number;
  readonly maxDepthM: number;
  /** Cell the lake spills into, or -1 for a closed lake. */
  readonly outletCell: number;
  readonly cellCount: number;
  readonly flags: number;
  /** Outline, metres from the lattice origin: s0, u0, s1, u1, ... (counter-clockwise). */
  readonly polygon: Float32Array;
}

/** Evaporation from open water, metres a year: more where it rains less. */
export function evaporationM(rainMm: number): number {
  if (!Number.isFinite(rainMm)) return 2.2;
  const e = 2.2 - 0.0006 * rainMm;
  return e < 0.6 ? 0.6 : Math.min(e, 2.2);
}

/** Pure-TS reference path for `terminalLakes` (parity testing and `workerd` fallback). */
export function terminalLakesTs(b: Build): void {
  if (!b?.basins || b.basins.length === 0 || !Number.isSafeInteger(b.n) || b.n <= 0) return;
  const cellArea = b.cellM * b.cellM;
  if (!Number.isFinite(cellArea) || cellArea <= 0) return;
  const evap = evaporationM(b.node?.rainMm ?? 0);
  const pos = new Int32Array(b.n).fill(-1);
  for (const basin of b.basins) {
    const size = basin.end - basin.start;
    if (size <= 0 || basin.start < 0 || basin.end > b.order.length) continue;
    if (basin.seed < 0 || basin.seed >= b.n) continue;
    const rawQIn = b.q[basin.seed] as number;
    const qIn = Number.isFinite(rawQIn) && rawQIn > 0 ? rawQIn : 0;
    const rawTarget = Math.round((qIn * SECONDS_PER_YEAR) / evap / cellArea);
    const target = Number.isFinite(rawTarget) ? Math.min(Math.max(rawTarget, 1), size) : size;

    // The lake of size k is the first k cells the flood popped; its level is their highest.
    const prefMax = new Float64Array(size);
    for (let t = 0; t < size; t++) {
      const c = b.order[basin.start + t] as number;
      pos[c] = t;
      const l = b.level[c] as number;
      prefMax[t] = t === 0 ? l : Math.max(prefMax[t - 1] as number, l);
    }
    // Size k is ruled out when a cell outside it (position >= k) drains into it (downstream
    // position < k) and stands lower than the lake (level < prefMax[k - 1]). For one cell the
    // bad sizes are a run, because prefMax only grows: mark them with a difference array.
    const bad = new Int32Array(size + 2);
    for (let t = 1; t < size; t++) {
      const c = b.order[basin.start + t] as number;
      const d = downIndex(b, c);
      if (d < 0) continue;
      const pd = pos[d] as number;
      if (pd < 0 || pd >= t) continue;
      const lc = b.level[c] as number;
      // First k with prefMax[k - 1] > lc, by binary search over k in [pd + 1, t].
      let lo = pd + 1;
      let hi = t + 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if ((prefMax[mid - 1] as number) > lc) hi = mid;
        else lo = mid + 1;
      }
      if (lo <= t) {
        bad[lo] = (bad[lo] as number) + 1;
        bad[t + 1] = (bad[t + 1] as number) - 1;
      }
    }
    let k = 1;
    let run = 0;
    for (let kk = 1; kk <= target; kk++) {
      run += bad[kk] as number;
      if (run === 0 && (prefMax[kk - 1] as number) <= b.minInflowM) k = kk;
    }
    const level = prefMax[k - 1] as number;
    const id = b.lakeOutlet.length;
    b.lakeOutlet.push(-1);
    b.closedLakes.add(id);
    for (let t = 0; t < k; t++) {
      const c = b.order[basin.start + t] as number;
      b.level[c] = level;
      b.lakeRaw[c] = id;
    }
    for (let t = 0; t < size; t++) pos[b.order[basin.start + t] as number] = -1;
  }
}

/**
 * Closed basins hold a lake whose area balances inflow against evaporation: the lowest
 * cells reached from the basin's seed (the first ones the flood popped), all at the level of
 * the highest of them. Kept below every inflow crossing and every cell that drains into it.
 */
export function terminalLakes(b: Build): void {
  if (!b?.basins || b.basins.length === 0 || !Number.isSafeInteger(b.n) || b.n <= 0) return;
  const cellArea = b.cellM * b.cellM;
  if (!Number.isFinite(cellArea) || cellArea <= 0) return;
  const evap = evaporationM(b.node?.rainMm ?? 0);
  if (
    terminalLakesWasm(
      b.n,
      cellArea,
      evap,
      b.minInflowM,
      SECONDS_PER_YEAR,
      b.basins,
      b.order,
      b.level,
      b.q,
      (i) => downIndex(b, i),
      b.lakeRaw,
      b.lakeOutlet,
      b.closedLakes,
    )
  ) {
    return;
  }
  terminalLakesTs(b);
}

const EMPTY_POLYGON = new Float32Array(0);

/** Pure-TS reference path for `finishLakes` (parity testing and `workerd` fallback). */
export function finishLakesTs(
  b: Build,
  skipOutlines = false,
): { lakes: Lake[]; lakeIndex: Uint16Array } {
  return finishLakesImpl(b, false, skipOutlines);
}

/** Turn raw flood depressions and closed-basin lakes into lakes; mark their cells. */
export function finishLakes(
  b: Build,
  skipOutlines = false,
): { lakes: Lake[]; lakeIndex: Uint16Array } {
  return finishLakesImpl(b, true, skipOutlines);
}

const LAKE_SCRATCH = {
  head: new Int32Array(0),
  wetCount: new Int32Array(0),
  maxDepth: new Float64Array(0),
  next: new Int32Array(0),
  bfsTag: new Int32Array(0),
  bfsQueue: new Int32Array(0),
  bfsEpoch: 0,
};

function ensureLakeRawCapacity(minCap: number): void {
  const cur = LAKE_SCRATCH.head.length;
  if (cur >= minCap) return;
  let nextCap = cur > 0 ? cur : 64;
  while (nextCap < minCap) nextCap *= 2;
  const nextHead = new Int32Array(nextCap).fill(-1);
  nextHead.set(LAKE_SCRATCH.head);
  const nextCount = new Int32Array(nextCap);
  nextCount.set(LAKE_SCRATCH.wetCount);
  const nextMaxDepth = new Float64Array(nextCap);
  nextMaxDepth.set(LAKE_SCRATCH.maxDepth);
  LAKE_SCRATCH.head = nextHead;
  LAKE_SCRATCH.wetCount = nextCount;
  LAKE_SCRATCH.maxDepth = nextMaxDepth;
}

function finishLakesImpl(
  b: Build,
  useWasm: boolean,
  skipOutlines: boolean,
): { lakes: Lake[]; lakeIndex: Uint16Array } {
  if (!b || !Number.isSafeInteger(b.n) || b.n <= 0 || !Number.isInteger(b.nx) || b.nx <= 0) {
    return { lakes: [], lakeIndex: new Uint16Array(0) };
  }
  const n = b.n;
  const lakeIndex = new Uint16Array(n).fill(0xffff);
  if (LAKE_SCRATCH.next.length < n) {
    LAKE_SCRATCH.next = new Int32Array(n);
  }
  const next = LAKE_SCRATCH.next;
  const bFlags = b.flags;
  const lakeRaw = b.lakeRaw;
  const level = b.level;
  const ground = b.ground;
  const cellIn = CELL_IN;
  const cellLake = CELL_LAKE;
  const minCells = LAKE_MIN_CELLS;
  const minDepthM = LAKE_MIN_DEPTH_M;
  const maxLakeShare = MAX_LAKE_SHARE;
  const closedLakes = b.closedLakes;
  const hasClosed = closedLakes.size > 0;
  let head = LAKE_SCRATCH.head;
  let wetCount = LAKE_SCRATCH.wetCount;
  let rawMaxDepth = LAKE_SCRATCH.maxDepth;
  let headCap = head.length;
  let provinceCells = 0;
  let maxRaw = -1;

  // Iterate descending so prepending onto singly-linked lists preserves ascending cell order.
  for (let idx = n - 1; idx >= 0; idx--) {
    if (((bFlags[idx] as number) & cellIn) === 0) continue;
    provinceCells++;
    const l = lakeRaw[idx] as number;
    if (l < 0) continue;
    const lvl = level[idx] as number;
    const gnd = ground[idx] as number;
    if (!(lvl > gnd || (hasClosed && closedLakes.has(l)))) continue;
    if (l > maxRaw) {
      maxRaw = l;
      if (l >= headCap) {
        ensureLakeRawCapacity(l + 1);
        head = LAKE_SCRATCH.head;
        wetCount = LAKE_SCRATCH.wetCount;
        rawMaxDepth = LAKE_SCRATCH.maxDepth;
        headCap = head.length;
      }
    }
    next[idx] = head[l] as number;
    head[l] = idx;
    wetCount[l] = (wetCount[l] as number) + 1;
    const d = lvl - gnd;
    if (d > (rawMaxDepth[l] as number)) {
      rawMaxDepth[l] = d;
    }
  }

  const dry = b.node.rainMm < DRY_RAIN_MM;
  const maxOpen = 2 + Math.floor(provinceCells / CELLS_PER_LAKE);

  interface Candidate {
    raw: number;
    closed: boolean;
    wet: number[];
    maxDepth: number;
    levelM: number;
    volume: number;
  }
  const candidates: Candidate[] = [];
  try {
    for (let raw = 0; raw <= maxRaw; raw++) {
      const count = wetCount[raw] as number;
      if (count === 0) continue;
      let cur = head[raw] as number;
      const preMaxDepth = rawMaxDepth[raw] as number;
      head[raw] = -1;
      wetCount[raw] = 0;
      rawMaxDepth[raw] = 0;

      const closed = hasClosed && closedLakes.has(raw);
      // keepFourConnected can only shrink wet cells and never increases depth, so open puddles
      // below the minimum thresholds can never pass after pruning.
      if (!closed && (count < minCells || preMaxDepth < minDepthM)) continue;

      const wet = new Array<number>(count);
      for (let wi = 0; wi < count; wi++) {
        wet[wi] = cur;
        cur = next[cur] as number;
      }
      keepFourConnected(b, wet, useWasm);
      let maxDepth = 0;
      let volume = 0;
      let levelM = Number.NEGATIVE_INFINITY;
      for (let wi = 0; wi < wet.length; wi++) {
        const c = wet[wi] as number;
        const lvl = level[c] as number;
        const d = lvl - (ground[c] as number);
        if (d > 0) volume += d;
        if (d > maxDepth) maxDepth = d;
        if (lvl > levelM) levelM = lvl;
      }
      if (!closed && (maxDepth < minDepthM || wet.length < minCells)) continue;
      if (!closed && wet.length > maxLakeShare * provinceCells) continue;
      candidates.push({ raw, closed, wet, maxDepth, levelM, volume });
    }
  } finally {
    if (maxRaw >= 0) {
      head.fill(-1, 0, maxRaw + 1);
      wetCount.fill(0, 0, maxRaw + 1);
      rawMaxDepth.fill(0, 0, maxRaw + 1);
    }
  }
  const open = candidates
    .filter((c) => !c.closed)
    .sort((a, c) => c.volume - a.volume || a.raw - c.raw)
    .slice(0, maxOpen);
  const keep = new Set<number>(open.map((c) => c.raw));
  for (const c of candidates) if (c.closed) keep.add(c.raw);

  const lakes: Lake[] = [];
  const outlineScratch =
    !skipOutlines && useWasm && keep.size > 0
      ? createLakeOutlineScratch(b.nx, b.ny, lakeIndex)
      : null;
  for (const cand of candidates) {
    if (!keep.has(cand.raw)) continue;
    const { raw, closed, wet, maxDepth, levelM } = cand;
    if (lakes.length >= 0xfffe) break;
    const index = lakes.length;
    for (let wi = 0; wi < wet.length; wi++) {
      const c = wet[wi] as number;
      bFlags[c] = (bFlags[c] as number) | cellLake;
      lakeIndex[c] = index;
    }
    outlineScratch?.markLake(wet, index);
    let flags = 0;
    if (closed) flags |= LAKE_CLOSED | (dry ? LAKE_SALTY : 0);
    else if (dry) flags |= LAKE_EPHEMERAL;
    lakes.push({
      levelM,
      areaM2: wet.length * b.cellM * b.cellM,
      maxDepthM: maxDepth,
      outletCell: closed ? -1 : (b.lakeOutlet[raw] ?? -1),
      cellCount: wet.length,
      flags,
      polygon: skipOutlines
        ? EMPTY_POLYGON
        : outlineScratch
          ? outlineScratch.extractOutline(b.nx, b.ny, index, b.cellM, wet.length)
          : outline(b, lakeIndex, index),
    });
  }
  return { lakes, lakeIndex };
}

/**
 * Keep only the cells 4-connected to the deepest one (in place). The flood joins cells
 * diagonally, but a lake outline runs along cell edges, so a lake is one edge-connected
 * patch; cells cut off this way stay as flats at the same level.
 */
function keepFourConnected(b: Build, wet: number[], useWasm: boolean): void {
  if (wet.length <= 1) return;
  let deepest = wet[0] as number;
  for (const c of wet) {
    const d = (b.level[c] as number) - (b.ground[c] as number);
    const dd = (b.level[deepest] as number) - (b.ground[deepest] as number);
    if (d > dd || (d === dd && c < deepest)) deepest = c;
  }
  if (useWasm && keepFourConnectedWasm(b.nx, b.ny, wet, deepest)) return;
  if (LAKE_SCRATCH.bfsTag.length < b.n) {
    LAKE_SCRATCH.bfsTag = new Int32Array(b.n);
    LAKE_SCRATCH.bfsQueue = new Int32Array(b.n);
    LAKE_SCRATCH.bfsEpoch = 0;
  }
  if (LAKE_SCRATCH.bfsEpoch >= 0x7ffffff0) {
    LAKE_SCRATCH.bfsTag.fill(0);
    LAKE_SCRATCH.bfsEpoch = 0;
  }
  const tag = LAKE_SCRATCH.bfsTag;
  const queue = LAKE_SCRATCH.bfsQueue;
  const memberMark = LAKE_SCRATCH.bfsEpoch + 1;
  const seenMark = LAKE_SCRATCH.bfsEpoch + 2;
  LAKE_SCRATCH.bfsEpoch = seenMark;

  for (let i = 0; i < wet.length; i++) {
    tag[wet[i] as number] = memberMark;
  }
  tag[deepest] = seenMark;
  queue[0] = deepest;
  let qHead = 0;
  let qTail = 1;
  const nx = b.nx;
  const ny = b.ny;
  while (qHead < qTail) {
    const c = queue[qHead++] as number;
    const i = c % nx;
    const j = (c - i) / nx;
    if (i > 0) {
      const k = c - 1;
      if (tag[k] === memberMark) {
        tag[k] = seenMark;
        queue[qTail++] = k;
      }
    }
    if (i < nx - 1) {
      const k = c + 1;
      if (tag[k] === memberMark) {
        tag[k] = seenMark;
        queue[qTail++] = k;
      }
    }
    if (j > 0) {
      const k = c - nx;
      if (tag[k] === memberMark) {
        tag[k] = seenMark;
        queue[qTail++] = k;
      }
    }
    if (j < ny - 1) {
      const k = c + nx;
      if (tag[k] === memberMark) {
        tag[k] = seenMark;
        queue[qTail++] = k;
      }
    }
  }
  let w = 0;
  for (let i = 0; i < wet.length; i++) {
    const c = wet[i] as number;
    if (tag[c] === seenMark) wet[w++] = c;
  }
  wet.length = w;
}

/** The longest boundary loop of a lake's cells, along cell edges, collinear points removed. */
function outline(b: Build, lakeIndex: Uint16Array, index: number): Float32Array {
  const { nx, ny } = b;
  const vw = nx + 1;
  const inside = (i: number, j: number): boolean =>
    i >= 0 && j >= 0 && i < nx && j < ny && lakeIndex[j * nx + i] === index;
  // Directed edges, counter-clockwise around the lake: start vertex -> end vertices.
  const next = new Map<number, number[]>();
  const add = (a: number, c: number): void => {
    const l = next.get(a);
    if (l) l.push(c);
    else next.set(a, [c]);
  };
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      if (!inside(i, j)) continue;
      const v00 = j * vw + i;
      const v10 = v00 + 1;
      const v01 = v00 + vw;
      const v11 = v01 + 1;
      if (!inside(i, j - 1)) add(v00, v10);
      if (!inside(i + 1, j)) add(v10, v11);
      if (!inside(i, j + 1)) add(v11, v01);
      if (!inside(i - 1, j)) add(v01, v00);
    }
  }
  const starts = [...next.keys()].sort((a, c) => a - c);
  let best: number[] = [];
  let bestArea = -1;
  for (const s0 of starts) {
    const list = next.get(s0);
    if (!list || list.length === 0) continue;
    const loop: number[] = [s0];
    let v = list.shift() as number;
    let guard = 4 * b.n + 8;
    while (v !== s0 && guard-- > 0) {
      loop.push(v);
      const l = next.get(v);
      if (!l || l.length === 0) break;
      v = l.shift() as number;
    }
    let area = 0;
    for (let t = 0; t < loop.length; t++) {
      const a = loop[t] as number;
      const c = loop[(t + 1) % loop.length] as number;
      area += (a % vw) * Math.floor(c / vw) - (c % vw) * Math.floor(a / vw);
    }
    if (area > bestArea) {
      bestArea = area;
      best = loop;
    }
  }
  // Drop vertices in the middle of straight runs.
  const pts: number[] = [];
  const m = best.length;
  for (let t = 0; t < m; t++) {
    const p = best[(t + m - 1) % m] as number;
    const c = best[t] as number;
    const q = best[(t + 1) % m] as number;
    const ax = (c % vw) - (p % vw);
    const ay = Math.floor(c / vw) - Math.floor(p / vw);
    const bx = (q % vw) - (c % vw);
    const by = Math.floor(q / vw) - Math.floor(c / vw);
    if (ax * by - ay * bx === 0) continue;
    pts.push((c % vw) * b.cellM, Math.floor(c / vw) * b.cellM);
  }
  return new Float32Array(pts);
}
