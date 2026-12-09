// The debug fly camera (21): no collision, speed on a log scale from 1 m/s to 1,000 km/s,
// moving in ring coordinates. Crossing s = 0 is a normal step: wrapPos wraps it.
import { emptyInputState, INPUT_BUTTONS, type RingPos } from '@arcward/core';
import { wrapPos } from '../core/pos.ts';
import type { FlyState, TickInput, View } from '../core/types.ts';
import { FLY_WASM_MAX_BATCH, getFlyWasmRuntime } from './wasm/runtime.ts';

export const MIN_SPEED_LOG10 = 0; // 1 m/s
export const MAX_SPEED_LOG10 = 6; // 1,000 km/s
/** Wheel pixels per notch, as @arcward/input reports them (its SPEED_STEP). */
export const WHEEL_PX_PER_NOTCH = 100;
/** Notches per factor of ten in speed: 24 notches cover the whole range. */
export const NOTCHES_PER_DECADE = 4;
/** Holding run multiplies the fly speed by this. */
export const RUN_FACTOR = 10;

const WASM_MAX_TRIG_ANGLE = 1e9;
const WASM_MIN_CIRCUMFERENCE_M = 1e-290;

/** Pure-TS reference implementation of `flySpeed` (retained for fallback and parity testing). */
export function flySpeedTs(fly: FlyState): number {
  const log10 = Number.isFinite(fly.speedLog10)
    ? Math.min(MAX_SPEED_LOG10, Math.max(MIN_SPEED_LOG10, fly.speedLog10))
    : MIN_SPEED_LOG10;
  return 10 ** log10;
}

export function flySpeed(fly: FlyState): number {
  const rt = getFlyWasmRuntime();
  if (rt !== null) {
    return rt.exports.flySpeed(fly.speedLog10);
  }
  return flySpeedTs(fly);
}

/** Sets fly speed on the log10 m/s scale directly, clamped to [MIN_SPEED_LOG10, MAX_SPEED_LOG10]. */
export function setFlySpeed(fly: FlyState, speedLog10: number): void {
  if (!Number.isFinite(speedLog10)) return;
  fly.speedLog10 = Math.min(MAX_SPEED_LOG10, Math.max(MIN_SPEED_LOG10, speedLog10));
}

/** Positive wheel (rolled away from the player) flies faster. */
export function applyWheel(fly: FlyState, wheelDeltaPx: number): void {
  if (!Number.isFinite(wheelDeltaPx) || wheelDeltaPx === 0) return;
  const base = Number.isFinite(fly.speedLog10)
    ? Math.min(MAX_SPEED_LOG10, Math.max(MIN_SPEED_LOG10, fly.speedLog10))
    : MIN_SPEED_LOG10;
  const delta = wheelDeltaPx / WHEEL_PX_PER_NOTCH / NOTCHES_PER_DECADE;
  if (!Number.isFinite(delta)) {
    fly.speedLog10 = wheelDeltaPx > 0 ? MAX_SPEED_LOG10 : MIN_SPEED_LOG10;
    return;
  }
  setFlySpeed(fly, base + delta);
}

/** Pure-TS reference implementation of `flyStep` (retained for fallback and parity testing). */
export function flyStepTs(
  view: View,
  fly: FlyState,
  input: TickInput,
  circumferenceM: number,
  dtS: number,
): void {
  if (
    !Number.isFinite(dtS) ||
    !(dtS > 0) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    return;
  }
  const cur = input.cur;
  let fwd = Number.isFinite(cur.moveY) ? cur.moveY : 0;
  let side = Number.isFinite(cur.moveX) ? cur.moveX : 0;
  let up =
    ((cur.buttons & INPUT_BUTTONS.jump) !== 0 ? 1 : 0) -
    ((cur.buttons & INPUT_BUTTONS.crouch) !== 0 ? 1 : 0);
  if (fwd === 0 && side === 0 && up === 0) return;
  const maxAxis = Math.max(Math.abs(fwd), Math.abs(side), Math.abs(up));
  if (maxAxis > 1e100) {
    const invMax = 1 / maxAxis;
    fwd *= invMax;
    side *= invMax;
    up *= invMax;
  }
  const run = (cur.buttons & INPUT_BUTTONS.run) !== 0 ? RUN_FACTOR : 1;

  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  // Forward (s, u, h) = (cp*cy, cp*sy, sp); strafe toward +u at yaw 0 = (-sy, cy, 0);
  // up = (0, 0, 1). Forward and up are not orthogonal when pitched, so the composed
  // vector (not the input axes) is limited to length 1.
  const vS = fwd * cp * cy - side * sy;
  const vU = fwd * cp * sy + side * cy;
  const vH = fwd * sp + up;
  const len = Math.hypot(vS, vU, vH);
  if (!Number.isFinite(len) || len === 0) return;
  const k = (flySpeedTs(fly) * run * dtS) / Math.max(1, len);
  const dS = vS * k;
  const dU = vU * k;
  const dH = vH * k;
  if (!Number.isFinite(dS) || !Number.isFinite(dU) || !Number.isFinite(dH)) return;

  const pos = view.pos;
  const nextS = pos.s + dS;
  const nextU = pos.u + dU;
  const nextH = pos.h + dH;
  if (!Number.isFinite(nextS) || !Number.isFinite(nextU) || !Number.isFinite(nextH)) return;
  pos.s = nextS;
  pos.u = nextU;
  pos.h = nextH;
  wrapPos(pos, circumferenceM);
}

/**
 * Moves the view one tick. Forward follows the look direction, pitch included; strafe
 * is level; jump and crouch move straight up and down (along h). The move vector is
 * limited to length 1 so diagonals are not faster.
 */
export function flyStep(
  view: View,
  fly: FlyState,
  input: TickInput,
  circumferenceM: number,
  dtS: number,
): void {
  const rt = getFlyWasmRuntime();
  if (
    rt !== null &&
    Math.abs(view.yaw) < WASM_MAX_TRIG_ANGLE &&
    Math.abs(view.pitch) < WASM_MAX_TRIG_ANGLE &&
    circumferenceM >= WASM_MIN_CIRCUMFERENCE_M
  ) {
    const pos = view.pos;
    const cur = input.cur;
    const st = rt.stF64;
    st[0] = pos.ts0;
    st[1] = pos.s;
    st[2] = pos.u;
    st[3] = pos.h;
    rt.exports.flyStep(
      view.yaw,
      view.pitch,
      fly.speedLog10,
      cur.moveX,
      cur.moveY,
      cur.buttons | 0,
      circumferenceM,
      dtS,
    );
    pos.ts0 = st[0] as number;
    pos.s = st[1] as number;
    pos.u = st[2] as number;
    pos.h = st[3] as number;
    return;
  }
  flyStepTs(view, fly, input, circumferenceM, dtS);
}

/** Mutable damped velocity state for smooth drone-like Free-Fly (`?flags=traversal-feel`). */
export interface FlyDampedVelocity {
  velS: number;
  velU: number;
  velH: number;
}

/** Zeroes a `FlyDampedVelocity` in place. */
export function resetFlyDampedVelocity(vel: FlyDampedVelocity): void {
  vel.velS = 0;
  vel.velU = 0;
  vel.velH = 0;
}

/** Pure-TS reference implementation of `flyStepSmooth` (retained for fallback and parity testing). */
export function flyStepSmoothTs(
  view: View,
  fly: FlyState,
  input: TickInput,
  circumferenceM: number,
  dtS: number,
  vel: FlyDampedVelocity,
  dampingRatePerS: number,
): number {
  if (
    !Number.isFinite(dtS) ||
    !(dtS > 0) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    return 0;
  }
  if (!Number.isFinite(vel.velS)) vel.velS = 0;
  if (!Number.isFinite(vel.velU)) vel.velU = 0;
  if (!Number.isFinite(vel.velH)) vel.velH = 0;

  const cur = input.cur;
  let fwd = Number.isFinite(cur.moveY) ? cur.moveY : 0;
  let side = Number.isFinite(cur.moveX) ? cur.moveX : 0;
  let up =
    ((cur.buttons & INPUT_BUTTONS.jump) !== 0 ? 1 : 0) -
    ((cur.buttons & INPUT_BUTTONS.crouch) !== 0 ? 1 : 0);

  let targetS = 0;
  let targetU = 0;
  let targetH = 0;
  const maxAxis = Math.max(Math.abs(fwd), Math.abs(side), Math.abs(up));
  if (maxAxis > 0) {
    if (maxAxis > 1e100) {
      const invMax = 1 / maxAxis;
      fwd *= invMax;
      side *= invMax;
      up *= invMax;
    }
    const run = (cur.buttons & INPUT_BUTTONS.run) !== 0 ? RUN_FACTOR : 1;
    const cy = Math.cos(view.yaw);
    const sy = Math.sin(view.yaw);
    const cp = Math.cos(view.pitch);
    const sp = Math.sin(view.pitch);
    const vS = fwd * cp * cy - side * sy;
    const vU = fwd * cp * sy + side * cy;
    const vH = fwd * sp + up;
    const len = Math.hypot(vS, vU, vH);
    if (Number.isFinite(len) && len > 0) {
      const speed = (flySpeedTs(fly) * run) / Math.max(1, len);
      const tS = vS * speed;
      const tU = vU * speed;
      const tH = vH * speed;
      if (Number.isFinite(tS) && Number.isFinite(tU) && Number.isFinite(tH)) {
        targetS = tS;
        targetU = tU;
        targetH = tH;
      }
    }
  }

  const safeRate = Number.isFinite(dampingRatePerS) && dampingRatePerS > 0 ? dampingRatePerS : 8.5;
  const alpha = 1 - Math.exp(-safeRate * dtS);
  vel.velS += (targetS - vel.velS) * alpha;
  vel.velU += (targetU - vel.velU) * alpha;
  vel.velH += (targetH - vel.velH) * alpha;

  const speedMps = Math.hypot(vel.velS, vel.velU, vel.velH);
  const stopEps = Math.max(1e-3, flySpeedTs(fly) * 1e-4);
  if (maxAxis === 0 && (!Number.isFinite(speedMps) || speedMps < stopEps)) {
    vel.velS = 0;
    vel.velU = 0;
    vel.velH = 0;
    return 0;
  }
  if (!Number.isFinite(speedMps) || speedMps === 0) {
    vel.velS = 0;
    vel.velU = 0;
    vel.velH = 0;
    return 0;
  }

  const dS = vel.velS * dtS;
  const dU = vel.velU * dtS;
  const dH = vel.velH * dtS;
  if (!Number.isFinite(dS) || !Number.isFinite(dU) || !Number.isFinite(dH)) return 0;

  const pos = view.pos;
  const nextS = pos.s + dS;
  const nextU = pos.u + dU;
  const nextH = pos.h + dH;
  if (!Number.isFinite(nextS) || !Number.isFinite(nextU) || !Number.isFinite(nextH)) return 0;
  pos.s = nextS;
  pos.u = nextU;
  pos.h = nextH;
  wrapPos(pos, circumferenceM);
  return speedMps;
}

/**
 * Smoothly damped variant of `flyStep` used when `?flags=traversal-feel` is active.
 * Approaches the target velocity vector with exponential rate `dampingRatePerS` (tau ~= 118 ms)
 * so Free-Fly glides cleanly to a stop instead of hard-braking on key release.
 * Returns the live 3D speed in m/s (for dynamic FOV).
 */
export function flyStepSmooth(
  view: View,
  fly: FlyState,
  input: TickInput,
  circumferenceM: number,
  dtS: number,
  vel: FlyDampedVelocity,
  dampingRatePerS: number,
): number {
  const rt = getFlyWasmRuntime();
  if (
    rt !== null &&
    Math.abs(view.yaw) < WASM_MAX_TRIG_ANGLE &&
    Math.abs(view.pitch) < WASM_MAX_TRIG_ANGLE &&
    circumferenceM >= WASM_MIN_CIRCUMFERENCE_M
  ) {
    const pos = view.pos;
    const cur = input.cur;
    const st = rt.stF64;
    st[0] = pos.ts0;
    st[1] = pos.s;
    st[2] = pos.u;
    st[3] = pos.h;
    st[4] = vel.velS;
    st[5] = vel.velU;
    st[6] = vel.velH;
    const speedMps = rt.exports.flyStepSmooth(
      view.yaw,
      view.pitch,
      fly.speedLog10,
      cur.moveX,
      cur.moveY,
      cur.buttons | 0,
      circumferenceM,
      dtS,
      dampingRatePerS,
    );
    pos.ts0 = st[0] as number;
    pos.s = st[1] as number;
    pos.u = st[2] as number;
    pos.h = st[3] as number;
    vel.velS = st[4] as number;
    vel.velU = st[5] as number;
    vel.velH = st[6] as number;
    return speedMps;
  }
  return flyStepSmoothTs(view, fly, input, circumferenceM, dtS, vel, dampingRatePerS);
}

/** SoA per-tick input buffers for batch fly trajectory integration. */
export interface FlyTrajectoryBatchInput {
  readonly yaw: Float64Array;
  readonly pitch: Float64Array;
  readonly moveX: Float64Array;
  readonly moveY: Float64Array;
  readonly buttons: Int32Array | Uint32Array;
}

/** SoA per-tick output buffers populated by batch fly trajectory integration. */
export interface FlyTrajectoryBatchOutput {
  readonly ts0: Float64Array;
  readonly s: Float64Array;
  readonly u: Float64Array;
  readonly h: Float64Array;
  readonly speedMps?: Float64Array;
}

function clampBatchCount(
  ticks: number,
  inputs: FlyTrajectoryBatchInput,
  out: FlyTrajectoryBatchOutput,
  requireSpeedOut: boolean,
): number {
  let n = Math.min(
    Math.max(0, Math.trunc(ticks)),
    inputs.yaw.length,
    inputs.pitch.length,
    inputs.moveX.length,
    inputs.moveY.length,
    inputs.buttons.length,
    out.ts0.length,
    out.s.length,
    out.u.length,
    out.h.length,
  );
  if (requireSpeedOut && out.speedMps !== undefined) {
    n = Math.min(n, out.speedMps.length);
  }
  return n;
}

function hasOutOfRangeAngle(
  yaw: Float64Array,
  pitch: Float64Array,
  start: number,
  end: number,
): boolean {
  for (let i = start; i < end; i++) {
    if (
      Math.abs(yaw[i] as number) >= WASM_MAX_TRIG_ANGLE ||
      Math.abs(pitch[i] as number) >= WASM_MAX_TRIG_ANGLE
    ) {
      return true;
    }
  }
  return false;
}

function stepChunkTs(
  pos: RingPos,
  fly: FlyState,
  inputs: FlyTrajectoryBatchInput,
  circumferenceM: number,
  dtS: number,
  out: FlyTrajectoryBatchOutput,
  start: number,
  end: number,
): void {
  const scratchView = {
    pos,
    prev: pos,
    yaw: 0,
    pitch: 0,
    fovRad: 0,
    mode: 'fly' as const,
  };
  const scratchCur = emptyInputState();
  const scratchInput: TickInput = { cur: scratchCur, prev: scratchCur, primed: true };
  for (let i = start; i < end; i++) {
    scratchView.yaw = inputs.yaw[i] as number;
    scratchView.pitch = inputs.pitch[i] as number;
    scratchCur.moveX = inputs.moveX[i] as number;
    scratchCur.moveY = inputs.moveY[i] as number;
    scratchCur.buttons = inputs.buttons[i] as number;
    flyStepTs(scratchView, fly, scratchInput, circumferenceM, dtS);
    out.ts0[i] = pos.ts0;
    out.s[i] = pos.s;
    out.u[i] = pos.u;
    out.h[i] = pos.h;
  }
}

function stepSmoothChunkTs(
  pos: RingPos,
  vel: FlyDampedVelocity,
  fly: FlyState,
  inputs: FlyTrajectoryBatchInput,
  circumferenceM: number,
  dtS: number,
  dampingRatePerS: number,
  out: FlyTrajectoryBatchOutput,
  start: number,
  end: number,
): void {
  const scratchView = {
    pos,
    prev: pos,
    yaw: 0,
    pitch: 0,
    fovRad: 0,
    mode: 'fly' as const,
  };
  const scratchCur = emptyInputState();
  const scratchInput: TickInput = { cur: scratchCur, prev: scratchCur, primed: true };
  const outSpeed = out.speedMps;
  for (let i = start; i < end; i++) {
    scratchView.yaw = inputs.yaw[i] as number;
    scratchView.pitch = inputs.pitch[i] as number;
    scratchCur.moveX = inputs.moveX[i] as number;
    scratchCur.moveY = inputs.moveY[i] as number;
    scratchCur.buttons = inputs.buttons[i] as number;
    const speedMps = flyStepSmoothTs(
      scratchView,
      fly,
      scratchInput,
      circumferenceM,
      dtS,
      vel,
      dampingRatePerS,
    );
    out.ts0[i] = pos.ts0;
    out.s[i] = pos.s;
    out.u[i] = pos.u;
    out.h[i] = pos.h;
    if (outSpeed !== undefined) outSpeed[i] = speedMps;
  }
}

/** Pure-TS reference batch instantaneous fly trajectory stepper. */
export function flyStepTrajectoryBatchTs(
  pos: RingPos,
  fly: FlyState,
  ticks: number,
  inputs: FlyTrajectoryBatchInput,
  circumferenceM: number,
  dtS: number,
  out: FlyTrajectoryBatchOutput,
): number {
  const n = clampBatchCount(ticks, inputs, out, false);
  if (n <= 0) return 0;
  stepChunkTs(pos, fly, inputs, circumferenceM, dtS, out, 0, n);
  return n;
}

/**
 * Integrates `ticks` instantaneous fly steps sequentially from `pos` in place and writes each
 * tick's wrapped `(ts0, s, u, h)` into `out`. Uses synchronous WASM in 512-tick chunks with
 * transparent TS fallback when WASM is unavailable or angles exceed Cody-Waite range.
 */
export function flyStepTrajectoryBatch(
  pos: RingPos,
  fly: FlyState,
  ticks: number,
  inputs: FlyTrajectoryBatchInput,
  circumferenceM: number,
  dtS: number,
  out: FlyTrajectoryBatchOutput,
): number {
  const n = clampBatchCount(ticks, inputs, out, false);
  if (n <= 0) return 0;
  const rt = getFlyWasmRuntime();
  if (rt === null || !(circumferenceM >= WASM_MIN_CIRCUMFERENCE_M)) {
    stepChunkTs(pos, fly, inputs, circumferenceM, dtS, out, 0, n);
    return n;
  }

  const st = rt.stF64;
  for (let offset = 0; offset < n; offset += FLY_WASM_MAX_BATCH) {
    const end = Math.min(offset + FLY_WASM_MAX_BATCH, n);
    const len = end - offset;
    if (hasOutOfRangeAngle(inputs.yaw, inputs.pitch, offset, end)) {
      stepChunkTs(pos, fly, inputs, circumferenceM, dtS, out, offset, end);
      continue;
    }
    st[0] = pos.ts0;
    st[1] = pos.s;
    st[2] = pos.u;
    st[3] = pos.h;
    rt.in0.set(inputs.yaw.subarray(offset, end));
    rt.in1.set(inputs.pitch.subarray(offset, end));
    rt.in2.set(inputs.moveX.subarray(offset, end));
    rt.in3.set(inputs.moveY.subarray(offset, end));
    rt.inBtn.set(inputs.buttons.subarray(offset, end));
    rt.exports.flyStepTrajectoryBatch(len, fly.speedLog10, circumferenceM, dtS);
    out.ts0.set(rt.out0.subarray(0, len), offset);
    out.s.set(rt.out1.subarray(0, len), offset);
    out.u.set(rt.out2.subarray(0, len), offset);
    out.h.set(rt.out3.subarray(0, len), offset);
    pos.ts0 = st[0] as number;
    pos.s = st[1] as number;
    pos.u = st[2] as number;
    pos.h = st[3] as number;
  }
  return n;
}

/** Pure-TS reference batch damped smooth-fly trajectory stepper. */
export function flyStepSmoothTrajectoryBatchTs(
  pos: RingPos,
  vel: FlyDampedVelocity,
  fly: FlyState,
  ticks: number,
  inputs: FlyTrajectoryBatchInput,
  circumferenceM: number,
  dtS: number,
  dampingRatePerS: number,
  out: FlyTrajectoryBatchOutput,
): number {
  const n = clampBatchCount(ticks, inputs, out, true);
  if (n <= 0) return 0;
  stepSmoothChunkTs(pos, vel, fly, inputs, circumferenceM, dtS, dampingRatePerS, out, 0, n);
  return n;
}

/**
 * Integrates `ticks` smoothly damped fly steps sequentially from `(pos, vel)` in place and
 * writes each tick's wrapped `(ts0, s, u, h)` (and optional `speedMps`) into `out`. Uses
 * synchronous WASM in 512-tick chunks with transparent TS fallback.
 */
export function flyStepSmoothTrajectoryBatch(
  pos: RingPos,
  vel: FlyDampedVelocity,
  fly: FlyState,
  ticks: number,
  inputs: FlyTrajectoryBatchInput,
  circumferenceM: number,
  dtS: number,
  dampingRatePerS: number,
  out: FlyTrajectoryBatchOutput,
): number {
  const n = clampBatchCount(ticks, inputs, out, true);
  if (n <= 0) return 0;
  const rt = getFlyWasmRuntime();
  if (rt === null || !(circumferenceM >= WASM_MIN_CIRCUMFERENCE_M)) {
    stepSmoothChunkTs(pos, vel, fly, inputs, circumferenceM, dtS, dampingRatePerS, out, 0, n);
    return n;
  }

  const st = rt.stF64;
  const outSpeed = out.speedMps;
  for (let offset = 0; offset < n; offset += FLY_WASM_MAX_BATCH) {
    const end = Math.min(offset + FLY_WASM_MAX_BATCH, n);
    const len = end - offset;
    if (hasOutOfRangeAngle(inputs.yaw, inputs.pitch, offset, end)) {
      stepSmoothChunkTs(
        pos,
        vel,
        fly,
        inputs,
        circumferenceM,
        dtS,
        dampingRatePerS,
        out,
        offset,
        end,
      );
      continue;
    }
    st[0] = pos.ts0;
    st[1] = pos.s;
    st[2] = pos.u;
    st[3] = pos.h;
    st[4] = vel.velS;
    st[5] = vel.velU;
    st[6] = vel.velH;
    rt.in0.set(inputs.yaw.subarray(offset, end));
    rt.in1.set(inputs.pitch.subarray(offset, end));
    rt.in2.set(inputs.moveX.subarray(offset, end));
    rt.in3.set(inputs.moveY.subarray(offset, end));
    rt.inBtn.set(inputs.buttons.subarray(offset, end));
    rt.exports.flyStepSmoothTrajectoryBatch(
      len,
      fly.speedLog10,
      circumferenceM,
      dtS,
      dampingRatePerS,
    );
    out.ts0.set(rt.out0.subarray(0, len), offset);
    out.s.set(rt.out1.subarray(0, len), offset);
    out.u.set(rt.out2.subarray(0, len), offset);
    out.h.set(rt.out3.subarray(0, len), offset);
    if (outSpeed !== undefined) {
      outSpeed.set(rt.out4.subarray(0, len), offset);
    }
    pos.ts0 = st[0] as number;
    pos.s = st[1] as number;
    pos.u = st[2] as number;
    pos.h = st[3] as number;
    vel.velS = st[4] as number;
    vel.velU = st[5] as number;
    vel.velH = st[6] as number;
  }
  return n;
}
