// Province ground/mask sampling, routing noise, binary min-heap, and cell lookup for drainage trees.
import { floorMod, TILE_BASE_M } from '@arcward/core';
import { hash2, toUnit } from '@arcward/rng';
import { type RingContext, SEA_LEVEL_M } from '../../context/ring-context.ts';
import { evalBaseHeightNormalised } from '../../terrain/layers.ts';
import { fillWaterBaseGridWasm } from '../wasm/runtime.ts';
import { siteX, siteY, unitS, unitU } from './province.ts';
import { acquireTreeColScratch, fillProvinceMaskFallback, TREE_TEMP_SCRATCH } from './scratch.ts';
import { type Build, CELL_IN, CELL_SEA } from './tree-types.ts';
import { applyRouteNoiseWasm, fillProvinceMaskWasm } from './wasm/flood.ts';

/** Spacing of the routing noise, in lattice cells. */
const ROUTE_NOISE_CELLS = 6;

function routeNoise(ctx: RingContext, sW: number, uM: number, cellM: number, seed: number): number {
  const c = ctx.spec.circumferenceM;
  const period = Math.max(1, Math.round(c / (ROUTE_NOISE_CELLS * cellM)));
  const step = c / period;
  const x = sW / step;
  const y = uM / step;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const v = (i: number, j: number) => toUnit(hash2(seed, floorMod(i, period), j)) * 2 - 1;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = v(x0, y0) + (v(x0 + 1, y0) - v(x0, y0)) * sx;
  const b2 = v(x0, y0 + 1) + (v(x0 + 1, y0 + 1) - v(x0, y0 + 1)) * sx;
  const amp = Math.min(300, 0.003 * cellM);
  return (a + (b2 - a) * sy) * amp;
}

function sampleGround(
  ctx: RingContext,
  sM: number,
  uM: number,
  octaves: number,
  cellM: number,
  seed: number,
): number {
  const c = ctx.spec.circumferenceM;
  const sw = floorMod(sM, c);
  let ts0 = Math.floor(sw / TILE_BASE_M);
  let s = sw - ts0 * TILE_BASE_M;
  if (ts0 >= ctx.tilesAround0) {
    ts0 = 0;
    s = 0;
  }
  const h = evalBaseHeightNormalised(ctx, ts0, s, uM, octaves);
  // Sub-metre jitter keyed by the global cell, so flats drain in varied, stable directions.
  const gi = Math.floor(sw / 512);
  const gj = Math.floor(uM / 512);
  return (
    h + (toUnit(hash2(seed, gi, gj)) - 0.5) * 0.5 + routeNoise(ctx, sw, uM, cellM, seed ^ 0x5a5a)
  );
}

function octavesForCell(cellM: number): number {
  let k = 0;
  let wave = 4096;
  while (wave >= 2 * cellM * 2 && k < 4) {
    wave /= 2;
    k++;
  }
  return k + 1;
}

/** Populate province membership mask, coarse terrain ground grid, and routing noise on `b`. */
export function populateProvinceGroundAndMask(b: Build, netSeed: number, useWasm: boolean): void {
  const { ctx, node, nx, ny, originS, originU, cellM } = b;
  const half = ctx.halfWidthM;
  const Ls = unitS(ctx);
  const Lu = unitU(ctx);
  const octaves = octavesForCell(cellM);

  // The nearest site to any point of the box is among the 5x5 grid cells around the site.
  const { sx, sy } = TREE_TEMP_SCRATCH;
  let self = 0;
  for (let k = 0, dy = -2; dy <= 2; dy++) {
    for (let dx = -2; dx <= 2; dx++, k++) {
      sx[k] = siteX(ctx, node.cx + dx, node.cy + dy);
      sy[k] = siteY(ctx, node.cx + dx, node.cy + dy);
      if (dx === 0 && dy === 0) self = k;
    }
  }
  if (
    !(
      useWasm &&
      fillProvinceMaskWasm(nx, ny, originS, originU, cellM, half, Ls, Lu, self, sx, sy, b.flags)
    )
  ) {
    fillProvinceMaskFallback(nx, ny, originS, originU, cellM, half, Ls, Lu, self, b.flags, CELL_IN);
  }

  const wasmOk =
    useWasm &&
    fillWaterBaseGridWasm(ctx, originS, originU, cellM, nx, ny, octaves, b.flags, b.ground);
  if (wasmOk) {
    const c = ctx.spec.circumferenceM;
    const routeSeed = netSeed ^ 0x5a5a;
    const colScratch = acquireTreeColScratch(nx);
    const colSw = colScratch.colSw;
    const colGiI32 = c < 1e12 ? colScratch.colGiI32 : null;
    const colGi = colGiI32 ? null : colScratch.colGi;
    for (let i = 0; i < nx; i++) {
      const sw = floorMod(originS + (i + 0.5) * cellM, c);
      colSw[i] = sw;
      const gi = Math.floor(sw / 512);
      if (colGiI32) colGiI32[i] = gi;
      else if (colGi) colGi[i] = gi;
    }
    const period = Math.max(1, Math.round(c / (ROUTE_NOISE_CELLS * cellM)));
    const step = c / period;
    const amp = Math.min(300, 0.003 * cellM);
    if (
      !colGiI32 ||
      !applyRouteNoiseWasm(
        nx,
        ny,
        originU,
        cellM,
        half,
        netSeed,
        routeSeed,
        period,
        step,
        amp,
        colSw,
        colGiI32,
        b.flags,
        b.ground,
      )
    ) {
      for (let j = 0; j < ny; j++) {
        const u0 = originU + j * cellM;
        if (u0 + cellM <= -half || u0 >= half) continue;
        const uC = u0 + 0.5 * cellM;
        const uSample = uC < -half ? -half : Math.min(uC, half);
        const gj = Math.floor(uSample / 512);
        const rowOff = j * nx;
        for (let i = 0; i < nx; i++) {
          const idx = rowOff + i;
          if (b.flags[idx] === 0) continue;
          const gi = colGiI32 ? (colGiI32[i] as number) : ((colGi as Float64Array)[i] as number);
          const h =
            (b.ground[idx] as number) +
            (toUnit(hash2(netSeed, gi, gj)) - 0.5) * 0.5 +
            routeNoise(ctx, colSw[i] as number, uSample, cellM, routeSeed);
          b.ground[idx] = h;
          if (h <= SEA_LEVEL_M) b.flags[idx] = CELL_IN | CELL_SEA;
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
        if (b.flags[idx] === 0) continue;
        const sC = originS + (i + 0.5) * cellM;
        const h = sampleGround(ctx, sC, uSample, octaves, cellM, netSeed);
        b.ground[idx] = h;
        if (h <= SEA_LEVEL_M) b.flags[idx] = CELL_IN | CELL_SEA;
      }
    }
  }
}

/** Binary min-heap on `(level, index)` for priority-flood drainage solving. */
export class Heap {
  private keys: Float64Array;
  private ids: Int32Array;
  size = 0;
  /** Per-cell tie-break between equal levels (filled flats): random, so flats drain in branches. */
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
  /** Remove the minimum and return its id. */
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

/** The in-province cell nearest a point (metres, s unwrapped near the lattice), or -1. */
export function nearestInCell(b: Build, sM: number, uM: number): number {
  const c = b.ctx.spec.circumferenceM;
  const midS = b.originS + (b.nx * b.cellM) / 2;
  const s = sM + Math.round((midS - sM) / c) * c;
  let best = -1;
  let bestD = Number.POSITIVE_INFINITY;
  for (let idx = 0; idx < b.n; idx++) {
    if (((b.flags[idx] as number) & CELL_IN) === 0) continue;
    const ds = b.originS + ((idx % b.nx) + 0.5) * b.cellM - s;
    const du = b.originU + (Math.floor(idx / b.nx) + 0.5) * b.cellM - uM;
    const d = ds * ds + du * du;
    if (d < bestD) {
      bestD = d;
      best = idx;
    }
  }
  return best;
}
