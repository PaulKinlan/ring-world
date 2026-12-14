// Allocation-free per-sweep probe cache, padded region carve cache, and O(1) empty-cell
// carve bypass for `ground.ts` (`#6126`, `#5376`): preserves 0-ULP bit-exact parity.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { hash2, toUnit } from '@arcward/rng';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import type { ProvinceCarve } from '../water/carve/prepare.ts';
import { carveInSet, carvePoint, createCarveSet, gatherRegion } from '../water/carve/valley.ts';
import type { FineCarveGrid } from '../water/fine/carve.ts';
import { interiorRimU, needsFineLattice } from '../water/fine/sublattice.ts';
import { evalBaseHeightNormalised } from './layers.ts';

const PROBE_CACHE_CAP = 512;
const PROBE_CACHE_MASK = PROBE_CACHE_CAP - 1;
const MAX_GATHER_SPAN_M = 256;
const REGION_PAD_HALF_M = 48;
const REGION_PAD_EXTRA_M = 8;

const GULLY_HALF_M = 2.5;
const GULLY_SPACING_M = 160;
const MEANDER_WAVE_M = 90;
const MEANDER_SHARE = 0.18;
const GULLY_DI = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const GULLY_DJ = [0, 1, 1, 1, 0, -1, -1, -1] as const;

export type HeightSampler = (ts0: number, s: number, u: number) => number;

/**
 * Fixed-size 2-way associative `(ts0, s, u) -> z` float64 cache cleared in O(1) via generation
 * counter so vertical/repeated sweep probes skip redundant height evaluations with 0-ULP parity.
 */
interface SweepProbeCache {
  readonly cachedNormalised: HeightSampler;
  readonly cachedWrapped: HeightSampler;
  beginSweep(): void;
}

export function createSweepProbeCache(
  sampleNormalised: HeightSampler,
  sampleWrapped: HeightSampler,
): SweepProbeCache {
  const gen = new Uint32Array(PROBE_CACHE_CAP);
  const kTs0 = new Float64Array(PROBE_CACHE_CAP);
  const kS = new Float64Array(PROBE_CACHE_CAP);
  const kU = new Float64Array(PROBE_CACHE_CAP);
  const valZ = new Float64Array(PROBE_CACHE_CAP);
  let sweepGen = 1;

  const lookupOrEval = (ts0: number, s: number, u: number, fn: HeightSampler): number => {
    const idx =
      (Math.imul((ts0 | 0) ^ ((s * 1024) | 0), 0x9e37_79b1) ^ ((u * 1024) | 0)) & PROBE_CACHE_MASK;
    const g = sweepGen;
    if (
      gen[idx] === g &&
      kTs0[idx] === ts0 &&
      kS[idx] === s &&
      kU[idx] === u &&
      (s !== 0 || Object.is(kS[idx], s)) &&
      (u !== 0 || Object.is(kU[idx], u))
    ) {
      return valZ[idx] as number;
    }
    const alt = idx ^ 1;
    if (
      gen[alt] === g &&
      kTs0[alt] === ts0 &&
      kS[alt] === s &&
      kU[alt] === u &&
      (s !== 0 || Object.is(kS[alt], s)) &&
      (u !== 0 || Object.is(kU[alt], u))
    ) {
      return valZ[alt] as number;
    }
    const z = fn(ts0, s, u);
    const dst = gen[idx] !== g ? idx : gen[alt] !== g ? alt : idx;
    gen[dst] = g;
    kTs0[dst] = ts0;
    kS[dst] = s;
    kU[dst] = u;
    valZ[dst] = z;
    return z;
  };

  return {
    beginSweep(): void {
      sweepGen = (sweepGen + 1) >>> 0;
      if (sweepGen === 0) {
        gen.fill(0);
        sweepGen = 1;
      }
    },
    cachedNormalised(ts0: number, s: number, u: number): number {
      return lookupOrEval(ts0, s, u, sampleNormalised);
    },
    cachedWrapped(ts0: number, s: number, u: number): number {
      return lookupOrEval(ts0, s, u, sampleWrapped);
    },
  };
}

export interface RimBoundsOut {
  blocked: boolean;
  blockedU: number;
  blockedSide: number;
  tMax: number;
  rimSide: number;
}

/** Allocation-free rim-wall clamp computation against `u = ±uLimit`. */
export function computeRimBoundsInto(
  originU: number,
  destU: number,
  du: number,
  uLimit: number,
  out: RimBoundsOut,
): void {
  if (originU > uLimit && du >= 0) {
    out.blocked = true;
    out.blockedU = uLimit;
    out.blockedSide = -1;
    out.tMax = 0;
    out.rimSide = -1;
    return;
  }
  if (originU < -uLimit && du <= 0) {
    out.blocked = true;
    out.blockedU = -uLimit;
    out.blockedSide = 1;
    out.tMax = 0;
    out.rimSide = 1;
    return;
  }
  out.blocked = false;
  if (destU > uLimit && du > 0) {
    out.tMax = Math.max(0, (uLimit - originU) / du);
    out.rimSide = -1;
    return;
  }
  if (destU < -uLimit && du < 0) {
    out.tMax = Math.max(0, (-uLimit - originU) / du);
    out.rimSide = 1;
    return;
  }
  out.tMax = 1;
  out.rimSide = 0;
}

function vnoise1(seed: number, line: number, x: number): number {
  const x0 = Math.floor(x);
  const f = x - x0;
  const a = toUnit(hash2(seed, line, x0));
  const b = toUnit(hash2(seed, line, x0 + 1));
  return a + (b - a) * (f * f * (3 - 2 * f));
}

function boxIntersectsGullyBand(
  p: ProvinceCarve,
  cell: number,
  dir: number,
  rs0: number,
  rs1: number,
  ru0: number,
  ru1: number,
): boolean {
  if (!Number.isInteger(dir) || dir < 0 || dir >= 8) return false;
  const cM = p.cellM;
  if (!Number.isFinite(cM) || cM <= 0 || !Number.isInteger(p.nx) || p.nx <= 0) return false;
  const i = cell % p.nx;
  const j = (cell - i) / p.nx;
  const lx0 = rs0 - i * cM;
  const lx1 = rs1 - i * cM;
  const ly0 = ru0 - j * cM;
  const ly1 = ru1 - j * cM;
  if (lx1 <= 0 || lx0 >= cM || ly1 <= 0 || ly0 >= cM) return false;
  const diag = (dir & 1) === 1;
  const ex = diag ? (GULLY_DI[dir] as number) * Math.SQRT1_2 : (GULLY_DI[dir] as number);
  const ey = diag ? (GULLY_DJ[dir] as number) * Math.SQRT1_2 : (GULLY_DJ[dir] as number);
  const aMin = (ex >= 0 ? lx0 * ex : lx1 * ex) + (ey >= 0 ? ly0 * ey : ly1 * ey);
  const aMax = (ex >= 0 ? lx1 * ex : lx0 * ex) + (ey >= 0 ? ly1 * ey : ly0 * ey);
  const cMin = (-ey >= 0 ? lx0 * -ey : lx1 * -ey) + (ex >= 0 ? ly0 * ex : ly1 * ex);
  const cMax = (-ey >= 0 ? lx1 * -ey : lx0 * -ey) + (ex >= 0 ? ly1 * ex : ly0 * ex);
  if (!(cMin > -1e9 && cMax < 1e9)) return true;

  const line0 = Math.floor(cMin / GULLY_SPACING_M);
  const line1 = Math.floor(cMax / GULLY_SPACING_M);
  const seed = (p.provinceId * 0x9e37_79b1 + cell) | 0;
  const mSeed = seed ^ 0x51ed;
  const xMin = aMin / MEANDER_WAVE_M;
  const xMax = aMax / MEANDER_WAVE_M;
  const mx0 = Math.floor(xMin);
  const mx1 = Math.floor(xMax);
  for (let line = line0; line <= line1; line++) {
    const jitter = (toUnit(hash2(seed, line, 7)) - 0.5) * 0.4;
    const baseC = (line + 0.5 + jitter) * GULLY_SPACING_M;
    const reach = MEANDER_SHARE * GULLY_SPACING_M + GULLY_HALF_M + 1e-2;
    if (cMax <= baseC - reach || cMin >= baseC + reach) continue;
    let meanMin = 1;
    let meanMax = 0;
    if (mx1 - mx0 <= 2) {
      const mAt0 = vnoise1(mSeed, line, xMin);
      const mAt1 = vnoise1(mSeed, line, xMax);
      meanMin = Math.min(mAt0, mAt1);
      meanMax = Math.max(mAt0, mAt1);
      for (let xm = mx0 + 1; xm <= mx1; xm++) {
        const mv = toUnit(hash2(mSeed, line, xm));
        if (mv < meanMin) meanMin = mv;
        if (mv > meanMax) meanMax = mv;
      }
    } else {
      meanMin = 0;
      meanMax = 1;
    }
    const cLo =
      (line + 0.5 + jitter + (meanMin - 0.5) * 2 * MEANDER_SHARE) * GULLY_SPACING_M -
      GULLY_HALF_M -
      1e-3;
    const cHi =
      (line + 0.5 + jitter + (meanMax - 0.5) * 2 * MEANDER_SHARE) * GULLY_SPACING_M +
      GULLY_HALF_M +
      1e-3;
    if (cMax >= cLo && cMin <= cHi) return true;
  }
  return false;
}

function fineBlockAt(fg: FineCarveGrid, bi: number, bj: number): ProvinceCarve | null {
  const row = bj - fg.bj0;
  if (row < 0 || row >= fg.rows) return null;
  let col = bi - fg.bi0;
  if (col < 0 || col >= fg.blocksAround) col = floorMod(col, fg.blocksAround);
  return col >= fg.cols ? null : (fg.blocks[row * fg.cols + col] ?? null);
}

function relSInBlock(p: ProvinceCarve, sAbs: number, C: number): number {
  let r = sAbs - p.originS;
  if (r > (p.spanS + C) * 0.5) r -= C;
  else if (r < (p.spanS - C) * 0.5) r += C;
  return r;
}

/**
 * Exact 0-ULP proof that `[sAbsLo, sAbsHi] x [uLo, uHi]` intersects zero gullies, zero river
 * segment buckets, and zero lakes inside `fg`; false positives never occur (conservatively returns false).
 */
function isFineRegionEmptyExact(
  fg: FineCarveGrid,
  C: number,
  halfWidthM: number,
  sAbsLo: number,
  sAbsHi: number,
  uLo: number,
  uHi: number,
): boolean {
  if (fg.cols <= 0 || fg.rows <= 0) return true;
  const spanS = sAbsHi - sAbsLo;
  if (!(C > 0 && halfWidthM > 0 && spanS >= 0 && spanS < C * 0.45)) return false;
  if (sAbsLo < 0 || sAbsHi >= C) return false;
  const blockM = fg.blockM;
  const cellM = fg.cellM;

  // 1. Gullies over [sAbsLo, sAbsHi] x [interiorRimU(uLo..uHi)]
  const uInLo = interiorRimU(uLo, halfWidthM);
  const uInHi = interiorRimU(uHi, halfWidthM);
  const uG0 = Math.min(uInLo, uInHi);
  const uG1 = Math.max(uInLo, uInHi);
  const gBi0 = Math.floor(sAbsLo / blockM);
  const gBi1 = Math.floor(sAbsHi / blockM);
  const gBj0 = Math.floor(uG0 / blockM);
  const gBj1 = Math.floor(uG1 / blockM);
  for (let bj = gBj0; bj <= gBj1; bj++) {
    for (let bi = gBi0; bi <= gBi1; bi++) {
      const p = fineBlockAt(fg, floorMod(bi, fg.blocksAround), bj);
      if (!p) continue;
      const rs0 = relSInBlock(p, sAbsLo, C);
      const rs1 = relSInBlock(p, sAbsHi, C);
      if (rs1 < rs0 || rs1 - rs0 > spanS + 1e-6) return false;
      const ci0 = Math.max(0, Math.floor(rs0 / p.cellM));
      const ci1 = Math.min(p.nx - 1, Math.floor(rs1 / p.cellM));
      const cj0 = Math.max(0, Math.floor((uG0 - p.originU) / p.cellM));
      const cj1 = Math.min(p.ny - 1, Math.floor((uG1 - p.originU) / p.cellM));
      for (let cj = cj0; cj <= cj1; cj++) {
        for (let ci = ci0; ci <= ci1; ci++) {
          const cell = cj * p.nx + ci;
          const dir = p.gullyDir[cell] as number;
          if (
            dir !== 255 &&
            boxIntersectsGullyBand(p, cell, dir, rs0, rs1, uG0 - p.originU, uG1 - p.originU)
          ) {
            return false;
          }
        }
      }
    }
  }

  // 2. River/stream segments over [sAbsLo - cellM, sAbsHi + cellM] x [uLo - cellM, uHi + cellM]
  if (fg.hasSegments) {
    const sBi0 = Math.floor((sAbsLo - cellM) / blockM);
    const sBi1 = Math.floor((sAbsHi + cellM) / blockM);
    const sBj0 = Math.floor((uLo - cellM) / blockM);
    const sBj1 = Math.floor((uHi + cellM) / blockM);
    for (let bj = sBj0; bj <= sBj1; bj++) {
      for (let bi = sBi0; bi <= sBi1; bi++) {
        const p = fineBlockAt(fg, floorMod(bi, fg.blocksAround), bj);
        if (!p || p.count === 0) continue;
        const pad = p.bucketPad ?? 0;
        const bnx = p.nx + 2 * pad;
        const bny = p.ny + 2 * pad;
        const rs0 = relSInBlock(p, sAbsLo, C);
        const rs1 = relSInBlock(p, sAbsHi, C);
        if (rs1 < rs0 || rs1 - rs0 > spanS + 1e-6) return false;
        const bci0 = Math.max(0, Math.floor(rs0 / p.cellM) + pad);
        const bci1 = Math.min(bnx - 1, Math.floor(rs1 / p.cellM) + pad);
        const bcj0 = Math.max(0, Math.floor((uLo - p.originU) / p.cellM) + pad);
        const bcj1 = Math.min(bny - 1, Math.floor((uHi - p.originU) / p.cellM) + pad);
        for (let bcj = bcj0; bcj <= bcj1; bcj++) {
          const row = bcj * bnx;
          for (let bci = bci0; bci <= bci1; bci++) {
            const bcell = row + bci;
            if ((p.bucketStart[bcell] as number) < (p.bucketStart[bcell + 1] as number)) {
              return false;
            }
          }
        }
      }
    }
  }

  // 3. Cross-block 2x2 lake stencil over [sAbsLo, sAbsHi] x [uLo, uHi]
  if (fg.hasLakes) {
    const subDiv = fg.subDiv;
    const cellsAround = fg.blocksAround * subDiv;
    const giMin = Math.floor(sAbsLo / cellM - 0.5);
    const giMax = Math.floor(sAbsHi / cellM - 0.5) + 1;
    const gjMin = Math.floor(uLo / cellM - 0.5);
    const gjMax = Math.floor(uHi / cellM - 0.5) + 1;
    for (let gj = gjMin; gj <= gjMax; gj++) {
      const bj = Math.floor(gj / subDiv);
      const lj = gj - bj * subDiv;
      for (let giRaw = giMin; giRaw <= giMax; giRaw++) {
        const gi = floorMod(giRaw, cellsAround);
        const bi = Math.floor(gi / subDiv);
        const li = gi - bi * subDiv;
        const p = fineBlockAt(fg, bi, bj);
        if (p && p.lakeLevel.length > 0 && (p.lakeIndex[lj * p.nx + li] as number) !== 0xffff) {
          return false;
        }
      }
    }
  }

  return true;
}

export interface RingSweepSampler {
  readonly sampleNormalised: HeightSampler;
  readonly sampleWrapped: HeightSampler;
  beginSweep(start: RingPos, ds: number, du: number, radiusM: number): void;
  endSweep(): void;
}

/**
 * Gathers river/lake/gully carve contributors over a padded region on fine-lattice rings
 * and caches both the `CarveSet` and empty-subbox status across consecutive sweeps.
 */
export function createRingSweepSampler(ctx: RingContext): RingSweepSampler {
  const C = ctx.spec.circumferenceM;
  const halfWidthM = ctx.halfWidthM;
  const tilesAround0 = ctx.tilesAround0;
  const halfTiles = tilesAround0 * 0.5;
  const useFine = needsFineLattice(ctx);
  const sweepCarveSet = createCarveSet();
  let active = false;
  let hasCached = false;
  let emptyCarve = false;
  let emptySubBox = false;
  let boxTs0 = 0;
  let minSRel = 0;
  let maxSRel = 0;
  let minU = 0;
  let maxU = 0;
  let subBoxTs0 = 0;
  let subMinSRel = 0;
  let subMaxSRel = 0;
  let subMinU = 0;
  let subMaxU = 0;

  const evalHeightAtNormalised = (ts0: number, s: number, u: number): number => {
    const uSafe = Number.isFinite(u) ? u : 0;
    const base = evalBaseHeightNormalised(ctx, ts0, s, uSafe, TERRAIN_OCTAVES);
    if (active && emptySubBox && uSafe >= subMinU && uSafe <= subMaxU) {
      let dSub = ts0 - subBoxTs0;
      if (dSub > halfTiles) dSub -= tilesAround0;
      else if (dSub < -halfTiles) dSub += tilesAround0;
      const sSub = dSub * TILE_BASE_M + s;
      if (sSub >= subMinSRel && sSub <= subMaxSRel) return base;
    }
    if (active && uSafe >= minU && uSafe <= maxU) {
      let dTile = ts0 - boxTs0;
      if (dTile > halfTiles) dTile -= tilesAround0;
      else if (dTile < -halfTiles) dTile += tilesAround0;
      const sRel = dTile * TILE_BASE_M + s;
      if (sRel >= minSRel && sRel <= maxSRel) {
        if (emptyCarve) return base;
        return carveInSet(sweepCarveSet, ts0 * TILE_BASE_M + s, uSafe, base, true, null);
      }
    }
    return carvePoint(ctx, ts0, s, uSafe, base, true, null);
  };

  const evalHeightWrapped = (ts0: number, s: number, u: number): number => {
    if (ts0 >= 0 && ts0 < tilesAround0 && Number.isInteger(ts0) && s >= 0 && s < TILE_BASE_M) {
      return evalHeightAtNormalised(ts0, s, u);
    }
    let nTs0 = Number.isFinite(ts0) ? ts0 : 0;
    let nS = Number.isFinite(s) ? s : 0;
    if (nS < 0 || nS >= TILE_BASE_M) {
      let carry = Math.floor(nS / TILE_BASE_M);
      nS -= carry * TILE_BASE_M;
      if (nS >= TILE_BASE_M) {
        nS = 0;
        carry += 1;
      } else if (nS < 0) {
        nS = 0;
      }
      if (carry < 0 || carry >= tilesAround0) carry = floorMod(carry, tilesAround0);
      if (nTs0 < 0 || nTs0 >= tilesAround0) nTs0 = floorMod(nTs0, tilesAround0);
      nTs0 += carry;
    }
    if (nTs0 < 0 || nTs0 >= tilesAround0) nTs0 = floorMod(nTs0, tilesAround0);
    return evalHeightAtNormalised(nTs0, nS, u);
  };

  return {
    sampleNormalised: evalHeightAtNormalised,
    sampleWrapped: evalHeightWrapped,
    beginSweep(start: RingPos, ds: number, du: number, radiusM: number): void {
      const margin = radiusM + 1.5;
      const sLo = Math.min(start.s, start.s + ds) - margin;
      const sHi = Math.max(start.s, start.s + ds) + margin;
      const uLo = Math.min(start.u, start.u + du) - margin;
      const uHi = Math.max(start.u, start.u + du) + margin;
      if (
        !Number.isFinite(sLo) ||
        !Number.isFinite(sHi) ||
        !Number.isFinite(uLo) ||
        !Number.isFinite(uHi) ||
        sHi - sLo > MAX_GATHER_SPAN_M ||
        uHi - uLo > MAX_GATHER_SPAN_M
      ) {
        active = false;
        emptySubBox = false;
        return;
      }

      if (useFine && hasCached && sweepCarveSet.fineGrid !== null && uLo >= minU && uHi <= maxU) {
        let dTile = start.ts0 - boxTs0;
        if (dTile > halfTiles) dTile -= tilesAround0;
        else if (dTile < -halfTiles) dTile += tilesAround0;
        const sOff = dTile * TILE_BASE_M;
        if (sLo + sOff >= minSRel && sHi + sOff <= maxSRel) {
          active = true;
          subBoxTs0 = start.ts0;
          subMinSRel = sLo;
          subMaxSRel = sHi;
          subMinU = uLo;
          subMaxU = uHi;
          emptySubBox = emptyCarve
            ? true
            : isFineRegionEmptyExact(
                sweepCarveSet.fineGrid,
                C,
                halfWidthM,
                start.ts0 * TILE_BASE_M + sLo,
                start.ts0 * TILE_BASE_M + sHi,
                uLo,
                uHi,
              );
          return;
        }
      }

      const sCenter = (sLo + sHi) * 0.5;
      const uCenter = (uLo + uHi) * 0.5;
      boxTs0 = start.ts0;
      if (useFine) {
        const halfS = Math.max(REGION_PAD_HALF_M, (sHi - sLo) * 0.5 + REGION_PAD_EXTRA_M);
        const halfU = Math.max(REGION_PAD_HALF_M, (uHi - uLo) * 0.5 + REGION_PAD_EXTRA_M);
        if (halfS * 2 <= MAX_GATHER_SPAN_M && halfU * 2 <= MAX_GATHER_SPAN_M) {
          minSRel = sCenter - halfS;
          maxSRel = sCenter + halfS;
          minU = uCenter - halfU;
          maxU = uCenter + halfU;
        } else {
          minSRel = sLo;
          maxSRel = sHi;
          minU = uLo;
          maxU = uHi;
        }
      } else {
        minSRel = sLo;
        maxSRel = sHi;
        minU = uLo;
        maxU = uHi;
      }

      gatherRegion(
        ctx,
        start.ts0 * TILE_BASE_M + (minSRel + maxSRel) * 0.5,
        (maxSRel - minSRel) * 0.5,
        minU,
        maxU,
        sweepCarveSet,
      );
      emptyCarve = sweepCarveSet.provinces.length === 0 && sweepCarveSet.fineGrid === null;
      hasCached = useFine && sweepCarveSet.fineGrid !== null;
      active = true;
      subBoxTs0 = start.ts0;
      subMinSRel = sLo;
      subMaxSRel = sHi;
      subMinU = uLo;
      subMaxU = uHi;
      emptySubBox =
        emptyCarve ||
        (sweepCarveSet.fineGrid !== null &&
          isFineRegionEmptyExact(
            sweepCarveSet.fineGrid,
            C,
            halfWidthM,
            start.ts0 * TILE_BASE_M + sLo,
            start.ts0 * TILE_BASE_M + sHi,
            uLo,
            uHi,
          ));
    },
    endSweep(): void {
      active = false;
    },
  };
}
