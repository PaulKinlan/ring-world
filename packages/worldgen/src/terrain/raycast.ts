// Raycast against the full-detail height field from 2 m to 100+ km (plan section 7).
// Uses analytical max-height sky skipping, conservative Lipschitz sphere-tracing steps,
// and bisection refinement so narrow ridges are caught without brute-force cost.
import { floorMod, type MaterialId, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';
import { type RingContext, TERRAIN_OCTAVES } from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import type { WorldGenerator } from '../generators/types.ts';
import { evalHeightNormalised, materialAt } from './layers.ts';

/** Result of casting a ray against the ring's terrain height field. */
export interface RaycastHit {
  hit: boolean;
  pos: RingPos;
  distM: number;
  material: MaterialId;
}

/**
 * Conservative upper bound on terrain slope (rise / run) for Lipschitz stepping.
 * Covers steep ridged mountain crests, terraces and rim spill slopes without tunnelling.
 */
const LIPSCHITZ_SLOPE = 12.0;
const MAX_STEP_M = 500;
/** Explicit surface-contact tolerance (0.1 mm) for conservative grazing convergence. */
const HIT_EPS_M = 1e-4;
const BISECT_ITERS = 28;
const MAX_MARCH_STEPS = 200_000;

function safeNormaliseStart(from: RingPos, c: number, tilesAround0: number): RingPos {
  const raw = from.ts0 * TILE_BASE_M + from.s;
  if (Number.isFinite(raw)) {
    const p = normalisePos(from, c);
    if (Number.isFinite(p.ts0) && Number.isFinite(p.s)) return p;
  }
  const ts0 = floorMod(from.ts0, tilesAround0);
  const s = floorMod(from.s, c);
  const p = normalisePos({ ts0, s, u: from.u, h: from.h }, c);
  return Number.isFinite(p.ts0) && Number.isFinite(p.s)
    ? p
    : { ts0: 0, s: 0, u: from.u, h: from.h };
}

function positionAtT(
  start: RingPos,
  ds: number,
  du: number,
  dh: number,
  t: number,
  tilesAround0: number,
): RingPos {
  const sOff = start.s + ds * t;
  const u = start.u + du * t;
  const h = start.h + dh * t;
  if (!Number.isFinite(sOff) || !Number.isFinite(u) || !Number.isFinite(h)) {
    return { ts0: start.ts0, s: start.s, u: start.u, h: start.h };
  }
  let carry = Math.floor(sOff / TILE_BASE_M);
  let s = sOff - carry * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    carry += 1;
  } else if (s < 0) {
    s = 0;
  }
  const ts0Sum = start.ts0 + carry;
  const ts0 =
    ts0Sum >= 0 && ts0Sum < tilesAround0
      ? ts0Sum
      : Number.isFinite(ts0Sum)
        ? floorMod(ts0Sum, tilesAround0)
        : floorMod(floorMod(start.ts0, tilesAround0) + floorMod(carry, tilesAround0), tilesAround0);
  return {
    ts0,
    s,
    u,
    h,
  };
}

function clearanceAtT(
  ctx: RingContext,
  custom: WorldGenerator | null,
  start: RingPos,
  ds: number,
  du: number,
  dh: number,
  t: number,
): number {
  const sOff = start.s + ds * t;
  const u = start.u + du * t;
  const rayH = start.h + dh * t;
  if (!Number.isFinite(sOff) || !Number.isFinite(u) || !Number.isFinite(rayH)) {
    return Number.NaN;
  }
  let carry = Math.floor(sOff / TILE_BASE_M);
  let s = sOff - carry * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    carry += 1;
  } else if (s < 0) {
    s = 0;
  }
  const ts0Sum = start.ts0 + carry;
  const tilesAround0 = ctx.tilesAround0;
  const ts0 =
    ts0Sum >= 0 && ts0Sum < tilesAround0
      ? ts0Sum
      : Number.isFinite(ts0Sum)
        ? floorMod(ts0Sum, tilesAround0)
        : floorMod(floorMod(start.ts0, tilesAround0) + floorMod(carry, tilesAround0), tilesAround0);
  const groundH =
    custom !== null
      ? custom.heightAt(ctx, ts0, s, u)
      : evalHeightNormalised(ctx, ts0, s, u, TERRAIN_OCTAVES);
  return rayH - groundH;
}

/**
 * Cast a ray in local ring coordinates `(ds, du, dh)` from `from` up to `maxDistM` metres.
 * `dir` need not be unit length (it is normalised internally). Wraps cleanly across `s = 0`.
 */
export function raycastGround(
  ctx: RingContext,
  from: RingPos,
  dir: readonly [number, number, number],
  maxDistM: number,
): RaycastHit {
  const missWater =
    ctx && typeof ctx === 'object' && !Array.isArray(ctx) ? (ctx.materialIds?.water ?? 0) : 0;
  if (
    !ctx ||
    typeof ctx !== 'object' ||
    Array.isArray(ctx) ||
    !ctx.spec ||
    typeof ctx.spec !== 'object' ||
    Array.isArray(ctx.spec)
  ) {
    return {
      hit: false,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      distM: 0,
      material: missWater,
    };
  }
  const c = ctx.spec.circumferenceM;
  const tilesAround0 = ctx.tilesAround0;
  if (
    !from ||
    typeof from !== 'object' ||
    Array.isArray(from) ||
    !Number.isFinite(from.ts0) ||
    !Number.isFinite(from.s) ||
    !Number.isFinite(from.u) ||
    !Number.isFinite(from.h) ||
    !Number.isFinite(c) ||
    !(c > 0) ||
    !Number.isFinite(tilesAround0) ||
    !(tilesAround0 > 0) ||
    !Number.isFinite(ctx.invTilesAround0) ||
    !(ctx.invTilesAround0 > 0) ||
    !Number.isFinite(ctx.invHalfWidthM) ||
    !(ctx.invHalfWidthM > 0)
  ) {
    return {
      hit: false,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      distM: 0,
      material: missWater,
    };
  }
  const start = safeNormaliseStart(from, c, tilesAround0);
  const miss = (): RaycastHit => ({
    hit: false,
    pos: start,
    distM: 0,
    material: missWater,
  });

  if (
    maxDistM <= 0 ||
    !Number.isFinite(maxDistM) ||
    !dir ||
    typeof dir !== 'object' ||
    dir.length < 3 ||
    typeof dir[0] !== 'number' ||
    typeof dir[1] !== 'number' ||
    typeof dir[2] !== 'number'
  ) {
    return miss();
  }
  const maxAbs = Math.max(Math.abs(dir[0]), Math.abs(dir[1]), Math.abs(dir[2]));
  if (maxAbs === 0 || !Number.isFinite(maxAbs)) return miss();

  const nx = dir[0] / maxAbs;
  const ny = dir[1] / maxAbs;
  const nz = dir[2] / maxAbs;
  const nLen = Math.sqrt(nx * nx + ny * ny + nz * nz);
  const ds = nx / nLen;
  const du = ny / nLen;
  const dh = nz / nLen;
  const horiz = Math.sqrt(ds * ds + du * du);

  const custom = resolveNonDefaultGenerator(ctx.spec);
  const safeMaxHeightM = Number.isFinite(ctx.maxPossibleHeightM) ? ctx.maxPossibleHeightM : 0;
  const skyCeilingM = custom !== null ? Math.max(safeMaxHeightM, 8000) : safeMaxHeightM;

  // Starting on or below the surface is an immediate hit at distance 0.
  const c0 = clearanceAtT(ctx, custom, start, ds, du, dh, 0);
  if (!Number.isFinite(c0)) return miss();
  if (c0 <= 0) {
    return {
      hit: true,
      pos: start,
      distM: 0,
      material:
        custom !== null
          ? custom.materialAt(ctx, start.ts0, start.s, start.u, start.h - c0)
          : materialAt(ctx, start.ts0, start.s, start.u),
    };
  }

  // Analytically skip empty air above the ring's maximum possible terrain elevation.
  let t = 0;
  if (start.h > skyCeilingM) {
    if (dh >= 0) return miss();
    t = (skyCeilingM - start.h) / dh;
    if (!Number.isFinite(t) || t > maxDistM) return miss();
  }

  // A ray climbing steeper than the maximum possible terrain slope can never intersect.
  if (dh > LIPSCHITZ_SLOPE * horiz) return miss();

  // Closing rate denominator for safe Lipschitz stepping: d(clearance)/dt >= dh - L * horiz.
  const maxClosingRate = Math.max(0.25, LIPSCHITZ_SLOPE * horiz - dh);
  const invRate = 1 / maxClosingRate;

  let tPrev = t;
  let cPrev = t === 0 ? c0 : clearanceAtT(ctx, custom, start, ds, du, dh, t);
  if (!Number.isFinite(cPrev)) return miss();
  let directHitT: number | null = null;
  if (cPrev <= 0) {
    // Entered the bounding envelope already below the surface (should not happen given exact
    // skyCeilingM, but refine defensively against t = 0).
    tPrev = 0;
  } else {
    let hitBracket = false;
    for (let iter = 0; iter < MAX_MARCH_STEPS && t < maxDistM; iter++) {
      const rayH = start.h + dh * t;
      if (dh > 0 && rayH > skyCeilingM) return miss();

      // Strictly preserve the conservative Lipschitz bound (never clamp dt above cPrev / rate)
      // so grazing rays cannot jump across narrow crests. Converge via explicit HIT_EPS_M.
      let dt = cPrev * invRate;
      if (dt > MAX_STEP_M) dt = MAX_STEP_M;

      let tNext = t + dt;
      if (tNext <= t) {
        if (cPrev <= HIT_EPS_M) {
          directHitT = t;
          hitBracket = true;
          break;
        }
        // Prevent IEEE-754 ULP stagnation when `t` is large and `dt < ulp(t) / 2` (#641).
        const minStep = Math.max(t * 1e-12, 1e-9);
        tNext = t + minStep;
        if (tNext <= t) break;
      }
      if (tNext > maxDistM) tNext = maxDistM;

      const cNext = clearanceAtT(ctx, custom, start, ds, du, dh, tNext);
      if (!Number.isFinite(cNext)) return miss();
      if (cNext <= 0) {
        tPrev = t;
        t = tNext;
        hitBracket = true;
        break;
      }
      if (cNext <= HIT_EPS_M && cNext <= cPrev) {
        directHitT = tNext;
        hitBracket = true;
        break;
      }
      tPrev = t;
      t = tNext;
      cPrev = cNext;
    }

    if (!hitBracket) return miss();
  }

  let tHit: number;
  if (directHitT !== null) {
    tHit = directHitT;
  } else {
    // Refine the first crossing inside [tPrev, t] via bisection.
    let lo = tPrev;
    let hi = t;
    for (let i = 0; i < BISECT_ITERS; i++) {
      const mid = lo + (hi - lo) * 0.5;
      const cMid = clearanceAtT(ctx, custom, start, ds, du, dh, mid);
      if (!Number.isFinite(cMid)) return miss();
      if (cMid > 0) lo = mid;
      else hi = mid;
    }
    tHit = hi;
  }

  const rawPos = positionAtT(start, ds, du, dh, tHit, ctx.tilesAround0);
  const pos: RingPos = {
    ts0: rawPos.ts0 === 0 ? 0 : rawPos.ts0,
    s: rawPos.s === 0 ? 0 : rawPos.s,
    u: rawPos.u === 0 ? 0 : rawPos.u,
    h: rawPos.h === 0 ? 0 : rawPos.h,
  };
  return {
    hit: true,
    pos,
    distM: tHit === 0 ? 0 : tHit,
    material:
      custom !== null
        ? custom.materialAt(ctx, pos.ts0, pos.s, pos.u)
        : materialAt(ctx, pos.ts0, pos.s, pos.u),
  };
}
