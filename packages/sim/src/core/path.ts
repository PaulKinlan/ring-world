// followPath: moves the view along keyframes for benchmarks and scripted cameras,
// ignoring input. Time is path time advanced by the fixed tick, so a benchmark path
// visits the same places every run.
import { deltaPosS, type PathKeyframe } from '@arcward/core';
import { clampPitch, wrapAngle } from './look.ts';
import { wrapPos } from './pos.ts';
import type { World } from './types.ts';

function isValidKeyframe(kf: PathKeyframe | undefined): kf is PathKeyframe {
  return (
    kf !== null &&
    typeof kf === 'object' &&
    !Array.isArray(kf) &&
    Number.isFinite(kf.atS) &&
    kf.pos !== null &&
    typeof kf.pos === 'object' &&
    !Array.isArray(kf.pos) &&
    Number.isFinite(kf.pos.ts0) &&
    Number.isFinite(kf.pos.s) &&
    Number.isFinite(kf.pos.u) &&
    Number.isFinite(kf.pos.h) &&
    Array.isArray(kf.look) &&
    kf.look.length >= 2 &&
    Number.isFinite(kf.look[0]) &&
    Number.isFinite(kf.look[1])
  );
}

export function startPath(world: World, keyframes: PathKeyframe[]): void {
  if (!world || typeof world !== 'object') return;
  const sorted = Array.isArray(keyframes)
    ? keyframes.filter(isValidKeyframe).sort((a, b) => (a.atS < b.atS ? -1 : a.atS > b.atS ? 1 : 0))
    : [];
  world.path = sorted.length > 0 ? { keyframes: sorted, ticks: 0, done: false } : null;
  if (sorted.length === 0 && Array.isArray(world.outbox)) {
    world.outbox.push({ v: 1, type: 'pathDone' });
  }
}

/** Shortest-way interpolation between two angles (wraps operands first to avoid ±1e308 overflow). */
function lerpAngle(a: number, b: number, t: number): number {
  const wa = wrapAngle(a);
  const wb = wrapAngle(b);
  return wrapAngle(wa + wrapAngle(wb - wa) * t);
}

/** Endpoint-exact finite interpolation avoiding `(b - a)` overflow on extreme ±1e308 coordinates. */
function lerpFinite(a: number, b: number, f: number): number {
  const v = a * (1 - f) + b * f;
  return Number.isFinite(v) ? v : f < 0.5 ? a : b;
}

/**
 * Places the view on the path at its current time, then advances the time by one tick.
 * When the last keyframe is reached the view rests there, the path is marked done (so
 * movement systems still skip this tick) and `pathDone` is queued.
 */
export function stepPath(world: World, dtS: number): void {
  if (!world || typeof world !== 'object') return;
  const path = world.path;
  const ring = world.ring;
  if (!path || path.done || !ring || !Number.isFinite(dtS) || !(dtS > 0)) return;
  const k = path.keyframes;
  const C = ring.circumferenceM;
  const view = world.view;
  if (
    !Array.isArray(k) ||
    k.length === 0 ||
    !Number.isFinite(path.ticks) ||
    path.ticks < 0 ||
    !Number.isFinite(C) ||
    !(C > 0) ||
    !view ||
    !view.pos
  ) {
    path.done = true;
    if (Array.isArray(world.outbox)) world.outbox.push({ v: 1, type: 'pathDone' });
    return;
  }
  const t = path.ticks * dtS;
  if (!Number.isFinite(t)) {
    path.done = true;
    if (Array.isArray(world.outbox)) world.outbox.push({ v: 1, type: 'pathDone' });
    return;
  }
  let i = 0;
  while (i < k.length - 1 && isValidKeyframe(k[i + 1]) && (k[i + 1] as PathKeyframe).atS <= t) {
    i++;
  }
  const a = k[i];
  const b = k[Math.min(i + 1, k.length - 1)];
  if (!isValidKeyframe(a) || !isValidKeyframe(b)) {
    path.done = true;
    if (Array.isArray(world.outbox)) world.outbox.push({ v: 1, type: 'pathDone' });
    return;
  }
  let f = 1;
  if (b.atS > a.atS) {
    const span = b.atS - a.atS;
    const ratio = Number.isFinite(span)
      ? (t - a.atS) / span
      : (t * 0.5 - a.atS * 0.5) / (b.atS * 0.5 - a.atS * 0.5);
    f = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : t <= a.atS ? 0 : 1;
  }
  // Along s: wrap `a.pos` first so `a.s + ds` cannot overflow, then step by the wrapped delta.
  const aWrapped = wrapPos({ ts0: a.pos.ts0, s: a.pos.s, u: 0, h: 0 }, C);
  const ds = deltaPosS(a.pos, b.pos, C) * f;
  const p = wrapPos(
    { ts0: aWrapped.ts0, s: aWrapped.s + (Number.isFinite(ds) ? ds : 0), u: 0, h: 0 },
    C,
  );
  if (Number.isFinite(p.ts0) && Number.isFinite(p.s)) {
    view.pos.ts0 = p.ts0;
    view.pos.s = p.s;
  }
  view.pos.u = lerpFinite(a.pos.u, b.pos.u, f);
  view.pos.h = lerpFinite(a.pos.h, b.pos.h, f);
  view.yaw = lerpAngle(a.look[0], b.look[0], f);
  view.pitch = clampPitch(lerpFinite(a.look[1], b.look[1], f));
  const last = k[k.length - 1] as PathKeyframe;
  if (t >= last.atS - 1e-9) {
    path.done = true;
    if (Array.isArray(world.outbox)) world.outbox.push({ v: 1, type: 'pathDone' });
    return;
  }
  path.ticks++;
}
