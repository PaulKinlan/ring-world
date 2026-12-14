// Ring-scale province geometry for the water network (design 35, task worldgen-water-network).
//
// Provinces are the jittered-grid Voronoi cells of `sampleProvinceInto` (ring-context.ts).
// This file names them (province ids), finds their sites and neighbours, and decides the
// ring-scale drainage graph: every province drains to its lowest neighbour, or is a sea, or
// is a closed basin. Everything here is a pure function of the RingContext; results are
// memoised per context because a crossing's discharge depends on everything upstream of it.
import { floorMod } from '@arcward/core';
import { clamp, dsqrt } from '@arcward/detmath';
import { deriveSeed, hash2, seed32, toUnit } from '@arcward/rng';
import { climateInto, createClimateSample } from '../../climate/climate.ts';
import {
  BUILDER_HEIGHT_SCALE_M,
  evalBuilderRaw,
  PROVINCE_U_CELLS,
  type RingContext,
  SEA_LEVEL_M,
} from '../../context/ring-context.ts';
import { worldgenRootSeed } from '../../context/seed-lineage.ts';
import { evalRimHeight } from '../../terrain/layers.ts';
import { nearestCellWasm, neighboursOfWasm, onlyPairNearestWasm } from './wasm/index.ts';

const climateScratch = createClimateSample();

/**
 * Province rows (grid cell `cy`) that can own any of the ring floor. Sites sit in
 * `[cy + 0.25, cy + 0.75]` and the floor is `yP` in `[-2, 2]`, so rows -3 and 2 own at most
 * slivers next to the rim walls and rows below -3 or above 2 own nothing.
 */
export const PROVINCE_ROW_MIN = -3;
export const PROVINCE_ROW_MAX = 2;

/** Floor edge in province units, a hair inside the rim walls (|yP| <= 2). */
export const FLOOR_EDGE_UNITS = 2 - 1e-9;

/** `cy + PROVINCE_ROW_BIAS` is the low 3 bits of a province id (1..6). */
const PROVINCE_ROW_BIAS = 4;

/**
 * A province id: `cellS * 8 + (cellU + 4)`, where `cellS` is the wrapped grid column in
 * `[0, provincePeriodS)` and `cellU` the grid row in `[-3, 2]`, as `ProvinceBlend.cellS` and
 * `.cellU` give them. Stable for a ring key (proposed decision
 * `2026-12-08-province-ids-and-water-lattice`).
 */
export function provinceIdOf(cellS: number, cellU: number): number {
  return cellS * 8 + (cellU + PROVINCE_ROW_BIAS);
}

/** The grid column and row of a province id. Throws on an id this ring cannot have. */
export function provinceCellOf(ctx: RingContext, id: number): { cellS: number; cellU: number } {
  if (!Number.isInteger(id) || id < 0) throw new RangeError(`province id ${id} is not valid`);
  const cellS = Math.floor(id / 8);
  const cellU = (id % 8) - PROVINCE_ROW_BIAS;
  if (cellS >= ctx.provincePeriodS || cellU < PROVINCE_ROW_MIN || cellU > PROVINCE_ROW_MAX) {
    throw new RangeError(`province id ${id} is outside this ring's province grid`);
  }
  return { cellS, cellU };
}

/** Metres along s per province grid unit (`xP`). */
export function unitS(ctx: RingContext): number {
  return ctx.spec.circumferenceM / ctx.provincePeriodS;
}

/** Metres along u per province grid unit (`yP`): the floor is 4 units across. */
export function unitU(ctx: RingContext): number {
  return (ctx.halfWidthM * 2) / PROVINCE_U_CELLS;
}

const JITTER_SCALE = 0.5 / 1024; // as ring-context.ts

/** The site of grid cell (cx, cy) in province units; `cx` may be unwrapped (any integer). */
export function siteX(ctx: RingContext, cx: number, cy: number): number {
  const wx = floorMod(cx, ctx.provincePeriodS);
  const h = hash2(ctx.provinceSeed, wx, cy);
  return cx + 0.25 + (h & 0x3ff) * JITTER_SCALE;
}

export function siteY(ctx: RingContext, cx: number, cy: number): number {
  const wx = floorMod(cx, ctx.provincePeriodS);
  const h = hash2(ctx.provinceSeed, wx, cy);
  return cy + 0.25 + ((h >>> 10) & 0x3ff) * JITTER_SCALE;
}

/** Result slots of `nearestCell` (module scratch; read straight after the call). */
export const nearest = { cx: 0, cy: 0, d2: 0 };

/** Pure-TS reference path for `nearestCell` (parity testing and `workerd` fallback). */
export function nearestCellTs(ctx: RingContext, x: number, y: number): void {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let best = Number.POSITIVE_INFINITY;
  let bx = ix;
  let by = iy;
  for (let dy = -1; dy <= 1; dy++) {
    const cy = iy + dy;
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const ddx = x - siteX(ctx, cx, cy);
      const ddy = y - siteY(ctx, cx, cy);
      const d2 = ddx * ddx + ddy * ddy;
      if (d2 < best) {
        best = d2;
        bx = cx;
        by = cy;
      }
    }
  }
  nearest.cx = bx;
  nearest.cy = by;
  nearest.d2 = best;
}

/**
 * The grid cell whose site is nearest `(x, y)` in province units (`x` unwrapped), searching
 * the 3x3 cells around it in the same order and with the same strict comparison as
 * `sampleProvinceInto`, which is exact for this grid (see `PROVINCE_BLEND_WIDTH`).
 */
export function nearestCell(ctx: RingContext, x: number, y: number): void {
  if (nearestCellWasm(ctx.provinceSeed, ctx.provincePeriodS, x, y, nearest)) return;
  nearestCellTs(ctx, x, y);
}

/** The province id at a place on the ring (`ts0`, `s` in the tile, `u` across). */
export function provinceIdAt(ctx: RingContext, ts0: number, s: number, u: number): number {
  const sM = floorMod(ts0 * 64 + s, ctx.spec.circumferenceM);
  const x = sM / unitS(ctx);
  const y = clamp(u, -ctx.halfWidthM, ctx.halfWidthM) / unitU(ctx);
  nearestCell(ctx, x, y);
  return provinceIdOf(floorMod(nearest.cx, ctx.provincePeriodS), nearest.cy);
}

/** Coarse ground height (builder layout and rim mountains, no local terrain) at province units. */
export function coarseHeightAtUnits(ctx: RingContext, x: number, y: number): number {
  const sNorm = floorMod(x / ctx.provincePeriodS, 1);
  const uNorm = clamp(y / (PROVINCE_U_CELLS * 0.5), -1, 1);
  const raw = evalBuilderRaw(
    ctx.builderSeed,
    ctx.builderPeriodS,
    ctx.builderSkew,
    ctx.builderBandPhase,
    ctx.builderBandAmp,
    ctx.builderOctaves,
    sNorm >= 1 ? 0 : sNorm,
    uNorm,
  );
  const uAbs = uNorm < 0 ? -uNorm : uNorm;
  return (raw - ctx.builderSeaOffset) * BUILDER_HEIGHT_SCALE_M + evalRimHeight(uAbs, raw);
}

/** Rainfall, mm a year, below which a province is dry (rivers dry most of the time). */
export const DRY_RAIN_MM = 350;
/** Rainfall, mm a year, above which a province is wet (rivers may braid). */
export const WET_RAIN_MM = 1500;

/** What the ring-scale graph knows about one province. */
export interface ProvinceNode {
  readonly id: number;
  /** Unwrapped grid column used for geometry (equal to the wrapped one). */
  readonly cx: number;
  readonly cy: number;
  /** Site, province units. */
  readonly x: number;
  readonly y: number;
  /** Coarse height at the site (clamped onto the floor), metres. Sea if <= sea level. */
  readonly repM: number;
  readonly sea: boolean;
  /** Rainfall at the site, mm a year, from the climate fields (`climateInto`). */
  readonly rainMm: number;
  /** Rim cascade on this province's rim edge: 0 none, 1 flowing, 2 dry (stopped works). */
  readonly cascade: 0 | 1 | 2;
  /** Which rim: -1 or +1 (0 when there is no cascade). */
  readonly cascadeSide: -1 | 0 | 1;
  /** Cascade discharge, m³/s (0 when dry or none). */
  readonly cascadeQ: number;
  /** Cascade drop down the wall face, metres. */
  readonly cascadeDropM: number;
  /** Neighbouring province ids (shared border), sorted ascending. */
  readonly neighbours: readonly number[];
  /** The province this one drains into, or -1 for a sea or a closed basin. */
  readonly down: number;
}

interface RingWaterGraph {
  readonly netSeed: number;
  readonly nodes: Map<number, ProvinceNode>;
  readonly reps: Map<number, number>;
  readonly outQ: Map<number, number>;
  readonly outPerennialQ: Map<number, number>;
}

const graphs = new WeakMap<RingContext, RingWaterGraph>();

/** The water seeds and memo tables for a ring (built once per RingContext). */
export function ringWaterGraph(ctx: RingContext): RingWaterGraph {
  let g = graphs.get(ctx);
  if (g) return g;
  const world = worldgenRootSeed(ctx.spec);
  const water = deriveSeed(world, 'water');
  g = {
    netSeed: seed32(deriveSeed(water, 'net')),
    nodes: new Map(),
    reps: new Map(),
    outQ: new Map(),
    outPerennialQ: new Map(),
  };
  graphs.set(ctx, g);
  return g;
}

/** Wrapped column, row -> id; `cx` may be unwrapped. */
function idOfCell(ctx: RingContext, cx: number, cy: number): number {
  return provinceIdOf(floorMod(cx, ctx.provincePeriodS), cy);
}

/** Representative height of a province: coarse height at its site, clamped onto the floor. */
export function repHeight(ctx: RingContext, id: number): number {
  const g = ringWaterGraph(ctx);
  const memo = g.reps.get(id);
  if (memo !== undefined) return memo;
  const { cellS, cellU } = provinceCellOf(ctx, id);
  const h = coarseHeightAtUnits(ctx, siteX(ctx, cellS, cellU), siteY(ctx, cellS, cellU));
  g.reps.set(id, h);
  return h;
}

/** True when province `a` is lower than `b` in the drainage order (ties broken by id). */
export function lowerThan(ctx: RingContext, a: number, b: number): boolean {
  const ha = repHeight(ctx, a);
  const hb = repHeight(ctx, b);
  return ha < hb || (ha === hb && a < b);
}

/** Pure-TS reference path for `onlyPairNearest` (parity testing and `workerd` fallback). */
export function onlyPairNearestTs(
  ctx: RingContext,
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): boolean {
  const dx = x - siteX(ctx, ax, ay);
  const dy = y - siteY(ctx, ax, ay);
  const r2 = dx * dx + dy * dy;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  for (let oy = -1; oy <= 1; oy++) {
    const cy = iy + oy;
    for (let ox = -1; ox <= 1; ox++) {
      const cx = ix + ox;
      if ((cx === ax && cy === ay) || (cx === bx && cy === by)) continue;
      const ex = x - siteX(ctx, cx, cy);
      const ey = y - siteY(ctx, cx, cy);
      if (ex * ex + ey * ey < r2) return false;
    }
  }
  return true;
}

/**
 * True when no site other than those of cells (ax, ay) and (bx, by) is strictly nearer the
 * point (x, y) than site A is. On the bisector of A and B this means the point lies on
 * their shared border.
 */
export function onlyPairNearest(
  ctx: RingContext,
  x: number,
  y: number,
  ax: number,
  ay: number,
  bx: number,
  by: number,
): boolean {
  const res = onlyPairNearestWasm(ctx.provinceSeed, ctx.provincePeriodS, x, y, ax, ay, bx, by);
  if (res !== null) return res;
  return onlyPairNearestTs(ctx, x, y, ax, ay, bx, by);
}

/**
 * Whether provinces (ax, ay) and (bx, by) share a border, tested at the midpoint of their
 * sites (a Gabriel edge): no third site may be strictly nearer the midpoint. Symmetric when
 * called with the pair in canonical order.
 */
export function gabrielEdge(
  ctx: RingContext,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  useWasm = true,
): boolean {
  const mx = (siteX(ctx, ax, ay) + siteX(ctx, bx, by)) * 0.5;
  const my = (siteY(ctx, ax, ay) + siteY(ctx, bx, by)) * 0.5;
  return useWasm
    ? onlyPairNearest(ctx, mx, my, ax, ay, bx, by)
    : onlyPairNearestTs(ctx, mx, my, ax, ay, bx, by);
}

/**
 * The pair (a, b) in canonical order: the lower id first, and b's column unwrapped to the
 * image nearest a's. Both provinces of a border compute the same numbers from this.
 */
export function canonicalPair(
  ctx: RingContext,
  idA: number,
  idB: number,
): { ax: number; ay: number; bx: number; by: number; lo: number; hi: number } {
  const lo = Math.min(idA, idB);
  const hi = Math.max(idA, idB);
  const a = provinceCellOf(ctx, lo);
  const b = provinceCellOf(ctx, hi);
  const p = ctx.provincePeriodS;
  let bx = b.cellS;
  const d = bx - a.cellS;
  if (d > p / 2) bx -= p;
  else if (d < -p / 2) bx += p;
  return { ax: a.cellS, ay: a.cellU, bx, by: b.cellU, lo, hi };
}

/** Whether two provinces share a border (symmetric). */
export function areNeighbours(ctx: RingContext, idA: number, idB: number, useWasm = true): boolean {
  if (idA === idB) return false;
  const c = canonicalPair(ctx, idA, idB);
  if (Math.abs(c.bx - c.ax) > 2 || Math.abs(c.by - c.ay) > 2) return false;
  return gabrielEdge(ctx, c.ax, c.ay, c.bx, c.by, useWasm);
}

/** Pure-TS reference path for `neighboursOf` (parity testing and `workerd` fallback). */
export function neighboursOfTs(ctx: RingContext, id: number): number[] {
  const { cellS, cellU } = provinceCellOf(ctx, id);
  const out: number[] = [];
  for (let dy = -2; dy <= 2; dy++) {
    const cy = cellU + dy;
    if (cy < PROVINCE_ROW_MIN || cy > PROVINCE_ROW_MAX) continue;
    for (let dx = -2; dx <= 2; dx++) {
      if (dx === 0 && dy === 0) continue;
      const nid = idOfCell(ctx, cellS + dx, cy);
      if (nid === id || out.includes(nid)) continue;
      if (areNeighbours(ctx, id, nid, false)) out.push(nid);
    }
  }
  out.sort((a, b) => a - b);
  return out;
}

/** Neighbouring province ids of `id`, sorted ascending. */
export function neighboursOf(ctx: RingContext, id: number): number[] {
  const { cellS, cellU } = provinceCellOf(ctx, id);
  const wasmOut = neighboursOfWasm(ctx.provinceSeed, ctx.provincePeriodS, cellS, cellU);
  if (wasmOut !== null) return wasmOut;
  return neighboursOfTs(ctx, id);
}

/**
 * The crossing point on the shared border of two neighbouring provinces, in province units
 * (x unwrapped near the lower id's site). On the perpendicular bisector of the two sites, as
 * near the midpoint as the hash allows while no third site is nearer.
 */
export function crossingPointUnits(
  ctx: RingContext,
  idA: number,
  idB: number,
): { x: number; y: number } | null {
  const c = canonicalPair(ctx, idA, idB);
  const sax = siteX(ctx, c.ax, c.ay);
  const say = siteY(ctx, c.ax, c.ay);
  const sbx = siteX(ctx, c.bx, c.by);
  const sby = siteY(ctx, c.bx, c.by);
  const mx = (sax + sbx) * 0.5;
  const my = (say + sby) * 0.5;
  // Perpendicular to AB, same length as half of AB.
  const px = -(sby - say) * 0.5;
  const py = (sbx - sax) * 0.5;
  const r = toUnit(hash2(ringWaterGraph(ctx).netSeed, c.lo, c.hi)) * 2 - 1;
  const ok = (x: number, y: number) =>
    y >= -FLOOR_EDGE_UNITS &&
    y <= FLOOR_EDGE_UNITS &&
    onlyPairNearest(ctx, x, y, c.ax, c.ay, c.bx, c.by);
  for (const scale of [0.6, 0.3, 0.15, 0]) {
    const t = r * scale;
    const x = mx + px * t;
    const y = my + py * t;
    if (ok(x, y)) return { x, y };
  }
  // The midpoint is off the floor (two rim slivers): try where the bisector meets the rim.
  if (py !== 0) {
    for (const edge of [-FLOOR_EDGE_UNITS, FLOOR_EDGE_UNITS]) {
      const t = (edge - my) / py;
      const x = mx + px * t;
      if (ok(x, edge)) return { x, y: edge };
    }
  }
  return null;
}

const RIM_CASCADE_CHANCE: Record<string, { flowing: number; dry: number }> = {
  pristine: { flowing: 0.45, dry: 0 },
  weathered: { flowing: 0.4, dry: 0.05 },
  failing: { flowing: 0.2, dry: 0.25 },
  wrecked: { flowing: 0.06, dry: 0.35 },
};

/** Province node: site, height, rain, rim cascade, neighbours and the drainage choice. */
export function provinceNode(ctx: RingContext, id: number): ProvinceNode {
  const g = ringWaterGraph(ctx);
  const memo = g.nodes.get(id);
  if (memo) return memo;
  const { cellS, cellU } = provinceCellOf(ctx, id);
  const x = siteX(ctx, cellS, cellU);
  const y = siteY(ctx, cellS, cellU);
  const repM = repHeight(ctx, id);
  const sea = repM <= SEA_LEVEL_M;

  // Rainfall from the shared climate fields (23 "Climate"), read once at the site. x and y
  // are province grid units: x around the ring (may be unwrapped), y in [-2, 2] across it.
  const rainMm = climateInto(
    ctx,
    floorMod(x / ctx.provincePeriodS, 1),
    clamp(y / (PROVINCE_U_CELLS * 0.5), -1, 1),
    climateScratch,
    repM,
  ).rainMm;

  // Rim cascade: only provinces that own the rim edge straight out from their site.
  let cascade: 0 | 1 | 2 = 0;
  let cascadeSide: -1 | 0 | 1 = 0;
  let cascadeQ = 0;
  let cascadeDropM = 0;
  const side: -1 | 1 = y < 0 ? -1 : 1;
  const rimY = side * (PROVINCE_U_CELLS * 0.5) * (1 - 1e-9);
  nearestCell(ctx, x, rimY);
  if (nearest.cx === cellS && nearest.cy === cellU) {
    const chance = RIM_CASCADE_CHANCE[ctx.spec.condition] ?? { flowing: 0.4, dry: 0 };
    const r = toUnit(hash2(g.netSeed, id, 0x5249_4d00));
    if (r < chance.flowing) cascade = 1;
    else if (r < chance.flowing + chance.dry) cascade = 2;
    if (cascade !== 0) {
      cascadeSide = side;
      const r2 = toUnit(hash2(g.netSeed, id, 0x5249_4d01));
      cascadeDropM = 2000 + 4000 * r2;
      cascadeQ = cascade === 1 ? 40 + 360 * toUnit(hash2(g.netSeed, id, 0x5249_4d02)) : 0;
    }
  }

  const neighbours = neighboursOf(ctx, id);
  let down = -1;
  if (!sea) {
    // Among the lower neighbours, the one whose shared border is lowest on the ground.
    let best = Number.POSITIVE_INFINITY;
    for (const nb of neighbours) {
      if (!lowerThan(ctx, nb, id)) continue;
      const p = crossingPointUnits(ctx, id, nb);
      if (!p) continue; // their shared border never reaches the floor
      const h = coarseHeightAtUnits(ctx, p.x, p.y);
      if (h < best) {
        best = h;
        down = nb;
      }
    }
  }
  const node: ProvinceNode = {
    id,
    cx: cellS,
    cy: cellU,
    x,
    y,
    repM,
    sea,
    rainMm,
    cascade,
    cascadeSide,
    cascadeQ,
    cascadeDropM,
    neighbours,
    down,
  };
  g.nodes.set(id, node);
  return node;
}

/** Seconds in a year of 365.25 days. */
export const SECONDS_PER_YEAR = 31_557_600;
/** Share of rain that runs off into rivers (the rest evaporates or soaks away). */
export const RUNOFF_FRACTION = 0.4;

/**
 * Rivers lose water to evaporation and seepage along their course, so discharge saturates
 * instead of growing without bound over provinces larger than continents (great rings):
 * `q * MAX / (q + MAX)`, a little above the Amazon's mean discharge.
 */
export const MAX_DISCHARGE_M3S = 300_000;

export function saturateDischarge(q: number): number {
  return (q * MAX_DISCHARGE_M3S) / (q + MAX_DISCHARGE_M3S);
}

/** Approximate floor area of a province, m² (one grid cell; edge rows are slivers). */
export function provinceAreaEstimate(ctx: RingContext, cy: number): number {
  const full = unitS(ctx) * unitU(ctx);
  return cy === PROVINCE_ROW_MIN || cy === PROVINCE_ROW_MAX ? full * 0.15 : full;
}

/** Province ids that drain straight into `id`, sorted ascending. */
export function upstreamOf(ctx: RingContext, id: number): number[] {
  const node = provinceNode(ctx, id);
  const out: number[] = [];
  for (const nb of node.neighbours) {
    if (provinceNode(ctx, nb).down === id) out.push(nb);
  }
  return out;
}

/**
 * Discharge, m³/s, that leaves province `id` toward its downstream province: its own runoff
 * plus its rim cascade plus everything flowing in. Computed without recursion (basins can be
 * thousands of provinces deep) and memoised per ring.
 */
export function outflowDischarge(ctx: RingContext, id: number): number {
  const g = ringWaterGraph(ctx);
  const memo = g.outQ.get(id);
  if (memo !== undefined) return memo;
  // Post-order walk of the upstream tree with an explicit stack.
  const stack: number[] = [id];
  const expanded = new Set<number>();
  while (stack.length > 0) {
    const top = stack[stack.length - 1] as number;
    if (g.outQ.has(top)) {
      stack.pop();
      continue;
    }
    const ups = upstreamOf(ctx, top);
    if (!expanded.has(top)) {
      expanded.add(top);
      for (const u of ups) if (!g.outQ.has(u)) stack.push(u);
      continue;
    }
    stack.pop();
    const node = provinceNode(ctx, top);
    const localQ =
      (node.rainMm * 0.001 * provinceAreaEstimate(ctx, node.cy) * RUNOFF_FRACTION) /
      SECONDS_PER_YEAR;
    let q = localQ + node.cascadeQ;
    let perennialQ = (node.rainMm >= DRY_RAIN_MM ? localQ : 0) + node.cascadeQ;
    for (const u of ups) {
      q += g.outQ.get(u) ?? 0;
      perennialQ += g.outPerennialQ.get(u) ?? 0;
    }
    const sat = saturateDischarge(q);
    g.outQ.set(top, sat);
    g.outPerennialQ.set(top, q > 0 ? perennialQ * (sat / q) : 0);
  }
  return g.outQ.get(id) as number;
}

/**
 * Perennial portion of the discharge leaving province `id`, m³/s: runoff from non-arid
 * provinces (`rainMm >= DRY_RAIN_MM`) plus flowing rim cascades, scaled identically through
 * discharge saturation so ring-scale and lattice-scale accounting agree on mixed-source flows.
 */
export function outflowPerennialDischarge(ctx: RingContext, id: number): number {
  outflowDischarge(ctx, id);
  return ringWaterGraph(ctx).outPerennialQ.get(id) ?? 0;
}

/**
 * Whether the river leaving province `id` is dry most of the time (ephemeral): true when less
 * than half of its ring-scale discharge comes from non-arid provinces or flowing rim cascades.
 */
export function outflowEphemeral(ctx: RingContext, id: number): boolean {
  const q = outflowDischarge(ctx, id);
  const perennialQ = outflowPerennialDischarge(ctx, id);
  return q > 0 ? perennialQ < 0.5 * q : provinceNode(ctx, id).rainMm < DRY_RAIN_MM;
}

/** Euclidean distance helper on detmath's sqrt (exactly rounded, the same everywhere). */
export function dist(dx: number, dy: number): number {
  return dsqrt(dx * dx + dy * dy);
}
