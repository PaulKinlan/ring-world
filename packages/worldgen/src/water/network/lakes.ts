// Lakes as nodes of the drainage tree (design 35, "Lakes"): flat surfaces at the height of
// their outlet, and in closed basins lakes sized by evaporation (lower, and salty when dry).
import { DRY_RAIN_MM, SECONDS_PER_YEAR } from './province.ts';
import { type Build, CELL_IN, CELL_LAKE, downIndex } from './tree.ts';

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
  const e = 2.2 - 0.0006 * rainMm;
  return e < 0.6 ? 0.6 : Math.min(e, 2.2);
}

/**
 * Closed basins hold a lake whose area balances inflow against evaporation: the lowest
 * cells reached from the basin's seed (the first ones the flood popped), all at the level of
 * the highest of them. Kept below every inflow crossing and every cell that drains into it.
 */
export function terminalLakes(b: Build): void {
  const cellArea = b.cellM * b.cellM;
  const evap = evaporationM(b.node.rainMm);
  for (const basin of b.basins) {
    const qIn = b.q[basin.seed] as number;
    const size = basin.end - basin.start;
    let k = Math.round((qIn * SECONDS_PER_YEAR) / evap / cellArea);
    if (k < 1) k = 1;
    if (k > size) k = size;
    const inLake = new Uint8Array(b.n);
    let level = 0;
    for (; k >= 1; k--) {
      inLake.fill(0);
      level = Number.NEGATIVE_INFINITY;
      for (let t = 0; t < k; t++) {
        const c = b.order[basin.start + t] as number;
        inLake[c] = 1;
        const l = b.level[c] as number;
        if (l > level) level = l;
      }
      if (k === 1) break;
      if (level > b.minInflowM) continue;
      let ok = true;
      for (let t = k; t < size && ok; t++) {
        const c = b.order[basin.start + t] as number;
        const d = downIndex(b, c);
        if (d >= 0 && inLake[d] && (b.level[c] as number) < level) ok = false;
      }
      if (ok) break;
    }
    const id = b.lakeOutlet.length;
    b.lakeOutlet.push(-1);
    b.closedLakes.add(id);
    for (let t = 0; t < Math.max(k, 1); t++) {
      const c = b.order[basin.start + t] as number;
      b.level[c] = level;
      b.lakeRaw[c] = id;
    }
  }
}

/** Turn raw flood depressions and closed-basin lakes into lakes; mark their cells. */
export function finishLakes(b: Build): { lakes: Lake[]; lakeIndex: Uint16Array } {
  const lakeIndex = new Uint16Array(b.n).fill(0xffff);
  const groups: number[][] = [];
  for (let idx = 0; idx < b.n; idx++) {
    const l = b.lakeRaw[idx] as number;
    if (l < 0 || ((b.flags[idx] as number) & CELL_IN) === 0) continue;
    let g = groups[l];
    if (!g) {
      g = [];
      groups[l] = g;
    }
    g.push(idx);
  }
  const dry = b.node.rainMm < DRY_RAIN_MM;
  let provinceCells = 0;
  for (let idx = 0; idx < b.n; idx++)
    if (((b.flags[idx] as number) & CELL_IN) !== 0) provinceCells++;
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
  for (let raw = 0; raw < groups.length; raw++) {
    const cells = groups[raw];
    if (!cells || cells.length === 0) continue;
    const closed = b.closedLakes.has(raw);
    let maxDepth = 0;
    let volume = 0;
    let levelM = Number.NEGATIVE_INFINITY;
    const wet: number[] = [];
    for (const c of cells) {
      const d = (b.level[c] as number) - (b.ground[c] as number);
      if (d > 0 || closed) wet.push(c);
      if (d > 0) volume += d;
      if (d > maxDepth) maxDepth = d;
      if ((b.level[c] as number) > levelM) levelM = b.level[c] as number;
    }
    if (wet.length === 0) continue;
    if (!closed && (maxDepth < LAKE_MIN_DEPTH_M || wet.length < LAKE_MIN_CELLS)) continue;
    if (!closed && wet.length > MAX_LAKE_SHARE * provinceCells) continue;
    candidates.push({ raw, closed, wet, maxDepth, levelM, volume });
  }
  const open = candidates
    .filter((c) => !c.closed)
    .sort((a, c) => c.volume - a.volume || a.raw - c.raw)
    .slice(0, maxOpen);
  const keep = new Set<number>(open.map((c) => c.raw));
  for (const c of candidates) if (c.closed) keep.add(c.raw);

  const lakes: Lake[] = [];
  for (const cand of candidates) {
    if (!keep.has(cand.raw)) continue;
    const { raw, closed, wet, maxDepth, levelM } = cand;
    if (lakes.length >= 0xfffe) break;
    const index = lakes.length;
    for (const c of wet) {
      b.flags[c] = (b.flags[c] as number) | CELL_LAKE;
      lakeIndex[c] = index;
    }
    let flags = 0;
    if (closed) flags |= LAKE_CLOSED | (dry ? LAKE_SALTY : 0);
    else if (dry) flags |= LAKE_EPHEMERAL;
    lakes.push({
      levelM,
      areaM2: wet.length * b.cellM * b.cellM,
      maxDepthM: maxDepth,
      outletCell: closed ? -1 : (b.lakeOutlet[raw] as number),
      cellCount: wet.length,
      flags,
      polygon: outline(b, lakeIndex, index),
    });
  }
  return { lakes, lakeIndex };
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
