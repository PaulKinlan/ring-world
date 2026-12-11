// Where a far fire sits on the arch, and clustering before upload. Pure float64 maths, no GPU.
import type { RingPos, RingSpec } from '@arcward/core';
import { safeSignalCairnDeltaS } from '../signal-cairns/types.ts';
import { cylinderCamRelPos } from '../wgsl/cylinder.ts';
import {
  SIGNAL_FIRES_FAR_FLOATS,
  SIGNAL_FIRES_MAX_FAR,
  SIGNAL_FIRES_MAX_NEAR,
  SIGNAL_FIRES_NEAR_MAX_DISTANCE_M,
  type SignalFireRenderInput,
} from './types.ts';

const isPos = (p: RingPos | null | undefined): p is RingPos =>
  !!p &&
  Number.isFinite(p.ts0) &&
  Number.isFinite(p.s) &&
  Number.isFinite(p.u) &&
  Number.isFinite(p.h);

/**
 * Camera-relative position of a fire on the ring (x along +s, y along +u, z up), the same
 * cylinder placement the terrain uses. False when either position is not finite.
 */
export function farFireRelPosInto(
  ring: Readonly<RingSpec>,
  cam: Readonly<RingPos>,
  fire: Readonly<RingPos>,
  out: Float64Array,
): boolean {
  if (!isPos(cam) || !isPos(fire)) return false;
  const ds = safeSignalCairnDeltaS(cam, fire, ring.circumferenceM);
  if (!Number.isFinite(ds)) return false;
  const rel = cylinderCamRelPos(ds, fire.u - cam.u, fire.h, cam.h, ring.radiusM);
  out[0] = rel[0];
  out[1] = rel[1];
  out[2] = rel[2];
  return Number.isFinite(rel[0]) && Number.isFinite(rel[1]) && Number.isFinite(rel[2]);
}

const strengthOf = (f: SignalFireRenderInput): number =>
  typeof f.strength === 'number' && Number.isFinite(f.strength)
    ? Math.min(1, Math.max(0, f.strength))
    : 1;

/** Brightness of a point made of fires whose strengths add up to `sum`: one fire is 0.5, four or more are 1. */
export function clusterBrightness(sum: number): number {
  return Math.min(1, 0.5 * Math.sqrt(Math.max(0, sum)));
}

const relScratch = new Float64Array(3);

/**
 * Packs far fires for upload, merging those that fall within one pixel of each other as seen
 * from `anchor` into one brighter point. Each point is `(ds, du, h, brightness)` with `ds` and
 * `du` measured from the anchor, so float32 holds it. Returns the number of points written.
 * Allocates a map: call it when the fires or the anchor change, not every frame.
 */
export function packFarFiresInto(
  out: Float32Array,
  ring: Readonly<RingSpec>,
  anchor: Readonly<RingPos>,
  pixelAngleRad: number,
  fires: readonly SignalFireRenderInput[],
): number {
  if (!Array.isArray(fires) || fires.length === 0 || !isPos(anchor)) return 0;
  const cell = pixelAngleRad > 1e-6 && pixelAngleRad < 1 ? pixelAngleRad : 1e-3;
  const max = Math.min(SIGNAL_FIRES_MAX_FAR, Math.floor(out.length / SIGNAL_FIRES_FAR_FLOATS));
  const cells = new Map<number, number>();
  const sums: number[] = [];
  let count = 0;
  for (const fire of fires) {
    if (!fire || !isPos(fire.pos)) continue;
    const strength = strengthOf(fire);
    if (strength <= 0) continue;
    if (!farFireRelPosInto(ring, anchor, fire.pos, relScratch)) continue;
    const x = relScratch[0] ?? 0;
    const y = relScratch[1] ?? 0;
    const z = relScratch[2] ?? 0;
    const len = Math.hypot(x, y, z);
    if (!(len > 0)) continue;
    const az = Math.floor(Math.atan2(y, x) / cell);
    const el = Math.floor(Math.asin(z / len) / cell);
    const key = (el + 2 ** 22) * 2 ** 24 + (az + 2 ** 23);
    const found = cells.get(key);
    if (found !== undefined) {
      sums[found] = (sums[found] ?? 0) + strength;
      continue;
    }
    if (count >= max) continue;
    const o = count * SIGNAL_FIRES_FAR_FLOATS;
    out[o] = safeSignalCairnDeltaS(anchor, fire.pos, ring.circumferenceM);
    out[o + 1] = fire.pos.u - anchor.u;
    out[o + 2] = fire.pos.h;
    cells.set(key, count);
    sums[count] = strength;
    count += 1;
  }
  for (let i = 0; i < count; i++) {
    out[i * SIGNAL_FIRES_FAR_FLOATS + 3] = clusterBrightness(sums[i] ?? 0);
  }
  return count;
}

/**
 * Splits fires into those drawn as real fires (the nearest four within reach, nearest
 * first) and those drawn as points on the arch (all the rest).
 */
export function splitSignalFires(
  ring: Readonly<RingSpec>,
  cam: Readonly<RingPos>,
  fires: readonly SignalFireRenderInput[],
): { near: SignalFireRenderInput[]; far: SignalFireRenderInput[] } {
  const ranked: { fire: SignalFireRenderInput; d: number }[] = [];
  const far: SignalFireRenderInput[] = [];
  const rel = new Float64Array(3);
  for (const fire of fires) {
    if (!fire || !farFireRelPosInto(ring, cam, fire.pos, rel)) continue;
    const d = Math.hypot(rel[0] ?? 0, rel[1] ?? 0, rel[2] ?? 0);
    if (d <= SIGNAL_FIRES_NEAR_MAX_DISTANCE_M) ranked.push({ fire, d });
    else far.push(fire);
  }
  ranked.sort((a, b) => a.d - b.d);
  const near = ranked.slice(0, SIGNAL_FIRES_MAX_NEAR).map((r) => r.fire);
  for (const r of ranked.slice(SIGNAL_FIRES_MAX_NEAR)) far.push(r.fire);
  return { near, far };
}
