import { clamp } from '@arcward/detmath';
import { hash2 } from '@arcward/rng';
import { SEA_LEVEL_M } from '../../context/ring-context.ts';
import { evaporationM } from '../network/lakes.ts';
import { RUNOFF_FRACTION, SECONDS_PER_YEAR, saturateDischarge } from '../network/province.ts';
import {
  CELL_IN,
  CELL_LAKE,
  CELL_OUTLET,
  CELL_SEA,
  DOWN_DI,
  DOWN_DJ,
  DOWN_OUTFLOW,
  downIndex,
} from '../network/tree.ts';
import type { LatticeGrid, SubCrossing } from './sublattice-types.ts';
import { floodSubLatticeWasm, propagateLevelsAndFlowWasm } from './wasm/index.ts';

// ---- binary min-heap on (level, index) with deterministic tie-breaker --------------------

class SubHeap {
  private keys: Float64Array;
  private ids: Int32Array;
  size = 0;
  private readonly tie: Uint32Array;
  constructor(cap: number, tie: Uint32Array) {
    this.tie = tie;
    this.keys = new Float64Array(Math.max(16, cap));
    this.ids = new Int32Array(Math.max(16, cap));
  }
  private less(a: number, b: number): boolean {
    const ka = this.keys[a] as number;
    const kb = this.keys[b] as number;
    if (ka !== kb) return ka < kb;
    const ia = this.ids[a] as number;
    const ib = this.ids[b] as number;
    const ta = this.tie[ia] as number;
    const tb = this.tie[ib] as number;
    return ta < tb || (ta === tb && ia < ib);
  }
  push(key: number, id: number): void {
    if (this.size === this.keys.length) {
      const k = new Float64Array(this.size * 2);
      k.set(this.keys);
      this.keys = k;
      const d = new Int32Array(this.size * 2);
      d.set(this.ids);
      this.ids = d;
    }
    let i = this.size++;
    this.keys[i] = key;
    this.ids[i] = id;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (!this.less(i, p)) break;
      this.swap(i, p);
      i = p;
    }
  }
  pop(): number {
    const top = this.ids[0] as number;
    this.size--;
    if (this.size > 0) {
      this.keys[0] = this.keys[this.size] as number;
      this.ids[0] = this.ids[this.size] as number;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.size && this.less(l, m)) m = l;
        if (r < this.size && this.less(r, m)) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }
  private swap(a: number, b: number): void {
    const k = this.keys[a] as number;
    this.keys[a] = this.keys[b] as number;
    this.keys[b] = k;
    const d = this.ids[a] as number;
    this.ids[a] = this.ids[b] as number;
    this.ids[b] = d;
  }
}

interface SubFloodContext {
  readonly parent: LatticeGrid;
  readonly useWasm: boolean;
  readonly cellIdx: number;
  readonly nx: number;
  readonly ny: number;
  readonly n: number;
  readonly cellM: number;
  readonly subSeed: number;
  readonly parentIsLake: boolean;
  readonly parentLakeH: number;
  readonly noiseAndTieReady: boolean;
  readonly minInflowM: number;
  readonly crossings: SubCrossing[];
  readonly outCrossing: SubCrossing | null;
  readonly flags: Uint8Array;
  readonly down: Uint8Array;
  readonly ground: Float64Array;
  readonly level: Float64Array;
  readonly level32: Float32Array;
  readonly q: Float64Array;
  readonly qExt: Float64Array;
  readonly qPerennial: Float64Array;
  readonly area: Int32Array;
  readonly lakeRaw: Int32Array;
  readonly lakeOutlet: number[];
  readonly closedLakes: Set<number>;
  readonly parentLakeIds: Set<number>;
  readonly order: Int32Array;
  readonly tie: Uint32Array;
}

/** Priority flood, inflow capping, flow accumulation, and closed-basin lakes (phases 3..6). */
export function floodAndAccumulateSubLattice(fc: SubFloodContext): boolean {
  const {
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
  } = fc;
  let orderLength = 0;

  // 3. Priority flood from outlets: outflow crossing, sea cells, and parent coarse-lake water.
  if (!noiseAndTieReady) {
    for (let idx = 0; idx < n; idx++) tie[idx] = hash2(subSeed ^ 0x7469_6521, idx, cellIdx);
  }
  const visited = new Uint8Array(n);
  const outCell = outCrossing ? outCrossing.cell : -1;
  const initIds: number[] = [];

  if (outCrossing && outCell >= 0) {
    flags[outCell] = CELL_IN | CELL_OUTLET;
    level[outCell] = outCrossing.heightM;
    down[outCell] = DOWN_OUTFLOW;
    visited[outCell] = 1;
    initIds.push(outCell);
  }

  // Coarse lake cells preserve a flat lake surface at `parentLakeH` across adjacent lake cells
  // (including deep lake-bed sub-cells whose ground dips below sea level), while islands and
  // shores rising above `parentLakeH` grow fine tributaries into the lake.
  let hasParentLake = false;
  if (parentIsLake && parentLakeH > SEA_LEVEL_M) {
    const plId = lakeOutlet.length;
    let added = false;
    for (let idx = 0; idx < n; idx++) {
      if (visited[idx] || ((flags[idx] as number) & CELL_IN) === 0) continue;
      if ((ground[idx] as number) <= parentLakeH) {
        if (!added) {
          lakeOutlet.push(-1);
          parentLakeIds.add(plId);
          added = true;
        }
        hasParentLake = true;
        visited[idx] = 1;
        level[idx] = parentLakeH;
        flags[idx] = ((flags[idx] as number) & ~CELL_SEA) | CELL_LAKE | CELL_OUTLET;
        lakeRaw[idx] = plId;
        initIds.push(idx);
      }
    }
  }

  let hasSea = false;
  for (let idx = 0; idx < n; idx++) {
    if (visited[idx] || idx === outCell || ((flags[idx] as number) & CELL_SEA) === 0) continue;
    hasSea = true;
    level[idx] = SEA_LEVEL_M;
    flags[idx] = (flags[idx] as number) | CELL_OUTLET;
    visited[idx] = 1;
    initIds.push(idx);
  }

  const terminal = !hasSea && !hasParentLake && outCell < 0;
  let basins: { start: number; end: number; seed: number }[] = [];

  const floodRes = useWasm
    ? floodSubLatticeWasm(
        nx,
        ny,
        hasParentLake,
        initIds,
        lakeOutlet.length,
        flags,
        down,
        ground,
        level,
        lakeRaw,
        visited,
        tie,
        order,
        lakeOutlet,
      )
    : null;

  if (floodRes) {
    orderLength = floodRes.orderLength;
    basins = floodRes.basins;
  } else {
    const heap = new SubHeap(n, tie);
    for (const id of initIds) heap.push(level[id] as number, id);

    const flood = (): void => {
      while (heap.size > 0) {
        const p = heap.pop();
        order[orderLength++] = p;
        const pi = p % nx;
        const pj = (p - pi) / nx;
        const lp = level[p] as number;
        for (let d = 0; d < 8; d++) {
          const i = pi + (DOWN_DI[d] as number);
          const j = pj + (DOWN_DJ[d] as number);
          if (i < 0 || j < 0 || i >= nx || j >= ny) continue;
          const k = j * nx + i;
          if (visited[k] || ((flags[k] as number) & CELL_IN) === 0) continue;
          visited[k] = 1;
          down[k] = (d + 4) & 7;
          const gk = ground[k] as number;
          if (gk < lp) {
            level[k] = lp;
            let lake = lakeRaw[p] as number;
            if (lake < 0 || parentLakeIds.has(lake)) {
              lake = lakeOutlet.length;
              lakeOutlet.push(p);
            }
            lakeRaw[k] = lake;
          } else {
            level[k] = gk;
          }
          heap.push(level[k] as number, k);
        }
      }
    };
    flood();

    // Closed basins (when parent cell itself was a closed terminal outlet).
    for (;;) {
      let seed = -1;
      for (let idx = 0; idx < n; idx++) {
        if (visited[idx] || ((flags[idx] as number) & CELL_IN) === 0) continue;
        if (seed < 0 || (ground[idx] as number) < (ground[seed] as number)) seed = idx;
      }
      if (seed < 0) break;
      visited[seed] = 1;
      level[seed] = ground[seed] as number;
      flags[seed] = (flags[seed] as number) | CELL_OUTLET;
      const start = orderLength;
      heap.push(level[seed] as number, seed);
      flood();
      basins.push({ start, end: orderLength, seed });
    }
  }

  // 4. Cap downstream of every inflow crossing so levels never exceed the arriving river.
  const lakeCells = new Map<number, number[]>();
  for (let idx = 0; idx < n; idx++) {
    const l = lakeRaw[idx] as number;
    if (l < 0) continue;
    let list = lakeCells.get(l);
    if (!list) {
      list = [];
      lakeCells.set(l, list);
    }
    list.push(idx);
  }
  const downRef = { nx, ny, down };
  const cap = (start: number, h: number): void => {
    let c = start;
    let guard = n + 1;
    while (c >= 0 && guard-- > 0) {
      const l = lakeRaw[c] as number;
      if ((level[c] as number) > h) {
        if (l >= 0 && !parentLakeIds.has(l)) {
          for (const m of lakeCells.get(l) ?? []) {
            if ((level[m] as number) > h) level[m] = h;
          }
        } else {
          level[c] = h;
        }
      }
      c = downIndex(downRef, c);
    }
  };
  for (const x of crossings) {
    if (x.dir === 0 && x.cell >= 0) cap(x.cell, x.heightM);
  }

  // Enforce float32 monotonicity topologically so float32 rounding never creates an uphill hair,
  // and accumulate upstream local runoff + inflow crossings downstream.
  const runoff = (parent.rainMm * 0.001 * cellM * cellM * RUNOFF_FRACTION) / SECONDS_PER_YEAR;
  for (let idx = 0; idx < n; idx++) {
    if (((flags[idx] as number) & CELL_IN) !== 0) {
      q[idx] = runoff;
      if (!parent.dry) qPerennial[idx] = runoff;
      area[idx] = 1;
    }
  }
  for (const x of crossings) {
    if (x.dir === 0 && x.cell >= 0) {
      q[x.cell] = (q[x.cell] as number) + x.dischargeM3s;
      qExt[x.cell] = (qExt[x.cell] as number) + x.dischargeM3s;
      qPerennial[x.cell] = (qPerennial[x.cell] as number) + x.perennialM3s;
    }
  }
  const propOk =
    useWasm &&
    propagateLevelsAndFlowWasm(
      nx,
      ny,
      orderLength,
      down,
      order,
      level,
      level32,
      q,
      qExt,
      qPerennial,
      area,
    );
  if (!propOk) {
    for (let idx = 0; idx < n; idx++) level32[idx] = Math.fround(level[idx] as number);
    for (let k = orderLength - 1; k >= 0; k--) {
      const c = order[k] as number;
      const d = downIndex(downRef, c);
      if (d < 0) continue;
      if ((level32[d] as number) > (level32[c] as number)) {
        level32[d] = level32[c] as number;
      }
      q[d] = (q[d] as number) + (q[c] as number);
      qExt[d] = (qExt[d] as number) + (qExt[c] as number);
      qPerennial[d] = (qPerennial[d] as number) + (qPerennial[c] as number);
      area[d] = (area[d] as number) + (area[c] as number);
    }
    for (let idx = 0; idx < n; idx++) level[idx] = level32[idx] as number;
  }
  for (let idx = 0; idx < n; idx++) {
    const raw = q[idx] as number;
    if (raw <= 0) continue;
    const sat = saturateDischarge(raw);
    const scale = sat / raw;
    q[idx] = sat;
    qExt[idx] = (qExt[idx] as number) * scale;
    qPerennial[idx] = (qPerennial[idx] as number) * scale;
  }
  if (outCrossing && outCell >= 0) {
    const raw = q[outCell] as number;
    q[outCell] = outCrossing.dischargeM3s;
    const scale = raw > 0 ? outCrossing.dischargeM3s / raw : 0;
    qExt[outCell] = (qExt[outCell] as number) * scale;
    qPerennial[outCell] = clamp(outCrossing.perennialM3s, 0, outCrossing.dischargeM3s);
  }

  // 6. Closed-basin terminal lakes (when no outflow / sea / parent lake exists).
  if (basins.length > 0) {
    const cellArea = cellM * cellM;
    const evap = evaporationM(parent.rainMm);
    const pos = new Int32Array(n).fill(-1);
    for (const basin of basins) {
      const size = basin.end - basin.start;
      const qIn = q[basin.seed] as number;
      let target = Math.round((qIn * SECONDS_PER_YEAR) / evap / cellArea);
      target = Math.min(Math.max(target, 1), size);
      const prefMax = new Float64Array(size);
      for (let t = 0; t < size; t++) {
        const c = order[basin.start + t] as number;
        pos[c] = t;
        const l = level[c] as number;
        prefMax[t] = t === 0 ? l : Math.max(prefMax[t - 1] as number, l);
      }
      const bad = new Int32Array(size + 2);
      for (let t = 1; t < size; t++) {
        const c = order[basin.start + t] as number;
        const d = downIndex(downRef, c);
        if (d < 0) continue;
        const pd = pos[d] as number;
        if (pd < 0 || pd >= t) continue;
        const lc = level[c] as number;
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
        if (run === 0 && (prefMax[kk - 1] as number) <= minInflowM) k = kk;
      }
      const lv = Math.fround(prefMax[k - 1] as number);
      const id = lakeOutlet.length;
      lakeOutlet.push(-1);
      closedLakes.add(id);
      for (let t = 0; t < k; t++) {
        const c = order[basin.start + t] as number;
        level[c] = lv;
        level32[c] = lv;
        lakeRaw[c] = id;
      }
      for (let t = 0; t < size; t++) pos[order[basin.start + t] as number] = -1;
    }
  }
  return terminal;
}
