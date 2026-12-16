// Region-wide Voronoi/lattice province culling for water carving (`gatherRegion`).
import { floorMod } from '@arcward/core';
import { hash2 } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import { gatherFineCarves } from '../fine/carve.ts';
import { needsFineLattice } from '../fine/sublattice.ts';
import {
  PROVINCE_ROW_MAX,
  PROVINCE_ROW_MIN,
  provinceIdOf,
  unitS,
  unitU,
} from '../network/province.ts';
import {
  latticeCellM,
  type ProvinceLatticeBounds,
  provinceLatticeBoundsInto,
} from '../network/tree.ts';
import { gatherRadiusM, provinceCarve } from './prepare.ts';
import type { CarveSet } from './valley-types.ts';

const candIds: number[] = [];
const siteXs: number[] = [];
const siteYs: number[] = [];
const siteIds: number[] = [];
const candBounds: ProvinceLatticeBounds = {
  originS: 0,
  originU: 0,
  nx: 1,
  ny: 1,
  cellM: 1024,
  spanS: 1024,
};
/** As province.ts / ring-context.ts: site jitter per 10-bit hash step. */
const JITTER_SCALE = 0.5 / 1024;

/**
 * Collect the provinces whose water can change the ground anywhere in the region
 * `[sMid - halfS, sMid + halfS] x [u0, u1]` (metres; s absolute, may wrap).
 */
export function gatherRegion(
  ctx: RingContext,
  sMid: number,
  halfS: number,
  u0: number,
  u1: number,
  set: CarveSet,
): void {
  if (!set || typeof set !== 'object') return;
  set.ctx = ctx && typeof ctx === 'object' ? ctx : null;
  set.provinces.length = 0;
  set.fineGrid = null;
  if (
    set.ctx === null ||
    !ctx.spec ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(sMid) ||
    !Number.isFinite(halfS) ||
    !Number.isFinite(u0) ||
    !Number.isFinite(u1) ||
    halfS < 0 ||
    u1 < u0
  ) {
    return;
  }
  if (needsFineLattice(ctx)) {
    gatherFineCarves(ctx, sMid, halfS, u0, u1, set.provinces, set.fineGridBuf);
    if (set.fineGridBuf.cols > 0 && set.fineGridBuf.rows > 0) {
      set.fineGrid = set.fineGridBuf;
    }
    return;
  }
  const C = ctx.spec.circumferenceM;
  const Ls = unitS(ctx);
  const Lu = unitU(ctx);
  const minUnit = Math.min(Ls, Lu);
  if (
    !Number.isFinite(minUnit) ||
    minUnit <= 0 ||
    !Number.isFinite(ctx.provincePeriodS) ||
    ctx.provincePeriodS <= 0
  ) {
    return;
  }
  const half = ctx.halfWidthM;
  const cM = latticeCellM(ctx);
  if (!Number.isFinite(half) || half <= 0 || !Number.isFinite(cM) || cM <= 0) {
    return;
  }
  // Every province lattice box sits within `[floor(-half / cM) * cM, ceil(half / cM) * cM]` in u.
  const minOriginU = Math.floor(-half / cM) * cM;
  const maxEndU = Math.ceil(half / cM) * cM;
  if (Math.floor((u1 - minOriginU) / cM) < -1 || u0 >= maxEndU + cM) {
    return;
  }
  const halfU = (u1 - u0) * 0.5;
  const uMid = u0 + halfU;
  const rUnits = (Math.sqrt(halfS * halfS + halfU * halfU) + gatherRadiusM(ctx)) / minUnit;
  if (!Number.isFinite(halfU) || !Number.isFinite(uMid) || !Number.isFinite(rUnits)) {
    return;
  }
  const x = floorMod(sMid, C) / Ls;
  const y = (uMid < -half ? -half : Math.min(uMid, half)) / Lu;
  const k = 1 + Math.ceil(rUnits);
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  if (
    !Number.isSafeInteger(k) ||
    !Number.isSafeInteger(ix - k) ||
    !Number.isSafeInteger(ix + k) ||
    !Number.isSafeInteger(iy - k) ||
    !Number.isSafeInteger(iy + k)
  ) {
    return;
  }

  let ns = 0;
  let best = Number.POSITIVE_INFINITY;
  let ai = -1;
  for (let cy = iy - k; cy <= iy + k; cy++) {
    if (cy < PROVINCE_ROW_MIN || cy > PROVINCE_ROW_MAX) continue;
    for (let cx = ix - k; cx <= ix + k; cx++) {
      const wx = floorMod(cx, ctx.provincePeriodS);
      const h = hash2(ctx.provinceSeed, wx, cy);
      const sx = cx + 0.25 + (h & 0x3ff) * JITTER_SCALE;
      const sy = cy + 0.25 + ((h >>> 10) & 0x3ff) * JITTER_SCALE;
      siteXs[ns] = sx;
      siteYs[ns] = sy;
      siteIds[ns] = provinceIdOf(wx, cy);
      const dx = x - sx;
      const dy = y - sy;
      const d2 = dx * dx + dy * dy;
      if (d2 < best) {
        best = d2;
        ai = ns;
      }
      ns++;
    }
  }
  if (ai < 0 || ns === 0) return;
  const ax = siteXs[ai] as number;
  const ay = siteYs[ai] as number;
  candIds.length = 0;
  for (let i = 0; i < ns; i++) {
    if (i !== ai) {
      const bx = siteXs[i] as number;
      const by = siteYs[i] as number;
      const dx = x - bx;
      const dy = y - by;
      const abx = bx - ax;
      const aby = by - ay;
      const ab = Math.sqrt(abx * abx + aby * aby);
      if (ab === 0) continue;
      if ((dx * dx + dy * dy - best) / (2 * ab) >= rUnits) continue;
    }
    const id = siteIds[i] as number;
    if (!candIds.includes(id)) candIds.push(id);
  }
  candIds.sort((a, b) => a - b);
  for (const id of candIds) {
    const box = provinceLatticeBoundsInto(ctx, id, candBounds);
    let rs = sMid - box.originS;
    if (rs > (box.spanS + C) * 0.5) rs -= C;
    else if (rs < (box.spanS - C) * 0.5) rs += C;
    const bcM = box.cellM;
    if (
      Math.floor((rs + halfS) / bcM) < -1 ||
      Math.floor((rs - halfS) / bcM) > box.nx ||
      Math.floor((u1 - box.originU) / bcM) < -1 ||
      Math.floor((u0 - box.originU) / bcM) > box.ny
    ) {
      continue;
    }
    set.provinces.push(provinceCarve(ctx, id));
  }
}
