// Raycast adapter backed by VolumeStore (docs/tasks/m2-digging-volume.md).
// Delegates untouched segments directly to `raycastGround` and sphere-traces across edited
// 16^3 chunk intervals with bisection refinement.
import { deltaPosS, floorMod, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';
import { dhypot } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import type { RaycastHit } from '../terrain/raycast.ts';
import { sampleDensityAt, sampleVolumeInto } from './field.ts';
import {
  chunkOriginS,
  VOLUME_BAND_M,
  VOLUME_CHUNK_SPAN_M,
  type VolumeChunkKey,
  type VolumeSample,
  type VolumeStore,
} from './types.ts';
import {
  evalHeightNormalisedFast,
  evalMaterialFast,
  getVolumeKernelRuntime,
} from './wasm/index.ts';
import { MAX_RAY_SLAB_CHUNKS } from './wasm/runtime.ts';

const MIN_MARCH_STEP_M = 0.12;
const MAX_EDIT_MARCH_STEP_M = 0.45;
const BISECT_ITERS = 20;
const HIT_EPS_M = 1e-4;
const AABB_PAD_M = VOLUME_BAND_M + 0.5;
const MAX_STEPS = 200_000;

const GROUND_LIPSCHITZ_SLOPE = 12.0;
const GROUND_MAX_STEP_M = 500;
const GROUND_BISECT_ITERS = 28;

const originScratch: [number, number] = [0, 0];
const sampleScratch: VolumeSample = { densityM: 0, material: 0 };
const posScratch: { ts0: number; s: number; u: number; h: number } = {
  ts0: 0,
  s: 0,
  u: 0,
  h: 0,
};

function makeMiss(start: RingPos): RaycastHit {
  return { hit: false, pos: start, distM: 0, material: 0 };
}

function makeGroundMiss(ctx: RingContext, start: RingPos): RaycastHit {
  return { hit: false, pos: start, distM: 0, material: ctx.materialIds.water };
}

function posAtInto(
  start: RingPos,
  ds: number,
  du: number,
  dh: number,
  t: number,
  tilesAround0: number,
  out: { ts0: number; s: number; u: number; h: number },
): void {
  const sOff = start.s + ds * t;
  let carry = Math.floor(sOff / TILE_BASE_M);
  let s = sOff - carry * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    carry += 1;
  } else if (s < 0) {
    s = 0;
  }
  out.ts0 = floorMod(start.ts0 + carry, tilesAround0);
  out.s = s;
  out.u = start.u + du * t;
  out.h = start.h + dh * t;
}

function posAt(
  start: RingPos,
  ds: number,
  du: number,
  dh: number,
  t: number,
  tilesAround0: number,
): RingPos {
  posAtInto(start, ds, du, dh, t, tilesAround0, posScratch);
  return { ts0: posScratch.ts0, s: posScratch.s, u: posScratch.u, h: posScratch.h };
}

function groundClearanceAtT(
  ctx: RingContext,
  start: RingPos,
  ds: number,
  du: number,
  dh: number,
  t: number,
): number {
  const sOff = start.s + ds * t;
  let carry = Math.floor(sOff / TILE_BASE_M);
  let s = sOff - carry * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    carry += 1;
  } else if (s < 0) {
    s = 0;
  }
  const ts0 = floorMod(start.ts0 + carry, ctx.tilesAround0);
  const u = start.u + du * t;
  const rayH = start.h + dh * t;
  return rayH - evalHeightNormalisedFast(ctx, ts0, s, u);
}

/**
 * Mirrors `raycastGround` (Lipschitz sphere-trace + 28-step bisection) on untouched segments
 * using Wasm-accelerated `evalBaseAt` inside `evalHeightNormalisedFast`.
 */
function raycastGroundSegmentFast(
  ctx: RingContext,
  start: RingPos,
  ds: number,
  du: number,
  dh: number,
  maxDistM: number,
): RaycastHit {
  if (maxDistM <= 0 || !Number.isFinite(maxDistM)) return makeGroundMiss(ctx, start);
  const horiz = Math.sqrt(ds * ds + du * du);

  const c0 = groundClearanceAtT(ctx, start, ds, du, dh, 0);
  if (!Number.isFinite(c0)) return makeGroundMiss(ctx, start);
  if (c0 <= 0) {
    return {
      hit: true,
      pos: start,
      distM: 0,
      material: evalMaterialFast(ctx, start.ts0, start.s, start.u),
    };
  }

  let t = 0;
  if (start.h > ctx.maxPossibleHeightM) {
    if (dh >= 0) return makeGroundMiss(ctx, start);
    t = (ctx.maxPossibleHeightM - start.h) / dh;
    if (!Number.isFinite(t) || t > maxDistM) return makeGroundMiss(ctx, start);
  }

  if (dh > GROUND_LIPSCHITZ_SLOPE * horiz) return makeGroundMiss(ctx, start);

  const maxClosingRate = Math.max(0.25, GROUND_LIPSCHITZ_SLOPE * horiz - dh);
  const invRate = 1 / maxClosingRate;

  let tPrev = t;
  let cPrev = t === 0 ? c0 : groundClearanceAtT(ctx, start, ds, du, dh, t);
  if (!Number.isFinite(cPrev)) return makeGroundMiss(ctx, start);
  let directHitT: number | null = null;
  if (cPrev <= 0) {
    tPrev = 0;
  } else {
    let hitBracket = false;
    for (let iter = 0; iter < MAX_STEPS && t < maxDistM; iter++) {
      const rayH = start.h + dh * t;
      if (dh > 0 && rayH > ctx.maxPossibleHeightM) return makeGroundMiss(ctx, start);

      let dt = cPrev * invRate;
      if (dt > GROUND_MAX_STEP_M) dt = GROUND_MAX_STEP_M;

      let tNext = t + dt;
      if (tNext <= t) {
        if (cPrev <= HIT_EPS_M) {
          directHitT = t;
          hitBracket = true;
          break;
        }
        const minStep = Math.max(t * 1e-12, 1e-9);
        tNext = t + minStep;
        if (tNext <= t) break;
      }
      if (tNext > maxDistM) tNext = maxDistM;

      const cNext = groundClearanceAtT(ctx, start, ds, du, dh, tNext);
      if (!Number.isFinite(cNext)) return makeGroundMiss(ctx, start);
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

    if (!hitBracket) return makeGroundMiss(ctx, start);
  }

  let tHit: number;
  if (directHitT !== null) {
    tHit = directHitT;
  } else {
    let lo = tPrev;
    let hi = t;
    for (let i = 0; i < GROUND_BISECT_ITERS; i++) {
      const mid = (lo + hi) * 0.5;
      if (groundClearanceAtT(ctx, start, ds, du, dh, mid) > 0) lo = mid;
      else hi = mid;
    }
    tHit = hi;
  }

  const pos = posAt(start, ds, du, dh, tHit, ctx.tilesAround0);
  return {
    hit: true,
    pos,
    distM: tHit,
    material: evalMaterialFast(ctx, pos.ts0, pos.s, pos.u),
  };
}

function slabRange(
  origin: number,
  dir: number,
  minB: number,
  maxB: number,
  tLo: number,
  tHi: number,
): [number, number] | null {
  if (Math.abs(dir) <= 1e-12) {
    return origin >= minB && origin <= maxB ? [tLo, tHi] : null;
  }
  const inv = 1 / dir;
  let t0 = (minB - origin) * inv;
  let t1 = (maxB - origin) * inv;
  if (!Number.isFinite(t0) || !Number.isFinite(t1)) return null;
  if (t0 > t1) {
    const tmp = t0;
    t0 = t1;
    t1 = tmp;
  }
  const lo = Math.max(t0, tLo);
  const hi = Math.min(t1, tHi);
  return lo <= hi ? [lo, hi] : null;
}

function editedRayIntervals(
  ctx: RingContext,
  start: RingPos,
  ds: number,
  du: number,
  dh: number,
  maxDistM: number,
  edited: readonly VolumeChunkKey[],
): [number, number][] {
  const circ = ctx.spec.circumferenceM;
  const raw: [number, number][] = [];
  const half = VOLUME_CHUNK_SPAN_M * 0.5 + AABB_PAD_M;
  for (let i = 0; i < edited.length; i++) {
    const key = edited[i] as VolumeChunkKey;
    chunkOriginS(key.cs, originScratch);
    const chunkRef: RingPos = {
      ts0: originScratch[0],
      s: originScratch[1] + VOLUME_CHUNK_SPAN_M * 0.5,
      u: (key.cu + 0.5) * VOLUME_CHUNK_SPAN_M,
      h: (key.ch + 0.5) * VOLUME_CHUNK_SPAN_M,
    };
    const relS = deltaPosS(start, chunkRef, circ);
    const rx = slabRange(0, ds, relS - half, relS + half, 0, maxDistM);
    if (!rx) continue;
    const ry = slabRange(start.u, du, chunkRef.u - half, chunkRef.u + half, rx[0], rx[1]);
    if (!ry) continue;
    const rz = slabRange(start.h, dh, chunkRef.h - half, chunkRef.h + half, ry[0], ry[1]);
    if (!rz) continue;
    raw.push(rz);
  }
  if (raw.length <= 1) return raw;
  raw.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [raw[0] as [number, number]];
  for (let i = 1; i < raw.length; i++) {
    const cur = raw[i] as [number, number];
    const prev = merged[merged.length - 1] as [number, number];
    if (cur[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], cur[1]);
    } else {
      merged.push(cur);
    }
  }
  return merged;
}

/**
 * Casts a ray from `start` along `dir` up to `maxDistM` metres against terrain plus sparse edits
 * in `store`. Untouched segments delegate straight to `raycastGround`; merged edited chunk slab
 * intervals march conservatively at sub-voxel step caps (<= `MAX_EDIT_MARCH_STEP_M`) with
 * bisection refinement so unbounded analytic base clearance cannot skip over floating fills.
 */
export function raycastVolume(
  ctx: RingContext,
  store: VolumeStore,
  start: RingPos,
  dir: readonly [number, number, number],
  maxDistM: number,
): RaycastHit {
  if (
    !ctx?.spec ||
    !store ||
    !start ||
    !dir ||
    !Number.isFinite(ctx.spec.circumferenceM) ||
    ctx.spec.circumferenceM <= 0 ||
    !Number.isFinite(ctx.tilesAround0) ||
    ctx.tilesAround0 <= 0 ||
    !Number.isFinite(start.ts0) ||
    !Number.isFinite(start.s) ||
    !Number.isFinite(start.u) ||
    !Number.isFinite(start.h)
  ) {
    return makeMiss({ ts0: 0, s: 0, u: 0, h: 0 });
  }
  const nStart = normalisePos(start, ctx.spec.circumferenceM);
  if (
    !Number.isFinite(nStart.ts0) ||
    !Number.isFinite(nStart.s) ||
    !Number.isFinite(nStart.u) ||
    !Number.isFinite(nStart.h)
  ) {
    return makeMiss({ ts0: 0, s: 0, u: 0, h: 0 });
  }
  if (!Number.isFinite(maxDistM) || maxDistM <= 0) return makeMiss(nStart);
  const dx = dir[0];
  const dy = dir[1];
  const dz = dir[2];
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || !Number.isFinite(dz)) {
    return makeMiss(nStart);
  }
  const maxAbsDir = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
  const len =
    maxAbsDir > 1e100 ? dhypot(dx, dhypot(dy, dz)) : Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (!Number.isFinite(len) || len <= 1e-12) return makeMiss(nStart);
  const ds = dx / len;
  const du = dy / len;
  const dh = dz / len;

  if (store.editedChunkCount === 0) {
    return raycastGroundSegmentFast(ctx, nStart, ds, du, dh, maxDistM);
  }
  const edited = store.listEditedChunks();
  const half = VOLUME_CHUNK_SPAN_M * 0.5 + AABB_PAD_M;
  const volRt = edited.length <= MAX_RAY_SLAB_CHUNKS ? getVolumeKernelRuntime() : null;

  let ivCount = 0;
  let tsIntervals: [number, number][] | null = null;
  if (volRt !== null) {
    for (let i = 0; i < edited.length; i++) {
      const key = edited[i] as VolumeChunkKey;
      volRt.rayCs[i] = key.cs;
      volRt.rayCu[i] = key.cu;
      volRt.rayCh[i] = key.ch;
    }
    ivCount = volRt.exports.filterAndMergeRaySlabs(
      edited.length,
      nStart.ts0,
      nStart.s,
      nStart.u,
      nStart.h,
      ds,
      du,
      dh,
      maxDistM,
      half,
      ctx.spec.circumferenceM,
    );
  } else {
    tsIntervals = editedRayIntervals(ctx, nStart, ds, du, dh, maxDistM, edited);
    ivCount = tsIntervals.length;
  }
  if (ivCount === 0) {
    return raycastGroundSegmentFast(ctx, nStart, ds, du, dh, maxDistM);
  }

  const tilesAround = ctx.tilesAround0;
  let cursor = 0;
  let stepsUsed = 0;

  for (let idx = 0; idx < ivCount; idx++) {
    const ivTuple = tsIntervals?.[idx];
    const ivStart = volRt !== null ? (volRt.rayIvStart[idx] as number) : (ivTuple?.[0] ?? 0);
    const ivEnd = volRt !== null ? (volRt.rayIvEnd[idx] as number) : (ivTuple?.[1] ?? 0);
    if (ivStart > cursor) {
      const segStart = cursor === 0 ? nStart : posAt(nStart, ds, du, dh, cursor, tilesAround);
      const segLen = ivStart - cursor;
      const before = raycastGroundSegmentFast(ctx, segStart, ds, du, dh, segLen);
      if (before.hit && before.distM < segLen) {
        return {
          hit: true,
          pos: before.pos,
          distM: cursor + before.distM,
          material: before.material,
        };
      }
    }

    let t = ivStart;
    posAtInto(nStart, ds, du, dh, t, tilesAround, posScratch);
    let dPrev = sampleDensityAt(
      ctx,
      store,
      posScratch.ts0,
      posScratch.s,
      posScratch.u,
      posScratch.h,
    );
    if (!Number.isFinite(dPrev)) {
      cursor = ivEnd;
      continue;
    }
    if (dPrev >= 0) {
      const hitPos: RingPos = {
        ts0: posScratch.ts0,
        s: posScratch.s,
        u: posScratch.u,
        h: posScratch.h,
      };
      sampleVolumeInto(ctx, store, hitPos.ts0, hitPos.s, hitPos.u, hitPos.h, sampleScratch);
      return { hit: true, pos: hitPos, distM: t, material: sampleScratch.material };
    }

    let tPrev = t;
    let hitBracket = false;
    while (stepsUsed < MAX_STEPS && t < ivEnd) {
      stepsUsed += 1;
      const airDist = -dPrev;
      const dt = Math.max(MIN_MARCH_STEP_M, Math.min(MAX_EDIT_MARCH_STEP_M, airDist * 0.45));
      const tNext = Math.min(ivEnd, t + dt);
      if (tNext <= t) break;
      posAtInto(nStart, ds, du, dh, tNext, tilesAround, posScratch);
      const dNext = sampleDensityAt(
        ctx,
        store,
        posScratch.ts0,
        posScratch.s,
        posScratch.u,
        posScratch.h,
      );
      if (!Number.isFinite(dNext)) break;
      if (dNext >= -HIT_EPS_M) {
        tPrev = t;
        t = tNext;
        hitBracket = true;
        break;
      }
      tPrev = t;
      t = tNext;
      dPrev = dNext;
    }

    if (hitBracket) {
      let lo = tPrev;
      let hi = t;
      for (let i = 0; i < BISECT_ITERS; i++) {
        const mid = (lo + hi) * 0.5;
        posAtInto(nStart, ds, du, dh, mid, tilesAround, posScratch);
        if (
          sampleDensityAt(ctx, store, posScratch.ts0, posScratch.s, posScratch.u, posScratch.h) >= 0
        ) {
          hi = mid;
        } else {
          lo = mid;
        }
      }
      const hitPos = posAt(nStart, ds, du, dh, hi, tilesAround);
      sampleVolumeInto(ctx, store, hitPos.ts0, hitPos.s, hitPos.u, hitPos.h, sampleScratch);
      return { hit: true, pos: hitPos, distM: hi, material: sampleScratch.material };
    }

    cursor = ivEnd;
  }

  if (cursor < maxDistM) {
    const afterStart = posAt(nStart, ds, du, dh, cursor, tilesAround);
    const after = raycastGroundSegmentFast(ctx, afterStart, ds, du, dh, maxDistM - cursor);
    if (after.hit) {
      return {
        hit: true,
        pos: after.pos,
        distM: cursor + after.distM,
        material: after.material,
      };
    }
  }
  return makeMiss(nStart);
}
