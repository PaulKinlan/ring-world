// followPath: moves the view along keyframes for benchmarks and scripted cameras,
// ignoring input. Time is path time advanced by the fixed tick, so a benchmark path
// visits the same places every run.
import { deltaPosS, type PathKeyframe } from '@arcward/core';
import { clampPitch, wrapAngle } from './look.ts';
import { wrapPos } from './pos.ts';
import type { World } from './types.ts';

function isValidKeyframe(kf: PathKeyframe | undefined): kf is PathKeyframe {
  return (
    !!kf &&
    Number.isFinite(kf.atS) &&
    !!kf.pos &&
    Number.isFinite(kf.pos.ts0) &&
    Number.isFinite(kf.pos.s) &&
    Number.isFinite(kf.pos.u) &&
    Number.isFinite(kf.pos.h) &&
    Array.isArray(kf.look) &&
    Number.isFinite(kf.look[0]) &&
    Number.isFinite(kf.look[1])
  );
}

export function startPath(world: World, keyframes: PathKeyframe[]): void {
  const sorted = keyframes.filter(isValidKeyframe).sort((a, b) => a.atS - b.atS);
  world.path = sorted.length > 0 ? { keyframes: sorted, ticks: 0, done: false } : null;
  if (sorted.length === 0) world.outbox.push({ v: 1, type: 'pathDone' });
}

/** Shortest-way interpolation between two angles. */
function lerpAngle(a: number, b: number, t: number): number {
  return wrapAngle(a + wrapAngle(b - a) * t);
}

/**
 * Places the view on the path at its current time, then advances the time by one tick.
 * When the last keyframe is reached the view rests there, the path is marked done (so
 * movement systems still skip this tick) and `pathDone` is queued.
 */
export function stepPath(world: World, dtS: number): void {
  const path = world.path;
  const ring = world.ring;
  if (!path || path.done || !ring || !Number.isFinite(dtS) || !(dtS > 0)) return;
  const k = path.keyframes;
  const t = path.ticks * dtS;
  const C = ring.circumferenceM;
  const view = world.view;
  let i = 0;
  while (i < k.length - 1 && (k[i + 1] as PathKeyframe).atS <= t) i++;
  const a = k[i] as PathKeyframe;
  const b = k[Math.min(i + 1, k.length - 1)] as PathKeyframe;
  const span = b.atS - a.atS;
  const f = span > 0 ? Math.min(1, Math.max(0, (t - a.atS) / span)) : 1;
  // Along s: from a by a fraction of the wrapped difference, so a path may cross s = 0.
  const ds = deltaPosS(a.pos, b.pos, C) * f;
  const p = wrapPos({ ts0: a.pos.ts0, s: a.pos.s + ds, u: 0, h: 0 }, C);
  view.pos.ts0 = p.ts0;
  view.pos.s = p.s;
  view.pos.u = a.pos.u + (b.pos.u - a.pos.u) * f;
  view.pos.h = a.pos.h + (b.pos.h - a.pos.h) * f;
  view.yaw = lerpAngle(a.look[0], b.look[0], f);
  view.pitch = clampPitch(a.look[1] + (b.look[1] - a.look[1]) * f);
  const last = k[k.length - 1] as PathKeyframe;
  if (t >= last.atS - 1e-9) {
    path.done = true;
    world.outbox.push({ v: 1, type: 'pathDone' });
    return;
  }
  path.ticks++;
}
