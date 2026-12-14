// Ray-AABB interval intersection helpers for `raycastVolume` against edited chunks.
import { deltaPosS, type RingPos } from '@arcward/core';
import type { RingContext } from '../context/ring-context.ts';
import { chunkOriginS, VOLUME_BAND_M, VOLUME_CHUNK_SPAN_M, type VolumeChunkKey } from './types.ts';

const AABB_PAD_M = VOLUME_BAND_M + 0.5;
const originScratch: [number, number] = [0, 0];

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

/** Computes sorted, merged `[tLo, tHi]` intervals where a ray intersects edited chunk AABBs. */
export function editedRayIntervals(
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
