// followPath: moves the view along keyframes for benchmarks and scripted cameras,
// ignoring input. Time is path time advanced by the fixed tick, so a benchmark path
// visits the same places every run.
import { deltaPosS, LOOK_PITCH_LIMIT_RAD, type PathKeyframe } from '@arcward/core';
import { clampPitchTs, wrapAngleTs } from './look.ts';
import { wrapPosTs } from './pos.ts';
import type { World } from './types.ts';
import { CORE_WASM_MAX_BATCH, getCoreMathWasmRuntime } from './wasm/runtime.ts';

function isValidKeyframe(kf: PathKeyframe | undefined): kf is PathKeyframe {
  return (
    !!kf &&
    typeof kf === 'object' &&
    !Array.isArray(kf) &&
    Number.isFinite(kf.atS) &&
    !!kf.pos &&
    typeof kf.pos === 'object' &&
    !Array.isArray(kf.pos) &&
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
function lerpAngleTs(a: number, b: number, t: number): number {
  const wa = wrapAngleTs(a);
  const wb = wrapAngleTs(b);
  return wrapAngleTs(wa + wrapAngleTs(wb - wa) * t);
}

/** Endpoint-exact finite interpolation avoiding `(b - a)` overflow on extreme ±1e308 coordinates. */
function lerpFiniteTs(a: number, b: number, f: number): number {
  const v = a * (1 - f) + b * f;
  return Number.isFinite(v) ? v : f < 0.5 ? a : b;
}

/** Pure-TS reference for `stepPath`. */
export function stepPathTs(world: World, dtS: number): void {
  if (!world?.view?.pos) return;
  const path = world.path;
  const ring = world.ring;
  if (!path || path.done || !ring || !Number.isFinite(dtS) || !(dtS > 0)) return;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || !(C > 0)) return;
  const k = path.keyframes;
  if (!Array.isArray(k) || k.length === 0 || !Number.isFinite(path.ticks)) {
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
  const view = world.view;
  let i = 0;
  while (i < k.length - 1 && (k[i + 1] as PathKeyframe).atS <= t) i++;
  const a = k[i] as PathKeyframe;
  const b = k[Math.min(i + 1, k.length - 1)] as PathKeyframe;
  let f = 1;
  if (b.atS > a.atS) {
    const span = b.atS - a.atS;
    const ratio = Number.isFinite(span)
      ? (t - a.atS) / span
      : (t * 0.5 - a.atS * 0.5) / (b.atS * 0.5 - a.atS * 0.5);
    f = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : t <= a.atS ? 0 : 1;
  }
  // Along s: wrap `a.pos` first so `a.s + ds` cannot overflow, then step by the wrapped delta.
  const aWrapped = wrapPosTs({ ts0: a.pos.ts0, s: a.pos.s, u: 0, h: 0 }, C);
  const ds = deltaPosS(a.pos, b.pos, C) * f;
  const p = wrapPosTs(
    { ts0: aWrapped.ts0, s: aWrapped.s + (Number.isFinite(ds) ? ds : 0), u: 0, h: 0 },
    C,
  );
  if (Number.isFinite(p.ts0) && Number.isFinite(p.s)) {
    view.pos.ts0 = p.ts0;
    view.pos.s = p.s;
  }
  view.pos.u = lerpFiniteTs(a.pos.u, b.pos.u, f);
  view.pos.h = lerpFiniteTs(a.pos.h, b.pos.h, f);
  view.yaw = lerpAngleTs(a.look[0], b.look[0], f);
  view.pitch = clampPitchTs(lerpFiniteTs(a.look[1], b.look[1], f));
  const last = k[k.length - 1] as PathKeyframe;
  if (t >= last.atS - 1e-9) {
    path.done = true;
    if (Array.isArray(world.outbox)) world.outbox.push({ v: 1, type: 'pathDone' });
    return;
  }
  path.ticks++;
}

/**
 * Places the view on the path at its current time, then advances the time by one tick.
 * When the last keyframe is reached the view rests there, the path is marked done (so
 * movement systems still skip this tick) and `pathDone` is queued.
 */
export function stepPath(world: World, dtS: number): void {
  if (!world?.view?.pos) return;
  const path = world.path;
  const ring = world.ring;
  if (!path || path.done || !ring || !Number.isFinite(dtS) || !(dtS > 0)) return;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || !(C > 0)) return;
  const k = path.keyframes;
  if (!Array.isArray(k) || k.length === 0 || !Number.isFinite(path.ticks)) {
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
  const view = world.view;
  let i = 0;
  while (i < k.length - 1 && (k[i + 1] as PathKeyframe).atS <= t) i++;
  const a = k[i] as PathKeyframe;
  const b = k[Math.min(i + 1, k.length - 1)] as PathKeyframe;
  const rt = getCoreMathWasmRuntime();
  if (rt) {
    rt.exports.evalPathSegment(
      t,
      a.atS,
      a.pos.ts0,
      a.pos.s,
      a.pos.u,
      a.pos.h,
      a.look[0],
      a.look[1],
      b.atS,
      b.pos.ts0,
      b.pos.s,
      b.pos.u,
      b.pos.h,
      b.look[0],
      b.look[1],
      C,
      LOOK_PITCH_LIMIT_RAD,
    );
    const ts0 = rt.out0[0] ?? view.pos.ts0;
    const s = rt.out1[0] ?? view.pos.s;
    if (Number.isFinite(ts0) && Number.isFinite(s)) {
      view.pos.ts0 = ts0;
      view.pos.s = s;
    }
    view.pos.u = rt.out2[0] ?? view.pos.u;
    view.pos.h = rt.out3[0] ?? view.pos.h;
    view.yaw = rt.out4[0] ?? view.yaw;
    view.pitch = rt.out5[0] ?? view.pitch;
    const last = k[k.length - 1] as PathKeyframe;
    if (t >= last.atS - 1e-9) {
      path.done = true;
      if (Array.isArray(world.outbox)) world.outbox.push({ v: 1, type: 'pathDone' });
      return;
    }
    path.ticks++;
    return;
  }
  stepPathTs(world, dtS);
}

export interface PathTrajectoryOutput {
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly yaw: Float64Array;
  readonly pitch: Float64Array;
}

/**
 * Evaluates `stepCount` scripted camera trajectory poses `[tStart + k * dtS]` across sorted
 * `keyframes` into caller-supplied typed arrays (with WASM execution for <= 512 keyframes).
 */
export function evalPathTrajectoryBatch(
  keyframes: readonly PathKeyframe[],
  tStart: number,
  dtS: number,
  stepCount: number,
  circumferenceM: number,
  out: PathTrajectoryOutput,
): number {
  if (
    !Array.isArray(keyframes) ||
    !out?.ts0 ||
    !out.s ||
    !out.u ||
    !out.h ||
    !out.yaw ||
    !out.pitch
  ) {
    return 0;
  }
  const kfCount = keyframes.length;
  const safeSteps = Number.isFinite(stepCount) && stepCount > 0 ? Math.floor(stepCount) : 0;
  const n = Math.min(
    safeSteps,
    out.ts0.length,
    out.s.length,
    out.u.length,
    out.h.length,
    out.yaw.length,
    out.pitch.length,
  );
  if (
    kfCount <= 0 ||
    n <= 0 ||
    !Number.isFinite(tStart) ||
    !Number.isFinite(dtS) ||
    !(dtS > 0) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return 0;
  }
  for (let i = 0; i < kfCount; i++) {
    if (!isValidKeyframe(keyframes[i])) return 0;
  }
  const rt = getCoreMathWasmRuntime();
  if (rt && kfCount <= CORE_WASM_MAX_BATCH) {
    const { exports, in0, in1, in2, in3, in4, in5, in6, out0, out1, out2, out3, out4, out5 } = rt;
    for (let i = 0; i < kfCount; i++) {
      const kf = keyframes[i] as PathKeyframe;
      in0[i] = kf.atS;
      in1[i] = kf.pos.ts0;
      in2[i] = kf.pos.s;
      in3[i] = kf.pos.u;
      in4[i] = kf.pos.h;
      in5[i] = kf.look[0];
      in6[i] = kf.look[1];
    }
    for (let base = 0; base < n; base += CORE_WASM_MAX_BATCH) {
      const chunk = Math.min(CORE_WASM_MAX_BATCH, n - base);
      exports.evalPathTrajectoryBatch(
        kfCount,
        tStart + base * dtS,
        dtS,
        chunk,
        circumferenceM,
        LOOK_PITCH_LIMIT_RAD,
      );
      out.ts0.set(out0.subarray(0, chunk), base);
      out.s.set(out1.subarray(0, chunk), base);
      out.u.set(out2.subarray(0, chunk), base);
      out.h.set(out3.subarray(0, chunk), base);
      out.yaw.set(out4.subarray(0, chunk), base);
      out.pitch.set(out5.subarray(0, chunk), base);
    }
    return n;
  }

  let segIdx = 0;
  for (let k = 0; k < n; k++) {
    const t = tStart + k * dtS;
    while (segIdx < kfCount - 1 && (keyframes[segIdx + 1] as PathKeyframe).atS <= t) segIdx++;
    const a = keyframes[segIdx] as PathKeyframe;
    const b = keyframes[Math.min(segIdx + 1, kfCount - 1)] as PathKeyframe;
    let f = 1;
    if (b.atS > a.atS) {
      const span = b.atS - a.atS;
      const ratio = Number.isFinite(span)
        ? (t - a.atS) / span
        : (t * 0.5 - a.atS * 0.5) / (b.atS * 0.5 - a.atS * 0.5);
      f = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : t <= a.atS ? 0 : 1;
    }
    const aWrapped = wrapPosTs({ ts0: a.pos.ts0, s: a.pos.s, u: 0, h: 0 }, circumferenceM);
    const ds = deltaPosS(a.pos, b.pos, circumferenceM) * f;
    const p = wrapPosTs(
      { ts0: aWrapped.ts0, s: aWrapped.s + (Number.isFinite(ds) ? ds : 0), u: 0, h: 0 },
      circumferenceM,
    );
    out.ts0[k] = p.ts0;
    out.s[k] = p.s;
    out.u[k] = lerpFiniteTs(a.pos.u, b.pos.u, f);
    out.h[k] = lerpFiniteTs(a.pos.h, b.pos.h, f);
    out.yaw[k] = lerpAngleTs(a.look[0], b.look[0], f);
    out.pitch[k] = clampPitchTs(lerpFiniteTs(a.look[1], b.look[1], f));
  }
  return n;
}
