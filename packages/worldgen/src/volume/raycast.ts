// Raycast adapter backed by VolumeStore (docs/tasks/m2-digging-volume.md).
// Delegates untouched segments directly to `raycastGround` and sphere-traces across edited
// 16^3 chunk intervals with bisection refinement.
import { deltaPosS, floorMod, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { type RaycastHit, raycastGround } from '../terrain/raycast.ts';
import { sampleVolumeInto } from './field.ts';
import {
  chunkOriginS,
  VOLUME_BAND_M,
  VOLUME_CHUNK_SPAN_M,
  type VolumeChunkKey,
  type VolumeSample,
  type VolumeStore,
} from './types.ts';

const MIN_MARCH_STEP_M = 0.12;
const MAX_EDIT_MARCH_STEP_M = 0.45;
const BISECT_ITERS = 20;
const HIT_EPS_M = 1e-4;
const AABB_PAD_M = VOLUME_BAND_M + 0.5;
const MAX_STEPS = 200_000;

const originScratch: [number, number] = [0, 0];
const sampleScratch: VolumeSample = { densityM: 0, material: 0 };

function makeMiss(start: RingPos): RaycastHit {
  return { hit: false, pos: start, distM: 0, material: 0 };
}

function posAt(
  start: RingPos,
  ds: number,
  du: number,
  dh: number,
  t: number,
  tilesAround0: number,
): RingPos {
  const sOff = start.s + ds * t;
  let carry = Math.floor(sOff / TILE_BASE_M);
  let s = sOff - carry * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    carry += 1;
  } else if (s < 0) {
    s = 0;
  }
  return {
    ts0: floorMod(start.ts0 + carry, tilesAround0),
    s,
    u: start.u + du * t,
    h: start.h + dh * t,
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
    !Number.isFinite(start.ts0) ||
    !Number.isFinite(start.s) ||
    !Number.isFinite(start.u) ||
    !Number.isFinite(start.h)
  ) {
    return makeMiss({ ts0: 0, s: 0, u: 0, h: 0 });
  }
  const nStart = normalisePos(start, ctx.spec.circumferenceM);
  if (!Number.isFinite(maxDistM) || maxDistM <= 0) return makeMiss(nStart);
  const len = Math.sqrt(dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]);
  if (!Number.isFinite(len) || len <= 1e-12) return makeMiss(nStart);
  const ds = dir[0] / len;
  const du = dir[1] / len;
  const dh = dir[2] / len;

  if (store.editedChunkCount === 0) {
    return raycastGround(ctx, nStart, [ds, du, dh], maxDistM);
  }
  const intervals = editedRayIntervals(ctx, nStart, ds, du, dh, maxDistM, store.listEditedChunks());
  if (intervals.length === 0) {
    return raycastGround(ctx, nStart, [ds, du, dh], maxDistM);
  }

  const tilesAround = ctx.tilesAround0;
  let cursor = 0;
  let stepsUsed = 0;

  for (let idx = 0; idx < intervals.length; idx++) {
    const [ivStart, ivEnd] = intervals[idx] as [number, number];
    if (ivStart > cursor) {
      const segStart = cursor === 0 ? nStart : posAt(nStart, ds, du, dh, cursor, tilesAround);
      const segLen = ivStart - cursor;
      const before = raycastGround(ctx, segStart, [ds, du, dh], segLen);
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
    let curPos = posAt(nStart, ds, du, dh, t, tilesAround);
    let dPrev = sampleVolumeInto(
      ctx,
      store,
      curPos.ts0,
      curPos.s,
      curPos.u,
      curPos.h,
      sampleScratch,
    ).densityM;
    if (dPrev >= 0) {
      return { hit: true, pos: curPos, distM: t, material: sampleScratch.material };
    }

    let tPrev = t;
    let hitBracket = false;
    while (stepsUsed < MAX_STEPS && t < ivEnd) {
      stepsUsed += 1;
      const airDist = -dPrev;
      const dt = Math.max(MIN_MARCH_STEP_M, Math.min(MAX_EDIT_MARCH_STEP_M, airDist * 0.45));
      const tNext = Math.min(ivEnd, t + dt);
      const nextPos = posAt(nStart, ds, du, dh, tNext, tilesAround);
      const dNext = sampleVolumeInto(
        ctx,
        store,
        nextPos.ts0,
        nextPos.s,
        nextPos.u,
        nextPos.h,
        sampleScratch,
      ).densityM;
      if (dNext >= -HIT_EPS_M) {
        tPrev = t;
        t = tNext;
        hitBracket = true;
        break;
      }
      tPrev = t;
      t = tNext;
      curPos = nextPos;
      dPrev = dNext;
    }

    if (hitBracket) {
      let lo = tPrev;
      let hi = t;
      for (let i = 0; i < BISECT_ITERS; i++) {
        const mid = (lo + hi) * 0.5;
        const mp = posAt(nStart, ds, du, dh, mid, tilesAround);
        if (sampleVolumeInto(ctx, store, mp.ts0, mp.s, mp.u, mp.h, sampleScratch).densityM >= 0) {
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
    const after = raycastGround(ctx, afterStart, [ds, du, dh], maxDistM - cursor);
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
